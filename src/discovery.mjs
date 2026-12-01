import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Resolves paths to OpenAI's signed `cua_node` runtime and `Codex Computer Use.app` on macOS.
 */
export function discoverRuntime(env = process.env) {
  const home = os.homedir();
  const codexHome = env.CODEX_HOME?.trim() || path.join(home, ".codex");
  const stateDir = env.CCU_STATE_DIR?.trim() || path.join(home, ".codex-computer-use");
  const screenshotDir =
    env.CCU_SCREENSHOT_DIR?.trim() || path.join(os.tmpdir(), "codex-computer-use", "screenshots");

  const cuaNodeCandidates = [
    env.CCU_CUA_NODE_DIR?.trim(),
    "/Applications/ChatGPT.app/Contents/Resources/cua_node",
    path.join(home, "Applications/ChatGPT.app/Contents/Resources/cua_node"),
    "/Applications/Codex.app/Contents/Resources/cua_node",
    path.join(home, "Applications/Codex.app/Contents/Resources/cua_node"),
  ].filter(Boolean);

  const cuaNodeDir =
    cuaNodeCandidates.find((dir) => fs.existsSync(path.join(dir, "bin/node_repl"))) || null;

  const nodeReplBin = cuaNodeDir ? path.join(cuaNodeDir, "bin/node_repl") : null;
  const nodeBin = cuaNodeDir ? path.join(cuaNodeDir, "bin/node") : null;
  const nodeModulesDir = cuaNodeDir ? path.join(cuaNodeDir, "lib/node_modules") : null;

  const skyAppCandidates = [
    env.CCU_SKY_APP_PATH?.trim(),
    path.join(codexHome, "computer-use", "Codex Computer Use.app"),
    nodeModulesDir ? path.join(nodeModulesDir, "@oai/sky", "Codex Computer Use.app") : null,
  ].filter(Boolean);

  const skyAppPath =
    skyAppCandidates.find((appPath) =>
      fs.existsSync(path.join(appPath, "Contents/MacOS/SkyComputerUseService")),
    ) || null;

  return {
    platform: process.platform,
    codexHome,
    stateDir,
    socketPath: path.join(stateDir, "daemon.sock"),
    approvalsPath: path.join(stateDir, "approvals.json"),
    screenshotDir,
    cuaNodeDir,
    nodeReplBin,
    nodeBin,
    nodeModulesDir,
    skyAppPath,
    candidates: {
      cuaNodeCandidates,
      skyAppCandidates,
    },
  };
}

export function assertRuntimeReady(runtime) {
  if (runtime.platform !== "darwin") {
    throw new Error(`codex-computer-use currently supports macOS (darwin) only; got ${runtime.platform}`);
  }
  if (!runtime.nodeReplBin || !runtime.nodeBin || !runtime.nodeModulesDir) {
    throw new Error(
      `Could not find ChatGPT.app / Codex cua_node runtime.\nChecked:\n  - ${runtime.candidates.cuaNodeCandidates.join("\n  - ")}\nInstall the macOS ChatGPT desktop app or set CCU_CUA_NODE_DIR.`,
    );
  }
  if (!runtime.skyAppPath) {
    throw new Error(
      `Could not find "Codex Computer Use.app".\nChecked:\n  - ${runtime.candidates.skyAppCandidates.join("\n  - ")}\nEnable Computer Use in ChatGPT desktop settings or set CCU_SKY_APP_PATH.`,
    );
  }
}
