import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { ApprovalManager } from "./approval.mjs";
import { callDaemon, runDaemonServer } from "./daemon.mjs";
import { discoverRuntime } from "./discovery.mjs";

const HELP_TEXT = `codex-computer-use (ccu) - macOS Computer Use CLI powered by Codex / ChatGPT Desktop

Primary Workflow (Fastest — single IPC round-trip, auto-returns updated AX state):
  ccu state <app> [--full] [--shot [out.png]] [--stop]
  ccu do <app> <step1> [step2 ...] [--shot [out.png]] [--full] [--no-state] [--stop]

  Step syntax inside \`ccu do\`:
    "click <el|x,y> [--right|--middle] [--double|--triple] [--hold-key <k>] [--duration <s>]"
    "set <el> <value>"
    "paste [--stdin] [--format text|md|html] <text>"
    "type <text>"
    "key <chord> [--duration <s>]"
    "scroll <up|down|left|right> [pages] [--at <el|x,y>]"
    "drag <fromX,fromY> <toX,toY>"
    "select <el> <text> [--prefix <p>] [--suffix <s>] [--mode text|before|after]"
    "action <el> <actionName>"
    "wait <sec>"

Single-Action & Utility Commands (all action commands also accept -s/--state, --shot, --stop):
  ccu doctor                                     Check runtime, permissions, and service health
  ccu apps [--running] [--json]                  List discoverable and running macOS apps
  ccu click <app> <el | x,y> [options]           Click AX element index (42) or window coords (320,240)
  ccu set <app> <el> <value> [options]           Set value of an editable AX element directly
  ccu type <app> <text> [options]                Type text into current focus
  ccu paste <app> [text] [--stdin] [--format f]  Paste text/md/html and automatically restore clipboard
  ccu key <app> <chord> [--duration <sec>]       Press key or chord (Return, Escape, cmd+c, cmd+shift+p)
  ccu scroll <app> <dir> [pages] [--at <el|x,y>] Scroll up/down/left/right by pages (default 1)
  ccu drag <app> <fromX,fromY> <toX,toY>         Drag between window screenshot coordinates
  ccu select <app> <el> <text> [options]         Select text inside an editable element
  ccu action <app> <el> <actionName>             Perform secondary AX action ("Show Menu", "Expand", ...)
  ccu stop [--kill]                              Dismiss HUD banner (--kill stops background daemon)
  ccu allow <bundleId> | deny <bundleId>         Pre-authorize or block an app bundle ID
  ccu approvals                                  List current app approval rules
  ccu skill [install|remove]                     Repair or remove local Agent Skill symlinks
`;

