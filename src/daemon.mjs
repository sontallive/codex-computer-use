import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { assertRuntimeReady, discoverRuntime } from "./discovery.mjs";
import { SkyBridge } from "./sky-bridge.mjs";

const TURN_IDLE_MS = Number(process.env.CCU_TURN_IDLE_MS || 20_000);
const DAEMON_IDLE_MS = Number(process.env.CCU_DAEMON_IDLE_MS || 300_000);

/**
 * Runs the background session worker that keeps `node_repl` warm (~145ms calls),
 * preserves AX Tree Diffing across CLI invocations, auto-dismisses the HUD after 20s idle,
 * and self-terminates after 5 minutes of inactivity.
 */
export async function runDaemonServer() {
  const runtime = discoverRuntime();
  fs.mkdirSync(runtime.stateDir, { recursive: true, mode: 0o700 });

  // Clean up stale socket if no live server is listening
  if (fs.existsSync(runtime.socketPath)) {
    const alive = await tryConnectSocket(runtime.socketPath, 300);
    if (alive) {
      alive.end();
      return; // Another daemon instance is already active
    }
    fs.rmSync(runtime.socketPath, { force: true });
  }

  const bridge = new SkyBridge({ runtime });
  let turnTimer = null;
  let shutdownTimer = null;
  let activeRequests = 0;

  const scheduleTimers = () => {
    if (turnTimer) clearTimeout(turnTimer);
    if (shutdownTimer) clearTimeout(shutdownTimer);
    if (activeRequests > 0) return;

    turnTimer = setTimeout(() => {
      bridge.turnEnded().catch(() => {});
    }, TURN_IDLE_MS);

    shutdownTimer = setTimeout(() => {
      shutdown();
    }, DAEMON_IDLE_MS);
  };

  const server = net.createServer((socket) => {
    const rl = readline.createInterface({ input: socket });
    rl.on("line", async (line) => {
      if (!line.trim()) return;
      activeRequests++;
      if (turnTimer) clearTimeout(turnTimer);
      if (shutdownTimer) clearTimeout(shutdownTimer);

      let req;
      try {
        req = JSON.parse(line);
      } catch {
        activeRequests--;
        scheduleTimers();
        socket.write(JSON.stringify({ ok: false, error: "Invalid JSON request" }) + "\n");
        return;
      }

      try {
        if (req.method === "shutdown") {
          socket.write(JSON.stringify({ ok: true, result: { stopped: true } }) + "\n");
          activeRequests--;
          await shutdown();
          return;
        }
        const result = await dispatchBridgeMethod(bridge, req.method, req.params || {});
        socket.write(JSON.stringify({ ok: true, result }) + "\n");
      } catch (err) {
        socket.write(
          JSON.stringify({ ok: false, error: err?.message || String(err) }) + "\n",
        );
      } finally {
        activeRequests = Math.max(0, activeRequests - 1);
        scheduleTimers();
      }
    });
  });

  async function shutdown() {
    if (turnTimer) clearTimeout(turnTimer);
    if (shutdownTimer) clearTimeout(shutdownTimer);
    server.close();
    try {
      fs.rmSync(runtime.socketPath, { force: true });
    } catch {}
    await bridge.close();
    process.exit(0);
  }

  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(runtime.socketPath, () => {
      try {
        fs.chmodSync(runtime.socketPath, 0o600);
      } catch {}
      resolve();
    });
  });

  scheduleTimers();
}

async function dispatchBridgeMethod(bridge, method, params) {
  switch (method) {
    case "ping":
      return { pid: process.pid };
    case "doctor":
      return bridge.doctor();
    case "listApps":
      return bridge.listApps();
    case "getState":
      return bridge.getState(params);
    case "click":
      return bridge.click(params);
    case "setValue":
      return bridge.setValue(params);
    case "typeText":
      return bridge.typeText(params);
    case "paste":
      return bridge.paste(params);
    case "pressKey":
      return bridge.pressKey(params);
    case "scroll":
      return bridge.scroll(params);
    case "drag":
      return bridge.drag(params);
    case "selectText":
      return bridge.selectText(params);
    case "secondaryAction":
      return bridge.secondaryAction(params);
    case "turnEnded":
      return bridge.turnEnded();
    case "reset":
      return bridge.reset();
    case "syncApproval":
      if (params.decision === "deny" && params.bundleId) {
        bridge.approvals.sessionAllowed.delete(params.bundleId);
      }
      return { ok: true };
    default:
      throw new Error(`Unknown daemon method: ${method}`);
  }
}

export async function callDaemon(method, params = {}, options = {}) {
  const runtime = options.runtime || discoverRuntime();
  let socket = await tryConnectSocket(runtime.socketPath, 400);

  if (!socket) {
    if (options.spawnIfMissing === false) {
      return null;
    }
    await spawnBackgroundDaemon(runtime);
    const deadline = Date.now() + 6000;
    while (!socket && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 80));
      socket = await tryConnectSocket(runtime.socketPath, 400);
    }
    if (!socket) {
      throw new Error("Failed to start background Computer Use session daemon.");
    }
  }

  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: socket });
    let settled = false;

    rl.once("line", (line) => {
      settled = true;
      socket.end();
      try {
        const res = JSON.parse(line);
        if (!res.ok) reject(new Error(res.error || "Daemon command failed"));
        else resolve(res.result);
      } catch (err) {
        reject(err);
      }
    });

    socket.once("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    socket.once("close", () => {
      if (!settled) {
        settled = true;
        reject(new Error("Daemon connection closed before replying"));
      }
    });

    socket.write(JSON.stringify({ method, params }) + "\n");
  });
}

async function spawnBackgroundDaemon(runtime) {
  assertRuntimeReady(runtime);
  fs.mkdirSync(runtime.stateDir, { recursive: true, mode: 0o700 });
  const entryScript = fileURLToPath(new URL("../bin/ccu.mjs", import.meta.url));
  // Run daemon on cua_node/bin/node (signed with OpenAI TeamID 2DC432GLL2) so node_repl's parent check succeeds
  const child = spawn(runtime.nodeBin, [entryScript, "__daemon"], {
    detached: true,
    stdio: "ignore",
    env: process.env,
  });
  child.unref();
}

function tryConnectSocket(socketPath, timeoutMs) {
  return new Promise((resolve) => {
    if (!fs.existsSync(socketPath)) {
      resolve(null);
      return;
    }
    const socket = net.createConnection(socketPath);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(null);
    }, timeoutMs);

    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(null);
    });
  });
}
