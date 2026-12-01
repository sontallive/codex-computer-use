import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { ApprovalManager } from "./approval.mjs";
import { callDaemon, runDaemonServer } from "./daemon.mjs";
import { discoverRuntime } from "./discovery.mjs";

const HELP_TEXT = `codex-computer-use (ccu) - macOS Computer Use CLI powered by Codex / ChatGPT Desktop

Usage:
  ccu doctor                                     Check runtime, permissions, and service health
  ccu apps [--running] [--json]                  List discoverable and running macOS apps
  ccu state <app> [--full] [--shot [out.png]]    Read app Accessibility (AX) tree (diff by default) & optional screenshot
  ccu click <app> <el | x,y> [options]           Click an AX element index (e.g. 42) or window coordinates (e.g. 320,240)
  ccu set <app> <el> <value>                     Set value of an editable AX element directly
  ccu type <app> <text>                          Type text into current focus
  ccu paste <app> [text] [--stdin] [--format f]  Paste text/md/html and automatically restore original clipboard
  ccu key <app> <chord> [--duration <sec>]       Press a key or chord (e.g. Return, Escape, cmd+c, cmd+shift+p)
  ccu scroll <app> <dir> [pages] [--at <el|x,y>] Scroll up/down/left/right by pages (default 1)
  ccu drag <app> <fromX,fromY> <toX,toY>         Drag between window screenshot coordinates
  ccu select <app> <el> <text> [options]         Select text inside an editable element
  ccu action <app> <el> <actionName>             Perform a secondary AX action (e.g. "Show Menu", "Expand")
  ccu stop [--kill]                              End active turn & dismiss HUD (--kill stops background daemon)
  ccu allow <bundleId> | deny <bundleId>         Pre-authorize or block an app bundle ID
  ccu approvals                                  List current app approval rules
  ccu skill [install|remove]                     Repair or remove local Agent Skill symlinks (auto-run on npm i -g)

Click options:
  --right | --middle    Mouse button (default: left)
  --double | --triple   Click count (or --count <n>)
  --hold-key <chord>    Hold modifier/key chord during click
  --duration <sec>      Hold mouse button down for <sec> seconds

Select options:
  --prefix <str>        Disambiguating text immediately before target
  --suffix <str>        Disambiguating text immediately after target
  --mode <m>            text (default) | before | after
`;

