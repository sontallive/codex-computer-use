import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ApprovalManager } from "../src/approval.mjs";
import {
  flattenShotFlag,
  installSkillSymlinks,
  parseBatchStep,
  parseTarget,
  removeSkillSymlinks,
  shouldRunPostinstall,
} from "../src/cli.mjs";
import {
  SandboxRestrictionError,
  formatSkyError,
  isRecoverableBridgeStartupError,
} from "../src/errors.mjs";
import { normalizeKeyChord } from "../src/keymap.mjs";
import { parseImageDimensions, prepareBatchStep } from "../src/sky-bridge.mjs";

test("normalizeKeyChord maps macOS aliases and special keys cleanly", () => {
  assert.equal(normalizeKeyChord("cmd+c"), "super+c");
  assert.equal(normalizeKeyChord("Command+Shift+P"), "super+Shift+p");
  assert.equal(normalizeKeyChord("opt+left"), "alt+Left");
  assert.equal(normalizeKeyChord("ctrl+enter"), "ctrl+Return");
  assert.equal(normalizeKeyChord("esc"), "Escape");
  assert.equal(normalizeKeyChord("backspace"), "BackSpace");
  assert.equal(normalizeKeyChord("f5"), "F5");
  assert.equal(normalizeKeyChord("Return"), "Return");
  assert.equal(normalizeKeyChord("Super_L+d"), "Super_L+d");
});

test("parseTarget distinguishes element indices from x,y coordinates", () => {
  assert.deepEqual(parseTarget("0"), { elementIndex: 0 });
  assert.deepEqual(parseTarget("42"), { elementIndex: 42 });
  assert.deepEqual(parseTarget("320,240"), { x: 320, y: 240 });
  assert.deepEqual(parseTarget("12.5, 88.5"), { x: 12.5, y: 88.5 });
  assert.throws(() => parseTarget("-1"), /Invalid element index/);
  assert.throws(() => parseTarget("abc"), /Invalid element index/);
});

test("flattenShotFlag handles flag order safely including ccu do steps", () => {
  assert.deepEqual(flattenShotFlag(["Safari", "--shot"]), ["Safari", "--shot"]);
  assert.deepEqual(flattenShotFlag(["Safari", "--shot", "out.png"]), [
    "Safari",
    "--shot-path",
    "out.png",
  ]);
  assert.deepEqual(flattenShotFlag(["--shot", "Safari"]), ["--shot", "Safari"]);
  assert.deepEqual(flattenShotFlag(["--shot", "out.png", "Safari"]), [
    "--shot-path",
    "out.png",
    "Safari",
  ]);
  assert.deepEqual(flattenShotFlag(["Safari", "--shot", "click 42"]), [
    "Safari",
    "--shot",
    "click 42",
  ]);
});

