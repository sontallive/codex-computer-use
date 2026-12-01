#!/usr/bin/env node
/**
 * Minimal empirical connectivity & capability probe for Codex App's Computer Use runtime.
 *
 * Verifies:
 * 1. Spawning OpenAI's signed `node_repl` MCP server over stdio without ChatGPT.app UI pipes
 * 2. Eager trusted worker initialization (`NODE_REPL_LAZY_TRUSTED_WORKER=0`)
 * 3. Banner-free `@oai/sky` loading (avoiding 21 KB ChatGPT prompt injection)
 * 4. End-to-end IPC round-trip to `SkyComputerUseService` (`list_apps`) + `turn_ended` cleanup
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const CUA_NODE_ROOT = "/Applications/ChatGPT.app/Contents/Resources/cua_node";
const NODE_REPL_BIN = path.join(CUA_NODE_ROOT, "bin/node_repl");
const NODE_BIN = path.join(CUA_NODE_ROOT, "bin/node");
const NODE_MODULES_DIR = path.join(CUA_NODE_ROOT, "lib/node_modules");
const CODEX_HOME = path.join(os.homedir(), ".codex");

const CANDIDATE_SKY_APPS = [
  path.join(CODEX_HOME, "computer-use", "Codex Computer Use.app"),
  path.join(NODE_MODULES_DIR, "@oai/sky", "Codex Computer Use.app"),
];
const SKY_APP_PATH = CANDIDATE_SKY_APPS.find((p) => fs.existsSync(p));

if (!fs.existsSync(NODE_REPL_BIN) || !SKY_APP_PATH) {
  console.error("Missing required ChatGPT.app / Codex Computer Use runtime.");
  process.exit(1);
}

const t0 = performance.now();
const child = spawn(NODE_REPL_BIN, [], {
  stdio: ["pipe", "pipe", "pipe"],
  env: {
    ...process.env,
    CODEX_HOME,
    NODE_REPL_NODE_PATH: NODE_BIN,
    NODE_REPL_NODE_MODULE_DIRS: NODE_MODULES_DIR,
    NODE_REPL_TRUSTED_CODE_PATHS: `${CODEX_HOME}:${NODE_MODULES_DIR}`,
    NODE_REPL_TRUSTED_SERVICES: JSON.stringify({ sky: "@oai/sky/service" }),
    SKY_CUA_SERVICE_PATH: SKY_APP_PATH,
    NODE_REPL_LAZY_TRUSTED_WORKER: "0",
    NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS: "1000",
    CUA_REPL_ENABLED_SURFACES: "computer",
    NODE_REPL_UNTRUSTED_ENV_ALLOWLIST: "CUA_REPL_ENABLED_SURFACES",
    NODE_REPL_JS_BANNER: "",
  },
});

const rl = readline.createInterface({ input: child.stdout });
const pending = new Map();
let nextId = 1;

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  } else if (msg.method && msg.id !== undefined) {
    // Cleanly cancel unexpected server-initiated requests (e.g. elicitation/create) during read-only probe
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { action: "cancel" } }) + "\n",
    );
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

try {
  const initRes = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: { elicitation: {} },
    clientInfo: { name: "codex-computer-use-probe", version: "0.1.0" },
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

  const tCall = performance.now();
  const res = await rpc("tools/call", {
    name: "js",
    arguments: {
      title: "Probe @oai/sky methods and app inventory",
      code: `
        const { sky } = await import("@oai/sky");
        const methods = Object.keys(sky);
        const apps = await sky.list_apps();
        nodeRepl.write(JSON.stringify({
          target: sky.target,
          methods,
          appCount: apps.length,
          runningApps: apps.filter(a => a.isRunning).map(a => ({ id: a.id, displayName: a.displayName })),
        }));
      `,
    },
  });
  const callMs = Math.round(performance.now() - tCall);
  const totalMs = Math.round(performance.now() - t0);

  await rpc("tools/call", {
    name: "turn_ended",
    arguments: { hook_event_name: "Stop", session_id: "probe", turn_id: "probe-1" },
  });

  console.log(
    JSON.stringify(
      {
        serverInfo: initRes.serverInfo,
        timingMs: { totalStartupAndCall: totalMs, skyCallOnly: callMs },
        payloadBlocks: res.content.length,
        data: JSON.parse(res.content[0].text),
      },
      null,
      2,
    ),
  );
} finally {
  child.kill("SIGTERM");
}