const COMMON_AFTER_OPTIONS = {
  state: { type: "boolean", short: "s", default: false },
  full: { type: "boolean", default: false },
  shot: { type: "boolean", default: false },
  "shot-path": { type: "string" },
  stop: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
};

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

    case "do":
    case "batch":
    case "run": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          full: { type: "boolean", default: false },
          shot: { type: "boolean", default: false },
          "shot-path": { type: "string" },
          "no-state": { type: "boolean", default: false },
          stop: { type: "boolean", default: false },
          stdin: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(
        positionals[0],
        'Usage: ccu do <app> "<step1>" ["<step2>" ...] [--shot [out.png]] [--stop]',
      );
      const rawSteps = positionals.slice(1);
      if (rawSteps.length === 0) {
        throw new Error(
          'At least one step is required. Example: ccu do com.apple.calculator "key cmd+2" "paste 2^10" "key Return" --stop',
        );
      }
      let cachedStdin = null;
      const readStdinOnce = () => {
        if (cachedStdin === null) {
          cachedStdin = fs.readFileSync(0, "utf8");
        }
        return cachedStdin;
      };
      if (values.stdin) readStdinOnce();
      const steps = rawSteps.map((s) => parseBatchStep(s, readStdinOnce));
      const res = await callDaemon("batch", {
        app,
        steps,
        full: values.full,
        shot: values.shot || Boolean(values["shot-path"]),
        shotPath: values["shot-path"] || null,
        includeState: !values["no-state"],
        stop: values.stop,
      });
      outputResult(res, values.json);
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
          stop: { type: "boolean", default: false },
          json: { type: "boolean", default: false },
        },
      });
      const app = requirePositional(
        positionals[0],
        "Usage: ccu state <app> [--full] [--shot [out.png]] [--stop]",
      );
      const res = await callDaemon("getState", {
        app,
        full: values.full,
        shot: values.shot || Boolean(values["shot-path"]),
        shotPath: values["shot-path"] || null,
        stop: values.stop,
      });
      outputResult(res, values.json);
      return;
    }

    case "click": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          right: { type: "boolean", default: false },
          middle: { type: "boolean", default: false },
          double: { type: "boolean", default: false },
          triple: { type: "boolean", default: false },
          count: { type: "string" },
          duration: { type: "string" },
          "hold-key": { type: "string" },
          ...COMMON_AFTER_OPTIONS,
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
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "set": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: { ...COMMON_AFTER_OPTIONS },
      });
      const app = requirePositional(positionals[0], "Usage: ccu set <app> <elementIndex> <value>");
      const elementIndex = parseElementIndex(positionals[1]);
      const value = requirePositional(
        positionals.slice(2).join(" "),
        "Usage: ccu set <app> <elementIndex> <value>",
      );
      const res = await callDaemon("setValue", {
        app,
        elementIndex,
        value,
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "type": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: { ...COMMON_AFTER_OPTIONS },
      });
      const app = requirePositional(positionals[0], "Usage: ccu type <app> <text>");
      const text = requirePositional(
        positionals.slice(1).join(" "),
        "Usage: ccu type <app> <text>",
      );
      const res = await callDaemon("typeText", {
        app,
        text,
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "paste": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          format: { type: "string", default: "text" },
          stdin: { type: "boolean", default: false },
          ...COMMON_AFTER_OPTIONS,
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
      const res = await callDaemon("paste", {
        app,
        text,
        format: values.format,
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "key": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          duration: { type: "string" },
          ...COMMON_AFTER_OPTIONS,
        },
      });
      const app = requirePositional(positionals[0], "Usage: ccu key <app> <chord>");
      const key = requirePositional(positionals[1], "Usage: ccu key <app> <chord>");
      const duration = values.duration !== undefined ? Number(values.duration) : undefined;
      const res = await callDaemon("pressKey", {
        app,
        key,
        duration,
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "scroll": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          at: { type: "string" },
          ...COMMON_AFTER_OPTIONS,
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
      const res = await callDaemon("scroll", {
        app,
        direction,
        pages,
        ...target,
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "drag": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: { ...COMMON_AFTER_OPTIONS },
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
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "select": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: {
          prefix: { type: "string" },
          suffix: { type: "string" },
          mode: { type: "string", default: "text" },
          ...COMMON_AFTER_OPTIONS,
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
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
      return;
    }

    case "action": {
      const { values, positionals } = parseArgs({
        args: flattenShotFlag(rest),
        allowPositionals: true,
        options: { ...COMMON_AFTER_OPTIONS },
      });
      const app = requirePositional(positionals[0], "Usage: ccu action <app> <el> <actionName>");
      const elementIndex = parseElementIndex(positionals[1]);
      const action = requirePositional(
        positionals.slice(2).join(" "),
        "Usage: ccu action <app> <el> <actionName>",
      );
      const res = await callDaemon("secondaryAction", {
        app,
        elementIndex,
        action,
        ...extractAfterFlags(values),
      });
      outputResult(res, values.json);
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

/**
 * Parses a single step string passed to `ccu do <app> "<step>"`.
 */
export function parseBatchStep(rawStep, readStdin = () => "") {
  const stepStr = String(rawStep || "").trim();
  if (!stepStr) {
    throw new Error("Empty step in `ccu do`.");
  }

  const spaceIdx = stepStr.search(/\s/);
  const verb = (spaceIdx === -1 ? stepStr : stepStr.slice(0, spaceIdx)).toLowerCase();
  const body = spaceIdx === -1 ? "" : stepStr.slice(spaceIdx + 1).trim();

  switch (verb) {
    case "open":
    case "state": {
      const full = /(?:^|\s)--full(?:\s|$)/.test(body);
      return { op: "state", full };
    }

    case "click": {
      const { values, positionals } = parseArgs({
        args: splitShellTokens(body),
        allowPositionals: true,
        options: {
          right: { type: "boolean", default: false },
          middle: { type: "boolean", default: false },
          double: { type: "boolean", default: false },
          triple: { type: "boolean", default: false },
          count: { type: "string" },
          duration: { type: "string" },
          "hold-key": { type: "string" },
        },
      });
      const target = parseTarget(
        requirePositional(positionals[0], 'Step usage: "click <el|x,y> [--double] [--right]"'),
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
      return {
        op: "click",
        ...target,
        mouseButton,
        clickCount,
        duration,
        holdKey: values["hold-key"],
      };
    }

    case "set": {
      const m = body.match(/^(\d+)(?:\s+([\s\S]*))?$/);
      if (!m) {
        throw new Error(`Invalid set step "${stepStr}". Expected: "set <elementIndex> <value>"`);
      }
      return {
        op: "setValue",
        elementIndex: Number(m[1]),
        value: stripSimpleOuterQuotes(m[2] ?? ""),
      };
    }

    case "type": {
      if (!body) {
        throw new Error(`Invalid type step "${stepStr}". Expected: "type <text>"`);
      }
      return { op: "typeText", text: stripSimpleOuterQuotes(body) };
    }

    case "paste": {
      let rest = body;
      let format = "text";
      let useStdin = false;

      // Consume leading `--stdin` and `--format <fmt>` / `--format=<fmt>` flags while keeping body verbatim
      let progressed = true;
      while (progressed) {
        progressed = false;
        let m = rest.match(/^--stdin(?:\s+|$)/);
        if (m) {
          useStdin = true;
          rest = rest.slice(m[0].length);
          progressed = true;
          continue;
        }
        m = rest.match(/^--format(?:=|\s+)(text|md|html)(?:\s+|$)/);
        if (m) {
          format = m[1];
          rest = rest.slice(m[0].length);
          progressed = true;
        }
      }

      // Also support trailing `--stdin` / `--format <fmt>` when no inline text precedes them
      if (rest === "--stdin") {
        useStdin = true;
        rest = "";
      }

      const text = useStdin
        ? readStdin()
        : stripSimpleOuterQuotes(
            requirePositional(
              rest,
              'Step usage: "paste [--format text|md|html] [--stdin] <text>"',
            ),
          );
      return { op: "paste", text, format };
    }

    case "key": {
      const { values, positionals } = parseArgs({
        args: splitShellTokens(body),
        allowPositionals: true,
        options: { duration: { type: "string" } },
      });
      const key = requirePositional(positionals[0], 'Step usage: "key <chord>"');
      const duration = values.duration !== undefined ? Number(values.duration) : undefined;
      return { op: "pressKey", key, duration };
    }

    case "scroll": {
      const { values, positionals } = parseArgs({
        args: splitShellTokens(body),
        allowPositionals: true,
        options: { at: { type: "string" } },
      });
      const direction = requirePositional(
        positionals[0],
        'Step usage: "scroll <up|down|left|right> [pages] [--at <el|x,y>]"',
      );
      const pages = positionals[1] !== undefined ? Number(positionals[1]) : 1;
      const target = values.at ? parseTarget(values.at) : {};
      return { op: "scroll", direction, pages, ...target };
    }

    case "drag": {
      const tokens = splitShellTokens(body);
      const from = parseCoordPair(tokens[0], "fromX,fromY");
      const to = parseCoordPair(tokens[1], "toX,toY");
      return {
        op: "drag",
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
      };
    }

    case "select": {
      const { values, positionals } = parseArgs({
        args: splitShellTokens(body),
        allowPositionals: true,
        options: {
          prefix: { type: "string" },
          suffix: { type: "string" },
          mode: { type: "string", default: "text" },
        },
      });
      const elementIndex = parseElementIndex(positionals[0]);
      const text = requirePositional(
        positionals.slice(1).join(" "),
        'Step usage: "select <el> <text>"',
      );
      return {
        op: "selectText",
        elementIndex,
        text,
        prefix: values.prefix,
        suffix: values.suffix,
        mode: values.mode,
      };
    }

    case "action": {
      const m = body.match(/^(\d+)\s+([\s\S]+)$/);
      if (!m) {
        throw new Error(`Invalid action step "${stepStr}". Expected: "action <el> <actionName>"`);
      }
      return {
        op: "secondaryAction",
        elementIndex: Number(m[1]),
        action: stripSimpleOuterQuotes(m[2].trim()),
      };
    }

    case "wait":
    case "sleep": {
      const seconds = Number(body);
      if (!Number.isFinite(seconds) || seconds < 0) {
        throw new Error(`Invalid wait step "${stepStr}". Expected: "wait <seconds>"`);
      }
      return { op: "wait", seconds };
    }

    default:
      throw new Error(
        `Unknown step verb "${verb}" in "${stepStr}". Supported: click, set, paste, type, key, scroll, drag, select, action, state, wait.`,
      );
  }
}

function splitShellTokens(input) {
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(input)) !== null) {
    if (m[1] !== undefined) out.push(m[1].replace(/\\(["\\])/g, "$1"));
    else if (m[2] !== undefined) out.push(m[2]);
    else out.push(m[3]);
  }
  return out;
}

function stripSimpleOuterQuotes(s) {
  if (s.length >= 2) {
    if (s.startsWith('"') && s.endsWith('"') && !s.slice(1, -1).includes('"')) {
      return s.slice(1, -1);
    }
    if (s.startsWith("'") && s.endsWith("'") && !s.slice(1, -1).includes("'")) {
      return s.slice(1, -1);
    }
  }
  return s;
}

function extractAfterFlags(values) {
  const shot = Boolean(values.shot || values["shot-path"]);
  return {
    state: Boolean(values.state || shot),
    full: Boolean(values.full),
    shot,
    shotPath: values["shot-path"] || null,
    stop: Boolean(values.stop),
  };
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
    throw new Error(
      `Invalid element index "${raw}". Pass a non-negative integer or "x,y" coordinates.`,
    );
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

const STEP_VERB_SET = new Set([
  "click",
  "set",
  "type",
  "paste",
  "key",
  "scroll",
  "drag",
  "select",
  "action",
  "state",
  "open",
  "wait",
  "sleep",
]);

export function flattenShotFlag(args) {
  // Supports `ccu state Safari --shot`, `ccu state Safari --shot out.png`, and `ccu do Safari --shot "click 42"`
  const out = [];
  let seenPositional = false;
  for (let i = 0; i < args.length; i++) {
    const cur = args[i];
    if (cur === "--shot") {
      const next = args[i + 1];
      const firstWord = next ? next.trim().split(/\s+/)[0].toLowerCase() : "";
      const looksLikePath =
        Boolean(next) &&
        !next.startsWith("-") &&
        !STEP_VERB_SET.has(firstWord) &&
        (/\.(png|jpe?g|webp)$/i.test(next) ||
          next.includes("/") ||
          (seenPositional && !next.includes(" ")));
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

function outputResult(res, asJson) {
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (res.hasState) {
    console.log(`# App: ${res.app}`);
    if (res.screenshot) {
      const dims =
        res.screenshot.width && res.screenshot.height
          ? ` (${res.screenshot.width}x${res.screenshot.height}px)`
          : "";
      console.log(`# Screenshot: ${res.screenshot.path}${dims}`);
    }
    if (res.text !== null && res.text !== undefined) {
      console.log(res.text);
    }
    return;
  }
  console.log(`✓ ok (${res.app})`);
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
