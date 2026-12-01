import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { assertRuntimeReady, discoverRuntime } from "./discovery.mjs";
import { SandboxRestrictionError, isRecoverableBridgeStartupError } from "./errors.mjs";
import { SkyBridge } from "./sky-bridge.mjs";

const TURN_IDLE_MS = Number(process.env.CCU_TURN_IDLE_MS || 10_000);
const DAEMON_IDLE_MS = Number(process.env.CCU_DAEMON_IDLE_MS || 300_000);

/**
 * Runs the background session worker that keeps `node_repl` warm,
 * preserves AX Tree Diffing across CLI invocations, auto-dismisses the HUD after 10s idle,
 * and self-terminates after 5 minutes of inactivity (or immediately if startup fails).
 */
export async function runDaemonServer() {
  const runtime = discoverRuntime();
  fs.mkdirSync(runtime.stateDir, { recursive: true, mode: 0o700 });

  // Clean up stale socket only if no live server is listening (never delete on EPERM/EACCES)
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
  let hasHealthySkyCall = false;
  let shuttingDown = false;

  const scheduleTimers = () => {
    if (turnTimer) clearTimeout(turnTimer);
    if (shutdownTimer) clearTimeout(shutdownTimer);
    if (activeRequests > 0 || shuttingDown) return;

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

      let fatalStartupFailure = false;
      try {
        if (req.method === "shutdown") {
          socket.write(JSON.stringify({ ok: true, result: { stopped: true } }) + "\n");
          activeRequests--;
          await shutdown();
          return;
        }
        const result = await dispatchBridgeMethod(bridge, req.method, req.params || {});
        if (req.method !== "ping" && req.method !== "syncApproval") {
          hasHealthySkyCall = true;
        }
        socket.write(JSON.stringify({ ok: true, result }) + "\n");
      } catch (err) {
        const errMsg = err?.message || String(err);
        if (!hasHealthySkyCall && isRecoverableBridgeStartupError(errMsg)) {
          // Never stay resident on `daemon.sock` if this daemon was spawned in a restricted context
          fatalStartupFailure = true;
        }
        socket.write(JSON.stringify({ ok: false, error: errMsg }) + "\n");
      } finally {
        activeRequests = Math.max(0, activeRequests - 1);
        if (fatalStartupFailure) {
          await shutdown();
        } else {
          scheduleTimers();
        }
      }
    });
  });

  async function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;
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
    case "batch":
      return bridge.batch(params);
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
  try {
    return await callDaemonOnce(runtime, method, params, options);
  } catch (err) {
    if (
      options.spawnIfMissing !== false &&
      !options._retried &&
      !(err instanceof SandboxRestrictionError) &&
      isRecoverableBridgeStartupError(err)
    ) {
      // Auto-heal stale/poisoned daemon once transparently
      await killExistingDaemonBestEffort(runtime);
      return callDaemonOnce(runtime, method, params, { ...options, _retried: true });
    }
    throw err;
  }
}

async function callDaemonOnce(runtime, method, params, options) {
  let socket = await tryConnectSocket(runtime.socketPath, 400);

  if (!socket) {
    if (options.spawnIfMissing === false) {
      return null;
    }
    await assertUnixSocketIpcAllowed(runtime.stateDir);
    await spawnBackgroundDaemon(runtime);
    const deadline = Date.now() + 6000;
    while (!socket && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 60));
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

async function killExistingDaemonBestEffort(runtime) {
  try {
    const socket = await tryConnectSocket(runtime.socketPath, 250);
    if (socket) {
      socket.write(JSON.stringify({ method: "shutdown", params: {} }) + "\n");
      socket.end();
      await new Promise((r) => setTimeout(r, 120));
    }
  } catch {}
  try {
    fs.rmSync(runtime.socketPath, { force: true });
  } catch {}
}

/**
 * Verifies in ~1ms that the current process is not inside a Seatbelt sandbox blocking
 * `~/.codex-computer-use` writes or `AF_UNIX` socket connections, BEFORE spawning a daemon
 * that would inherit the sandbox and poison `daemon.sock`.
 */
export async function assertUnixSocketIpcAllowed(stateDir) {
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES" || err?.code === "EROFS") {
      throw new SandboxRestrictionError(`${err.code} creating state dir`);
    }
    throw err;
  }

  const probeSock = path.join(stateDir, `probe-${process.pid}-${Date.now()}.sock`);
  const server = net.createServer((c) => c.end());
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(probeSock, resolve);
    });
    await new Promise((resolve, reject) => {
      const client = net.createConnection(probeSock);
      client.once("connect", () => {
        client.destroy();
        resolve();
      });
      client.once("error", (err) => {
        client.destroy();
        reject(err);
      });
    });
  } catch (err) {
    if (err?.code === "EPERM" || err?.code === "EACCES") {
      throw new SandboxRestrictionError(`${err.code} on AF_UNIX socket`);
    }
    throw err;
  } finally {
    try {
      server.close();
    } catch {}
    try {
      fs.rmSync(probeSock, { force: true });
    } catch {}
  }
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
  return new Promise((resolve, reject) => {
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
    socket.once("error", (err) => {
      clearTimeout(timer);
      socket.destroy();
      if (err?.code === "EPERM" || err?.code === "EACCES") {
        reject(new SandboxRestrictionError(`${err.code} connecting to daemon socket`));
        return;
      }
      resolve(null);
    });
  });
}