test("ApprovalManager enforces default protected apps, session rules, and persistent rules", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ccu-test-"));
  const approvalsPath = path.join(tmpDir, "approvals.json");

  let promptCount = 0;
  const mgr = new ApprovalManager(approvalsPath, {
    autoApprove: false,
    promptFn: async () => {
      promptCount++;
      return "session";
    },
  });

  // Protected credential manager denied without prompting
  const keychainRes = await mgr.handleElicitation({
    _meta: { tool_params: { app: "com.apple.keychainaccess" } },
  });
  assert.equal(keychainRes.action, "decline");
  assert.equal(promptCount, 0);

  // First access to Safari prompts once, second access uses session cache
  const safari1 = await mgr.handleElicitation({
    _meta: { tool_params: { app: "com.apple.Safari" } },
  });
  assert.equal(safari1.action, "accept");
  assert.equal(promptCount, 1);

  const safari2 = await mgr.handleElicitation({
    _meta: { tool_params: { app: "com.apple.Safari" } },
  });
  assert.equal(safari2.action, "accept");
  assert.equal(safari2.content?.source, "computer-use-persisted-state");
  assert.equal(promptCount, 1);

  // Explicit persistent allow works across new manager instances
  mgr.setRule("com.apple.Notes", "allow");
  const mgr2 = new ApprovalManager(approvalsPath, {
    autoApprove: false,
    promptFn: async () => "deny",
  });
  const notesRes = await mgr2.handleElicitation({
    _meta: { tool_params: { app: "com.apple.Notes" } },
  });
  assert.equal(notesRes.action, "accept");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("parseImageDimensions extracts PNG IHDR width and height", () => {
  const png = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
  png.writeUInt32BE(1440, 16);
  png.writeUInt32BE(900, 20);
  assert.deepEqual(parseImageDimensions(png), {
    format: "png",
    width: 1440,
    height: 900,
  });
});

test("formatSkyError adds actionable hints for known error codes", () => {
  const msg = formatSkyError("Request failed with code -10012");
  assert.match(msg, /userStoppedSession -10012/);
  assert.match(msg, /pressed Esc/);
});

test("shouldRunPostinstall only triggers on global installs unless forced", () => {
  assert.equal(shouldRunPostinstall({ npm_config_global: "true" }, "/pkg/src/cli.mjs"), true);
  assert.equal(shouldRunPostinstall({}, "/pkg/src/cli.mjs"), false);
  assert.equal(
    shouldRunPostinstall({ npm_config_global: "true", CI: "true" }, "/pkg/src/cli.mjs"),
    false,
  );
  assert.equal(
    shouldRunPostinstall(
      { npm_config_global: "true", CCU_SKIP_SKILL_INSTALL: "1" },
      "/pkg/src/cli.mjs",
    ),
    false,
  );
  assert.equal(
    shouldRunPostinstall({}, "/Users/test/.bun/install/global/node_modules/ccu/src/cli.mjs"),
    true,
  );
});

test("installSkillSymlinks and removeSkillSymlinks manage agent skill symlinks cleanly", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ccu-home-"));
  fs.mkdirSync(path.join(tmpHome, ".claude"), { recursive: true });
  fs.mkdirSync(path.join(tmpHome, ".codex"), { recursive: true });

  const linked = installSkillSymlinks({ home: tmpHome, quiet: true });
  assert.equal(linked.length, 3);

  for (const dest of linked) {
    assert.equal(fs.existsSync(path.join(dest, "SKILL.md")), true);
  }
  assert.equal(
    fs.readlinkSync(path.join(tmpHome, ".claude", "skills", "computer-use")),
    "../../.agents/skills/computer-use",
  );

  const removed = removeSkillSymlinks({ home: tmpHome, quiet: true });
  assert.equal(removed.length, 3);
  for (const dest of linked) {
    assert.equal(fs.existsSync(dest), false);
  }

  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test("parseBatchStep and prepareBatchStep support multi-step ccu do expressions cleanly", () => {
  const s1 = prepareBatchStep(parseBatchStep("key cmd+2"));
  assert.deepEqual(s1, { op: "pressKey", payload: { key: "super+2" } });

  const formula = "(sin(30)^2 + cos(30)^2) * (10! / 7!) + sqrt(625) * 2^8";
  const s2 = prepareBatchStep(parseBatchStep(`paste ${formula}`));
  assert.deepEqual(s2, {
    op: "paste",
    payload: { text: formula, format: "text" },
  });

  const s3 = prepareBatchStep(
    parseBatchStep("paste --stdin --format html", () => "<b>Rich</b>"),
  );
  assert.deepEqual(s3, {
    op: "paste",
    payload: { text: "<b>Rich</b>", format: "html" },
  });

  const s4 = prepareBatchStep(parseBatchStep("click 320,240 --double --right --hold-key opt"));
  assert.deepEqual(s4, {
    op: "click",
    payload: { x: 320, y: 240, click_count: 2, mouse_button: "right", key: "Alt_L" },
  });

  const s5 = prepareBatchStep(parseBatchStep("set 42 https://openai.com/docs?q=1"));
  assert.deepEqual(s5, {
    op: "setValue",
    payload: { element_index: 42, value: "https://openai.com/docs?q=1" },
  });

  const s6 = prepareBatchStep(parseBatchStep("action 18 Show Menu"));
  assert.deepEqual(s6, {
    op: "secondaryAction",
    payload: { element_index: 18, action: "Show Menu" },
  });
});

test("SandboxRestrictionError and startup self-heal detection provide clear guidance", () => {
  const err = new SandboxRestrictionError("EPERM");
  assert.match(err.message, /BypassSandbox: true/);
  assert.equal(isRecoverableBridgeStartupError("Sky Computer Use service startup request failed"), true);
  assert.equal(isRecoverableBridgeStartupError("Unknown command"), false);
});
