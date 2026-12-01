import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import { ApprovalManager } from "./approval.mjs";
import { assertRuntimeReady, discoverRuntime } from "./discovery.mjs";
import { formatSkyError, isRecoverableBridgeStartupError } from "./errors.mjs";
import { normalizeKeyChord } from "./keymap.mjs";

const execFileAsync = promisify(execFile);
const MAX_CACHED_SCREENSHOTS = 30;

const SELECT_MODE_MAP = {
  text: "text",
  before: "cursor_before",
  cursor_before: "cursor_before",
  after: "cursor_after",
  cursor_after: "cursor_after",
};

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
      protocolVersion: "2025-11-25",
      capabilities: { elicitation: {} },
      clientInfo: { name: "codex-computer-use", version: "0.1.0" },
    });
    this._sendRaw({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  _killChildNow() {
    if (this.child) {
      const c = this.child;
      this.child = null;
      try {
        c.kill("SIGKILL");
      } catch {}
    }
  }

  async _resetStuckSkyService() {
    this._killChildNow();
    this.sessionId = crypto.randomUUID();
    this.activeTurnId = null;
    try {
      await execFileAsync("/usr/bin/killall", ["SkyComputerUseService"], { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 250));
    } catch {
      // Ignore if already exited
    }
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

  async _evalSky(title, bodyCode, argsObj = {}, allowRetry = true) {
    const callT0 = performance.now();
    try {
      await this.ensureStarted();
      const turnId = crypto.randomUUID();
      this.activeTurnId = turnId;

      const wrappedCode = `{
        const __sky = (globalThis.__ccuSky ??= (await import("@oai/sky")).sky);
        const __args = ${JSON.stringify(argsObj)};
        ${bodyCode}
      }`;

      const res = await this._rpc("tools/call", {
        name: "js",
        arguments: { title, code: wrappedCode },
        _meta: {
          callId: crypto.randomUUID(),
          "x-codex-turn-metadata": {
            session_id: this.sessionId,
            thread_id: this.sessionId,
            turn_id: turnId,
            turn_started_at_unix_ms: Date.now(),
          },
        },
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
    } catch (err) {
      const elapsedMs = performance.now() - callT0;
      const errMsg = err?.message || String(err);

      if (
        errMsg.includes("explicitly stopped by the user for this turn") ||
        errMsg.includes("-10012")
      ) {
        // Clear latched service stop state so subsequent turns work cleanly
        await this._resetStuckSkyService();
        if (allowRetry && elapsedMs < 450) {
          // Instantaneous rejection (<450ms) on a brand-new turn means SkyComputerUseService
          // was still holding a stale stop flag from an earlier turn; retry once cleanly.
          return this._evalSky(title, bodyCode, argsObj, false);
        }
        throw err;
      }

      if (isRecoverableBridgeStartupError(err)) {
        // `@oai/sky` caches client creation in a module-level promise without `.catch()`;
        // killing `node_repl` ensures a transient startup glitch never poisons future calls.
        this._killChildNow();
        if (allowRetry) {
          return this._evalSky(title, bodyCode, argsObj, false);
        }
      }
      throw err;
    }
  }

  /**
   * Resolves a user-supplied app string (bundle ID, exact display name, or case-insensitive substring)
   * into an unambiguous identifier accepted by `@oai/sky`.
   */
  async resolveApp(appQuery) {
    const query = String(appQuery || "").trim();
    if (!query) throw new Error("App name or bundle ID is required.");
    if (query.includes(".")) return query; // Already looks like a bundle ID or .app path

    const apps = this.appCache || (await this.listApps({ keepTurnOpen: true }));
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

  async listApps({ keepTurnOpen = false } = {}) {
    const { data } = await this._evalSky(
      "List macOS apps",
      `
        const apps = await __sky.list_apps();
        nodeRepl.write(JSON.stringify({ apps }));
      `,
    );
    this.appCache = data.apps || [];
    if (!keepTurnOpen) {
      await this.turnEnded();
    }
    return this.appCache;
  }

  /**
   * Executes one or more steps against `app` inside a SINGLE `node_repl` turn (matching Codex's
   * native `cua_repl` batching), auto-launching the target app if needed, optionally capturing
   * the resulting AX state / window screenshot, and optionally ending the turn to dismiss the HUD.
   */
  async batch({
    app,
    steps = [],
    full = false,
    shot = false,
    shotPath = null,
    includeState = true,
    stop = false,
  }) {
    const resolvedApp = await this.resolveApp(app);
    const wantShot = Boolean(shot || shotPath);
    const wantState = Boolean(includeState || wantShot);
    const preparedSteps = steps.map((s) => prepareBatchStep(s));

    const { data, imageBlocks } = await this._evalSky(
      `Batch (${preparedSteps.length} step${preparedSteps.length === 1 ? "" : "s"}) in ${resolvedApp}`,
      `
        let lastExplicitState = null;
        let autoLaunched = false;

        const execStep = async (step) => {
          switch (step.op) {
            case "state":
              lastExplicitState = await __sky.get_app_state({
                app: __args.app,
                disableDiff: Boolean(step.full),
              });
              return;
            case "click":
              await __sky.click({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "setValue":
              await __sky.set_value({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "typeText":
              await __sky.type_text({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "paste":
              await __sky.paste({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "pressKey":
              await __sky.press_key({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "scroll":
              await __sky.scroll({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "drag":
              await __sky.drag({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "selectText":
              await __sky.select_text({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "secondaryAction":
              await __sky.perform_secondary_action({ app: __args.app, ...step.payload });
              lastExplicitState = null;
              return;
            case "wait":
              await new Promise((r) => setTimeout(r, step.ms));
              return;
            default:
              throw new Error("Unsupported batch op: " + step.op);
          }
        };

        for (const step of __args.steps) {
          try {
            await execStep(step);
          } catch (err) {
            const msg = String(err?.message || err);
            if (
              !autoLaunched &&
              step.op !== "state" &&
              (msg.includes("-10007") ||
                msg.includes("Computer Use is not active for") ||
                msg.includes("get_app_state") ||
                /not running|not found/i.test(msg))
            ) {
              await __sky.get_app_state({ app: __args.app, disableDiff: true });
              autoLaunched = true;
              await execStep(step);
            } else {
              throw err;
            }
          }
        }

        let finalState = null;
        if (__args.wantState) {
          finalState =
            lastExplicitState ||
            (await __sky.get_app_state({
              app: __args.app,
              disableDiff: Boolean(__args.full || autoLaunched),
            }));

          if (__args.wantShot && finalState?.screenshot?.url) {
            const fsPromises = await import("node:fs/promises");
            const { fileURLToPath } = await import("node:url");
            const bytes = await fsPromises.readFile(fileURLToPath(finalState.screenshot.url));
            await nodeRepl.emitImage({ bytes, mimeType: "image/png" });
          }
        }

        nodeRepl.write(JSON.stringify({
          app: finalState?.app || __args.app,
          hasState: Boolean(finalState),
          text: finalState?.text || null,
        }));
      `,
      {
        app: resolvedApp,
        steps: preparedSteps,
        full: Boolean(full),
        wantState,
        wantShot,
      },
    );

    const savedShot = wantShot ? this._persistScreenshot(resolvedApp, imageBlocks, shotPath) : null;

    if (stop) {
      await this.turnEnded();
    }

    return {
      ok: true,
      app: resolvedApp,
      stepsRun: preparedSteps.length,
      hasState: Boolean(data.hasState),
      text: data.text ?? null,
      screenshot: savedShot,
      stopped: Boolean(stop),
    };
  }

  _persistScreenshot(resolvedApp, imageBlocks, shotPath) {
    if (!imageBlocks || imageBlocks.length === 0) return null;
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
    return {
      path: targetPath,
      width: dims.width,
      height: dims.height,
      bytes: buffer.length,
    };
  }

  async getState({ app, full = false, shot = false, shotPath = null, stop = false }) {
    return this.batch({
      app,
      steps: [{ op: "state", full: Boolean(full) }],
      full,
      shot,
      shotPath,
      includeState: true,
      stop,
    });
  }

  async click({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "click", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async setValue({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "setValue", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async typeText({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "typeText", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async paste({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "paste", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async pressKey({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "pressKey", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async scroll({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "scroll", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async drag({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "drag", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async selectText({ app, state = false, full = false, shot = false, shotPath = null, stop = false, ...rest }) {
    return this.batch({
      app,
      steps: [{ op: "selectText", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
  }

  async secondaryAction({
    app,
    state = false,
    full = false,
    shot = false,
    shotPath = null,
    stop = false,
    ...rest
  }) {
    return this.batch({
      app,
      steps: [{ op: "secondaryAction", ...rest }],
      full,
      shot,
      shotPath,
      includeState: Boolean(state || shot || shotPath),
      stop,
    });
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

export function prepareBatchStep(step) {
  switch (step.op) {
    case "state":
      return { op: "state", full: Boolean(step.full) };

    case "click": {
      const payload = {};
      if (step.elementIndex !== undefined) {
        payload.element_index = step.elementIndex;
      } else {
        payload.x = step.x;
        payload.y = step.y;
      }
      if (step.mouseButton) payload.mouse_button = step.mouseButton;
      if (step.clickCount) payload.click_count = step.clickCount;
      if (step.duration !== undefined) payload.duration = step.duration;
      if (step.holdKey) payload.key = normalizeKeyChord(step.holdKey);
      return { op: "click", payload };
    }

    case "setValue":
      return {
        op: "setValue",
        payload: { element_index: step.elementIndex, value: String(step.value) },
      };

    case "typeText":
      return {
        op: "typeText",
        payload: { text: String(step.text) },
      };

    case "paste": {
      const format = step.format || "text";
      if (!["text", "md", "html"].includes(format)) {
        throw new Error(`Invalid paste format "${format}". Expected: text, md, or html.`);
      }
      return {
        op: "paste",
        payload: { text: String(step.text), format },
      };
    }

    case "pressKey": {
      const normalizedKey = normalizeKeyChord(step.key);
      const payload = { key: normalizedKey };
      if (step.duration !== undefined) payload.duration = step.duration;
      return { op: "pressKey", payload };
    }

    case "scroll": {
      const payload = { direction: step.direction, pages: step.pages ?? 1 };
      if (step.elementIndex !== undefined) payload.element_index = step.elementIndex;
      else if (step.x !== undefined && step.y !== undefined) {
        payload.x = step.x;
        payload.y = step.y;
      }
      return { op: "scroll", payload };
    }

    case "drag":
      return {
        op: "drag",
        payload: {
          from_x: step.fromX,
          from_y: step.fromY,
          to_x: step.toX,
          to_y: step.toY,
        },
      };

    case "selectText": {
      const selection_type = SELECT_MODE_MAP[step.mode || "text"];
      if (!selection_type) {
        throw new Error(`Invalid selection mode "${step.mode}". Expected: text, before, or after.`);
      }
      const payload = {
        element_index: step.elementIndex,
        text: String(step.text),
        selection_type,
      };
      if (step.prefix !== undefined) payload.prefix = step.prefix;
      if (step.suffix !== undefined) payload.suffix = step.suffix;
      return { op: "selectText", payload };
    }

    case "secondaryAction":
      return {
        op: "secondaryAction",
        payload: { element_index: step.elementIndex, action: String(step.action) },
      };

    case "wait": {
      const sec = Number(step.seconds);
      if (!Number.isFinite(sec) || sec < 0 || sec > 30) {
        throw new Error(`Invalid wait duration "${step.seconds}". Expected 0..30 seconds.`);
      }
      return { op: "wait", ms: Math.round(sec * 1000) };
    }

    default:
      throw new Error(`Unknown step op "${step.op}"`);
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
