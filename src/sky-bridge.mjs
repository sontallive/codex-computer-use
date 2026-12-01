import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { ApprovalManager } from "./approval.mjs";
import { assertRuntimeReady, discoverRuntime } from "./discovery.mjs";
import { formatSkyError } from "./errors.mjs";
import { normalizeKeyChord } from "./keymap.mjs";

const MAX_CACHED_SCREENSHOTS = 30;

export class SkyBridge {
  constructor(options = {}) {
    this.runtime = options.runtime || discoverRuntime();
    this.approvals =
      options.approvals || new ApprovalManager(this.runtime.approvalsPath, options);
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.sessionId = crypto.randomUUID();
    this.turnCounter = 0;
    this.activeTurnId = null;
    this.appCache = null;
    this.startingPromise = null;
  }

  async ensureStarted() {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return;
    }
    if (this.startingPromise) {
      return this.startingPromise;
    }
    this.startingPromise = this._start().finally(() => {
      this.startingPromise = null;
    });
    return this.startingPromise;
  }

  async _start() {
    assertRuntimeReady(this.runtime);

    const child = spawn(this.runtime.nodeReplBin, [], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        CODEX_HOME: this.runtime.codexHome,
        NODE_REPL_NODE_PATH: this.runtime.nodeBin,
        NODE_REPL_NODE_MODULE_DIRS: this.runtime.nodeModulesDir,
        NODE_REPL_TRUSTED_CODE_PATHS: `${this.runtime.codexHome}:${this.runtime.nodeModulesDir}`,
        NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: "@oai/sky/service" }),
        SKY_CUA_SERVICE_PATH: this.runtime.skyAppPath,
        NODE_REPL_LAZY_TRUSTED_WORKER: "0",
        NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS: "1000",
        CUA_REPL_ENABLED_SURFACES: "computer",
        NODE_REPL_UNTRUSTED_ENV_ALLOWLIST: "CUA_REPL_ENABLED_SURFACES",
        NODE_REPL_JS_BANNER: "",
      },
    });

    this.child = child;
    const rl = readline.createInterface({ input: child.stdout });

    rl.on("line", (line) => {
      if (!line.trim()) return;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        return;
      }

      if (msg.id !== undefined && this.pending.has(msg.id) && !msg.method) {
        const entry = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      if (msg.method && msg.id !== undefined) {
        this._handleServerRequest(msg).catch(() => {
          this._sendRaw({
            jsonrpc: "2.0",
            id: msg.id,
            result: { action: "cancel" },
          });
        });
      }
    });

    const onExit = () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error("node_repl process exited unexpectedly"));
      }
      this.pending.clear();
      if (this.child === child) {
        this.child = null;
      }
    };

    child.once("exit", onExit);
    child.once("error", onExit);

    await this._rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: { elicitation: {} },
      clientInfo: { name: "codex-computer-use", version: "0.1.0" },
    });
    this._sendRaw({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async _handleServerRequest(msg) {
    if (
      msg.method === "elicitation/create" ||
      msg.method === "openai/elicitation/create"
    ) {
      const result = await this.approvals.handleElicitation(msg.params || {});
      this._sendRaw({ jsonrpc: "2.0", id: msg.id, result });
      return;
    }
    this._sendRaw({
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `Unsupported method: ${msg.method}` },
    });
  }

  _sendRaw(payload) {
    if (this.child && this.child.stdin.writable) {
      this.child.stdin.write(JSON.stringify(payload) + "\n");
    }
  }

  _rpc(method, params = {}, timeoutMs = 90000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this._sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  async _evalSky(title, bodyCode, argsObj = {}) {
    await this.ensureStarted();
    if (!this.activeTurnId) {
      this.activeTurnId = `turn-${++this.turnCounter}`;
    }

    const wrappedCode = `{
      const __sky = (globalThis.__ccuSky ??= (await import("@oai/sky")).sky);
      const __args = ${JSON.stringify(argsObj)};
      ${bodyCode}
    }`;

    const res = await this._rpc("tools/call", {
      name: "js",
      arguments: { title, code: wrappedCode },
    });

    if (res?.isError) {
      const errText = (res.content || [])
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      throw new Error(formatSkyError(errText || "Unknown Sky execution error"));
    }

    const textBlocks = (res?.content || [])
      .filter((c) => c.type === "text")
      .map((c) => c.text);
    const imageBlocks = (res?.content || []).filter((c) => c.type === "image");

    const lastText = textBlocks.length > 0 ? textBlocks[textBlocks.length - 1] : "{}";
    let data = {};
    try {
      data = JSON.parse(lastText);
    } catch {
      data = { rawText: lastText };
    }

    return { data, imageBlocks };
  }

  /**
   * Resolves a user-supplied app string (bundle ID, exact display name, or case-insensitive substring)
   * into an unambiguous identifier accepted by `@oai/sky`.
   */
  async resolveApp(appQuery) {
    const query = String(appQuery || "").trim();
    if (!query) throw new Error("App name or bundle ID is required.");
    if (query.includes(".")) return query; // Already looks like a bundle ID or .app path

    const apps = this.appCache || (await this.listApps());
    const lower = query.toLowerCase();

    const exact = apps.filter(
      (a) => a.id.toLowerCase() === lower || a.displayName?.toLowerCase() === lower,
    );
    if (exact.length === 1) return exact[0].id;

    const partial = apps.filter(
      (a) =>
        a.displayName?.toLowerCase().includes(lower) ||
        a.id.toLowerCase().includes(lower),
    );
    if (partial.length === 1) return partial[0].id;
    if (partial.length > 1) {
      const running = partial.filter((a) => a.isRunning);
      if (running.length === 1) return running[0].id;
      const candidates = partial
        .slice(0, 6)
        .map((a) => `${a.displayName || a.id} (${a.id})`)
        .join(", ");
      throw new Error(
        `Ambiguous app "${query}". Matching candidates: ${candidates}. Pass the exact bundle ID.`,
      );
    }
    return query;
  }

  async doctor() {
    const t0 = performance.now();
    const { data } = await this._evalSky(
      "Doctor check",
      `
        const methods = Object.keys(__sky);
        const apps = await __sky.list_apps();
        nodeRepl.write(JSON.stringify({
          target: __sky.target,
          methods,
          appCount: apps.length,
          runningCount: apps.filter(a => a.isRunning).length
        }));
      `,
    );
    const latencyMs = Math.round(performance.now() - t0);
    await this.turnEnded();
    return {
      ok: true,
      latencyMs,
      runtime: {
        cuaNodeDir: this.runtime.cuaNodeDir,
        nodeReplBin: this.runtime.nodeReplBin,
        skyAppPath: this.runtime.skyAppPath,
      },
      sky: data,
      approvals: this.approvals.listRules(),
    };
  }

  async listApps() {
    const { data } = await this._evalSky(
      "List macOS apps",
      `
        const apps = await __sky.list_apps();
        nodeRepl.write(JSON.stringify({ apps }));
      `,
    );
    this.appCache = data.apps || [];
    return this.appCache;
  }

  async getState({ app, full = false, shot = false, shotPath = null }) {
    const resolvedApp = await this.resolveApp(app);
    const { data, imageBlocks } = await this._evalSky(
      `Get state for ${resolvedApp}`,
      `
        const state = await __sky.get_app_state({
          app: __args.app,
          disableDiff: Boolean(__args.full),
        });
        if (__args.shot && state.screenshot?.url) {
          const fsPromises = await import("node:fs/promises");
          const { fileURLToPath } = await import("node:url");
          const bytes = await fsPromises.readFile(fileURLToPath(state.screenshot.url));
          await nodeRepl.emitImage({ bytes, mimeType: "image/png" });
        }
        nodeRepl.write(JSON.stringify({
          app: state.app,
          hasScreenshot: Boolean(state.screenshot?.url),
          text: state.text,
        }));
      `,
      { app: resolvedApp, full, shot: Boolean(shot || shotPath) },
    );

    let savedShot = null;
    if ((shot || shotPath) && imageBlocks.length > 0) {
      const img = imageBlocks[imageBlocks.length - 1];
      const buffer = Buffer.from(img.data, "base64");
      const dims = parseImageDimensions(buffer);
      const ext = dims.format === "jpeg" ? "jpg" : "png";
      const targetPath = shotPath
        ? path.resolve(shotPath)
        : path.join(
            this.runtime.screenshotDir,
            `${Date.now()}-${sanitizeFilename(resolvedApp)}.${ext}`,
          );
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, buffer);
      if (!shotPath) {
        pruneScreenshots(this.runtime.screenshotDir, MAX_CACHED_SCREENSHOTS);
      }
      savedShot = {
        path: targetPath,
        width: dims.width,
        height: dims.height,
        bytes: buffer.length,
      };
    }

    return {
      app: resolvedApp,
      text: data.text || "",
      screenshot: savedShot,
    };
  }

  async click({ app, elementIndex, x, y, mouseButton, clickCount, duration, holdKey }) {
    const resolvedApp = await this.resolveApp(app);
    const payload = { app: resolvedApp };
    if (elementIndex !== undefined) {
      payload.element_index = elementIndex;
    } else {
      payload.x = x;
      payload.y = y;
    }
    if (mouseButton) payload.mouse_button = mouseButton;
    if (clickCount) payload.click_count = clickCount;
    if (duration !== undefined) payload.duration = duration;
    if (holdKey) payload.key = normalizeKeyChord(holdKey);

    await this._evalSky(
      `Click in ${resolvedApp}`,
      `await __sky.click(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      payload,
    );
    return { ok: true, app: resolvedApp };
  }

  async setValue({ app, elementIndex, value }) {
    const resolvedApp = await this.resolveApp(app);
    await this._evalSky(
      `Set value in ${resolvedApp}`,
      `await __sky.set_value(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      { app: resolvedApp, element_index: elementIndex, value: String(value) },
    );
    return { ok: true, app: resolvedApp };
  }

  async typeText({ app, text }) {
    const resolvedApp = await this.resolveApp(app);
    await this._evalSky(
      `Type text in ${resolvedApp}`,
      `await __sky.type_text(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      { app: resolvedApp, text: String(text) },
    );
    return { ok: true, app: resolvedApp };
  }

  async paste({ app, text, format = "text" }) {
    if (!["text", "md", "html"].includes(format)) {
      throw new Error(`Invalid paste format "${format}". Expected: text, md, or html.`);
    }
    const resolvedApp = await this.resolveApp(app);
    await this._evalSky(
      `Paste (${format}) in ${resolvedApp}`,
      `await __sky.paste(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      { app: resolvedApp, text: String(text), format },
    );
    return { ok: true, app: resolvedApp, format };
  }

  async pressKey({ app, key, duration }) {
    const resolvedApp = await this.resolveApp(app);
    const normalizedKey = normalizeKeyChord(key);
    const payload = { app: resolvedApp, key: normalizedKey };
    if (duration !== undefined) payload.duration = duration;
    await this._evalSky(
      `Press key ${normalizedKey} in ${resolvedApp}`,
      `await __sky.press_key(__args); nodeRepl.write(JSON.stringify({ ok: true, key: __args.key }));`,
      payload,
    );
    return { ok: true, app: resolvedApp, key: normalizedKey };
  }

  async scroll({ app, direction, pages = 1, elementIndex, x, y }) {
    const resolvedApp = await this.resolveApp(app);
    const payload = { app: resolvedApp, direction, pages };
    if (elementIndex !== undefined) payload.element_index = elementIndex;
    else if (x !== undefined && y !== undefined) {
      payload.x = x;
      payload.y = y;
    }
    await this._evalSky(
      `Scroll ${direction} in ${resolvedApp}`,
      `await __sky.scroll(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      payload,
    );
    return { ok: true, app: resolvedApp };
  }

  async drag({ app, fromX, fromY, toX, toY }) {
    const resolvedApp = await this.resolveApp(app);
    await this._evalSky(
      `Drag in ${resolvedApp}`,
      `await __sky.drag(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      { app: resolvedApp, from_x: fromX, from_y: fromY, to_x: toX, to_y: toY },
    );
    return { ok: true, app: resolvedApp };
  }

  async selectText({ app, elementIndex, text, prefix, suffix, mode = "text" }) {
    const modeMap = {
      text: "text",
      before: "cursor_before",
      cursor_before: "cursor_before",
      after: "cursor_after",
      cursor_after: "cursor_after",
    };
    const selection_type = modeMap[mode];
    if (!selection_type) {
      throw new Error(`Invalid selection mode "${mode}". Expected: text, before, or after.`);
    }
    const resolvedApp = await this.resolveApp(app);
    const payload = {
      app: resolvedApp,
      element_index: elementIndex,
      text: String(text),
      selection_type,
    };
    if (prefix !== undefined) payload.prefix = prefix;
    if (suffix !== undefined) payload.suffix = suffix;

    await this._evalSky(
      `Select text in ${resolvedApp}`,
      `await __sky.select_text(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      payload,
    );
    return { ok: true, app: resolvedApp };
  }

  async secondaryAction({ app, elementIndex, action }) {
    const resolvedApp = await this.resolveApp(app);
    await this._evalSky(
      `Secondary action "${action}" in ${resolvedApp}`,
      `await __sky.perform_secondary_action(__args); nodeRepl.write(JSON.stringify({ ok: true }));`,
      { app: resolvedApp, element_index: elementIndex, action: String(action) },
    );
    return { ok: true, app: resolvedApp, action };
  }

  async turnEnded() {
    if (!this.child || !this.activeTurnId) return { ok: true, skipped: true };
    const turnId = this.activeTurnId;
    this.activeTurnId = null;
    try {
      await this._rpc(
        "tools/call",
        {
          name: "turn_ended",
          arguments: {
            hook_event_name: "Stop",
            session_id: this.sessionId,
            turn_id: turnId,
          },
        },
        5000,
      );
    } catch {
      // Best-effort HUD dismissal
    }
    return { ok: true };
  }

  async reset() {
    if (!this.child) return { ok: true };
    await this.turnEnded();
    await this._rpc("tools/call", { name: "js_reset", arguments: {} }, 10000);
    this.appCache = null;
    return { ok: true };
  }

  async close() {
    await this.turnEnded();
    if (this.child) {
      const c = this.child;
      this.child = null;
      c.kill("SIGTERM");
    }
  }
}

export function parseImageDimensions(buf) {
  // PNG magic: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    buf.length >= 24 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return {
      format: "png",
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }
  // JPEG SOF0/SOF2 scan
  if (buf.length >= 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buf.length) {
      if (buf[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buf[offset + 1];
      if (marker === 0xc0 || marker === 0xc2) {
        return {
          format: "jpeg",
          height: buf.readUInt16BE(offset + 5),
          width: buf.readUInt16BE(offset + 7),
        };
      }
      const segLen = buf.readUInt16BE(offset + 2);
      if (segLen < 2) break;
      offset += 2 + segLen;
    }
    return { format: "jpeg", width: null, height: null };
  }
  return { format: "png", width: null, height: null };
}

function sanitizeFilename(input) {
  return String(input).replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 64);
}

function pruneScreenshots(dir, keepCount) {
  try {
    const entries = fs
      .readdirSync(dir)
      .map((name) => {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        return { full, mtimeMs: stat.mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const old of entries.slice(keepCount)) {
      fs.rmSync(old.full, { force: true });
    }
  } catch {
    // Ignore cleanup errors
  }
}