export async function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];

  if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
    console.log(HELP_TEXT);
    return;
  }

  if (cmd === "__daemon") {
    await runDaemonServer();
    return;
  }

  if (cmd === "__postinstall") {
    runPostinstallHook();
    return;
  }

  const rest = argv.slice(1);

  switch (cmd) {
    case "doctor": {
      const { values } = parseArgs({
        args: rest,
        options: { json: { type: "boolean", default: false } },
      });
      const res = await callDaemon("doctor");
      if (values.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`✓ Runtime OK (${res.latencyMs}ms)`);
        console.log(`  node_repl : ${res.runtime.nodeReplBin}`);
        console.log(`  Sky app   : ${res.runtime.skyAppPath}`);
        console.log(
          `  Sky target: ${res.sky.target} (${res.sky.runningCount}/${res.sky.appCount} apps running)`,
        );
        console.log(`  Methods   : ${res.sky.methods.join(", ")}`);
      }
      return;
    }

    case "apps": {
      const { values } = parseArgs({
        args: rest,
        options: {
          running: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      let apps = await callDaemon("listApps");
      if (values.running) apps = apps.filter((a) => a.isRunning);
      if (values.json) {
        console.log(JSON.stringify(apps, null, 2));
      } else {
        for (const a of apps) {
          const badge = a.isRunning ? "[running]" : "         ";
          console.log(`${badge} ${(a.displayName || a.id).padEnd(26)} ${a.id}`);
        }
      }
      return;
    }

    case "state": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          full: { type: "boolean", default: false },
          shot: { type: "boolean", default: false },
          "shot-path": { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(positionals[0], "Usage: ccu state <app> [--full] [--shot [out.png]]");
      const res = await callDaemon("getState", {
        app,
        full: values.full,
        shot: values.shot || Boolean(values["shot-path"]),
        shotPath: values["shot-path"] || null,
      });
      if (values.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`# App: ${res.app}`);
        if (res.screenshot) {
          const dims =
            res.screenshot.width && res.screenshot.height
              ? ` (${res.screenshot.width}x${res.screenshot.height}px)`
              : "";
          console.log(`# Screenshot: ${res.screenshot.path}${dims}`);
        }
        console.log(res.text);
      }
      return;
    }

    case "click": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          right: { type: "boolean", default: false },
          middle: { type: "boolean", default: false },
          double: { type: "boolean", default: false },
          triple: { type: "boolean", default: false },
          count: { type: "string" },
          duration: { type: "string" },
          "hold-key": { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(positionals[0], "Usage: ccu click <app> <elementIndex | x,y>");
      const target = parseTarget(
        requirePositional(positionals[1], "Usage: ccu click <app> <elementIndex | x,y>"),
      );
      const mouseButton = values.right ? "right" : values.middle ? "middle" : undefined;
      const clickCount = values.count
        ? Number(values.count)
        : values.triple
          ? 3
          : values.double
            ? 2
            : undefined;
      const duration = values.duration !== undefined ? Number(values.duration) : undefined;

      const res = await callDaemon("click", {
        app,
        ...target,
        mouseButton,
        clickCount,
        duration,
        holdKey: values["hold-key"],
      });
      outputActionResult(res, values.json);
      return;
    }

    case "set": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const app = requirePositional(positionals[0], "Usage: ccu set <app> <elementIndex> <value>");
      const elementIndex = parseElementIndex(positionals[1]);
      const value = requirePositional(
        positionals.slice(2).join(" "),
        "Usage: ccu set <app> <elementIndex> <value>",
      );
      const res = await callDaemon("setValue", { app, elementIndex, value });
      outputActionResult(res, values.json);
      return;
    }

    case "type": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const app = requirePositional(positionals[0], "Usage: ccu type <app> <text>");
      const text = requirePositional(
        positionals.slice(1).join(" "),
        "Usage: ccu type <app> <text>",
      );
      const res = await callDaemon("typeText", { app, text });
      outputActionResult(res, values.json);
      return;
    }

    case "paste": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          format: { type: "string", default: "text" },
          stdin: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(
        positionals[0],
        "Usage: ccu paste <app> [text] [--stdin] [--format text|md|html]",
      );
      const text = values.stdin
        ? fs.readFileSync(0, "utf8")
        : requirePositional(
            positionals.slice(1).join(" "),
            "Provide text argument or pass --stdin",
          );
      const res = await callDaemon("paste", { app, text, format: values.format });
      outputActionResult(res, values.json);
      return;
    }

    case "key": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          duration: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(positionals[0], "Usage: ccu key <app> <chord>");
      const key = requirePositional(positionals[1], "Usage: ccu key <app> <chord>");
      const duration = values.duration !== undefined ? Number(values.duration) : undefined;
      const res = await callDaemon("pressKey", { app, key, duration });
      outputActionResult(res, values.json);
      return;
    }

    case "scroll": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          at: { type: "string" },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(
        positionals[0],
        "Usage: ccu scroll <app> <up|down|left|right> [pages] [--at <el|x,y>]",
      );
      const direction = requirePositional(
        positionals[1],
        "Usage: ccu scroll <app> <up|down|left|right> [pages]",
      );
      const pages = positionals[2] !== undefined ? Number(positionals[2]) : 1;
      const target = values.at ? parseTarget(values.at) : {};
      const res = await callDaemon("scroll", { app, direction, pages, ...target });
      outputActionResult(res, values.json);
      return;
    }

    case "drag": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const app = requirePositional(positionals[0], "Usage: ccu drag <app> <fromX,fromY> <toX,toY>");
      const from = parseCoordPair(positionals[1], "fromX,fromY");
      const to = parseCoordPair(positionals[2], "toX,toY");
      const res = await callDaemon("drag", {
        app,
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
      });
      outputActionResult(res, values.json);
      return;
    }

    case "select": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          prefix: { type: "string" },
          suffix: { type: "string" },
          mode: { type: "string", default: "text" },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(positionals[0], "Usage: ccu select <app> <el> <text>");
      const elementIndex = parseElementIndex(positionals[1]);
      const text = requirePositional(
        positionals.slice(2).join(" "),
        "Usage: ccu select <app> <el> <text>",
      );
      const res = await callDaemon("selectText", {
        app,
        elementIndex,
        text,
        prefix: values.prefix,
        suffix: values.suffix,
        mode: values.mode,
      });
      outputActionResult(res, values.json);
      return;
    }

    case "action": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { json: { type: "boolean", default: false } },
      });
      const app = requirePositional(positionals[0], "Usage: ccu action <app> <el> <actionName>");
      const elementIndex = parseElementIndex(positionals[1]);
      const action = requirePositional(
        positionals.slice(2).join(" "),
        "Usage: ccu action <app> <el> <actionName>",
      );
      const res = await callDaemon("secondaryAction", { app, elementIndex, action });
      outputActionResult(res, values.json);
      return;
    }

    case "stop": {
      const { values } = parseArgs({
        args: rest,
        options: {
          kill: { type: "boolean", default: false },
          reset: { type: "boolean", default: false },
        },
      });
      const method = values.kill ? "shutdown" : values.reset ? "reset" : "turnEnded";
      const res = await callDaemon(method, {}, { spawnIfMissing: false });
      console.log(res ? "✓ Session stopped" : "✓ No active session");
      return;
    }

    case "allow":
    case "deny": {
      const target = requirePositional(rest[0], `Usage: ccu ${cmd} <bundleId>`);
      const runtime = discoverRuntime();
      const mgr = new ApprovalManager(runtime.approvalsPath);
      mgr.setRule(target, cmd);
      await callDaemon(
        "syncApproval",
        { bundleId: target, decision: cmd },
        { spawnIfMissing: false },
      ).catch(() => {});
      console.log(`✓ Updated policy: ${cmd} ${target}`);
      return;
    }

    case "approvals": {
      const runtime = discoverRuntime();
      const mgr = new ApprovalManager(runtime.approvalsPath);
      console.log(JSON.stringify(mgr.listRules(), null, 2));
      return;
    }

    case "skill": {
      const action = rest[0] || "install";
      if (action === "remove" || action === "uninstall" || action === "--remove") {
        removeSkillSymlinks();
      } else if (action === "install") {
        installSkillSymlinks();
      } else {
        throw new Error(`Unknown skill action "${action}". Usage: ccu skill [install|remove]`);
      }
      return;
    }

    default:
      throw new Error(`Unknown command "${cmd}". Run \`ccu --help\` for usage.`);
  }
}

export function parseTarget(raw) {
  if (raw.includes(",")) {
    return parseCoordPair(raw, "x,y");
  }
  return { elementIndex: parseElementIndex(raw) };
}

function parseElementIndex(raw) {
  if (raw === undefined || raw === "") {
    throw new Error("Element index is required.");
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid element index "${raw}". Pass a non-negative integer or "x,y" coordinates.`);
  }
  return n;
}

function parseCoordPair(raw, label) {
  if (!raw || !raw.includes(",")) {
    throw new Error(`Invalid ${label} "${raw || ""}". Expected format: "320,240".`);
  }
  const [xs, ys] = raw.split(",");
  const x = Number(xs.trim());
  const y = Number(ys.trim());
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new Error(`Invalid ${label} "${raw}". Coordinates must be finite numbers.`);
  }
  return { x, y };
}

export function flattenShotFlag(args) {
  // Supports `ccu state Safari --shot`, `ccu state Safari --shot out.png`, and `ccu state --shot Safari`
  const out = [];
  let seenPositional = false;
  for (let i = 0; i < args.length; i++) {
    const cur = args[i];
    if (cur === "--shot") {
      const next = args[i + 1];
      const looksLikePath =
        next &&
        !next.startsWith("-") &&
        (seenPositional || /\.(png|jpe?g|webp)$/i.test(next) || next.includes("/"));
      if (looksLikePath) {
        out.push("--shot-path", next);
        i++;
      } else {
        out.push("--shot");
      }
    } else {
      if (!cur.startsWith("-")) {
        seenPositional = true;
      }
      out.push(cur);
    }
  }
  return out;
}

function requirePositional(val, usage) {
  if (val === undefined || val === "") {
    throw new Error(usage);
  }
  return val;
}

function outputActionResult(res, asJson) {
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`✓ ok (${res.app})`);
  }
}

export function shouldRunPostinstall(
  env = process.env,
  scriptPath = fileURLToPath(import.meta.url),
) {
  if (env.CCU_SKIP_SKILL_INSTALL === "1" || env.CCU_SKIP_SKILL_INSTALL === "true") {
    return false;
  }
  if (env.CCU_FORCE_POSTINSTALL === "1") {
    return true;
  }
  if (env.CI === "true" || env.CI === "1") {
    return false;
  }
  return (
    env.npm_config_global === "true" ||
    /[\\/](?:\.bun[\\/]install[\\/]global|pnpm[\\/]global)[\\/]/.test(scriptPath)
  );
}

function runPostinstallHook() {
  if (!shouldRunPostinstall()) return;
  try {
    installSkillSymlinks({ quiet: true });
  } catch {
    // Never fail `npm install -g` if user home directory is restricted or sandboxed
  }
}

function resolveUserHome(explicitHome) {
  if (explicitHome) return explicitHome;
  if (process.env.CCU_HOME) return process.env.CCU_HOME;
  if (process.getuid?.() === 0 && process.env.SUDO_USER) {
    const sudoHome = path.join("/Users", process.env.SUDO_USER);
    if (fs.existsSync(sudoHome)) return sudoHome;
  }
  return os.homedir();
}

function maybeFixSudoOwner(targetPath) {
  if (process.getuid?.() === 0 && process.env.SUDO_UID && process.env.SUDO_GID) {
    try {
      fs.lchownSync(targetPath, Number(process.env.SUDO_UID), Number(process.env.SUDO_GID));
    } catch {}
  }
}

function ensureDirOwned(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
    maybeFixSudoOwner(dirPath);
  }
}

export function installSkillSymlinks({ home = resolveUserHome(), quiet = false } = {}) {
  const skillSrc = fileURLToPath(new URL("../skills/computer-use", import.meta.url));
  const agentsRoot = path.join(home, ".agents");
  const agentsSkillsDir = path.join(agentsRoot, "skills");
  const canonicalDest = path.join(agentsSkillsDir, "computer-use");

  ensureDirOwned(agentsRoot);
  ensureDirOwned(agentsSkillsDir);
  replaceSymlink(skillSrc, canonicalDest);
  const linked = [canonicalDest];

  const agentRoots = [path.join(home, ".claude"), path.join(home, ".codex")];
  for (const root of agentRoots) {
    if (fs.existsSync(root)) {
      const skillsDir = path.join(root, "skills");
      ensureDirOwned(skillsDir);
      const dest = path.join(skillsDir, "computer-use");
      replaceSymlink(path.relative(skillsDir, canonicalDest), dest);
      linked.push(dest);
    }
  }

  if (!quiet) {
    for (const dest of linked) {
      console.log(`✓ Linked skill -> ${dest}`);
    }
  }
  return linked;
}

export function removeSkillSymlinks({ home = resolveUserHome(), quiet = false } = {}) {
  const targets = [
    path.join(home, ".claude", "skills", "computer-use"),
    path.join(home, ".codex", "skills", "computer-use"),
    path.join(home, ".agents", "skills", "computer-use"),
  ];
  const removed = [];
  for (const target of targets) {
    try {
      const stat = fs.lstatSync(target);
      if (stat.isSymbolicLink() || stat.isFile()) {
        fs.unlinkSync(target);
        removed.push(target);
      } else if (stat.isDirectory()) {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(target);
      }
    } catch {}
  }
  if (!quiet) {
    if (removed.length === 0) {
      console.log("✓ No installed skill links found");
    } else {
      for (const dest of removed) {
        console.log(`✓ Removed skill -> ${dest}`);
      }
    }
  }
  return removed;
}

function replaceSymlink(target, linkPath) {
  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink() || stat.isFile()) {
      fs.unlinkSync(linkPath);
    } else if (stat.isDirectory()) {
      fs.rmSync(linkPath, { recursive: true, force: true });
    }
  } catch {}
  fs.symlinkSync(target, linkPath);
  maybeFixSudoOwner(linkPath);
}
