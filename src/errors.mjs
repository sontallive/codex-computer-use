const SERVER_ERROR_HINTS = new Map([
  [
    -10000,
    {
      name: "senderProcessNotAuthenticated",
      hint: "SkyComputerUseService rejected an unsigned caller. Always invoke via the signed cua_node/bin/node_repl bridge.",
    },
  ],
  [
    -10006,
    {
      name: "appNotAllowed",
      hint: "This app is restricted by safety policy and cannot be controlled via Computer Use.",
    },
  ],
  [
    -10007,
    {
      name: "runningApplicationNotFound",
      hint: "Target application could not be found or launched. Run `ccu apps` and pass an exact bundle ID.",
    },
  ],
  [
    -10008,
    {
      name: "accessibilityError",
      hint: "Accessibility action failed (stale element index or unsupported control). Run `ccu state <app> --full` for fresh indices, or fall back to `--shot` + `x,y` coordinates.",
    },
  ],
  [
    -10009,
    {
      name: "permissionsNotGranted",
      hint: "Grant Accessibility and Screen Recording permissions to 'Codex Computer Use' (or ChatGPT) in macOS System Settings -> Privacy & Security.",
    },
  ],
  [
    -10010,
    {
      name: "invalidApp",
      hint: "Unrecognized app identifier. Run `ccu apps` to find the exact bundle ID (e.g. com.apple.Safari).",
    },
  ],
  [
    -10012,
    {
      name: "userStoppedSession",
      hint: "The user pressed Esc to stop Computer Use. Do NOT retry automatically; ask the user before continuing.",
    },
  ],
  [
    -10013,
    {
      name: "incompatibleClientVersion",
      hint: "Version mismatch between ChatGPT.app and ~/.codex/computer-use. Open ChatGPT.app to let Computer Use update, or set CCU_SKY_APP_PATH to the bundled app.",
    },
  ],
  [
    -10014,
    {
      name: "permissionsPending",
      hint: "A macOS permission prompt is waiting on screen for the user to approve.",
    },
  ],
  [
    -10015,
    {
      name: "blockedURL",
      hint: "The target URL is blocked by safety policy.",
    },
  ],
  [
    -10016,
    {
      name: "userIntervened",
      hint: "The user manually moved the mouse or typed during automation. Pause and confirm before continuing.",
    },
  ],
  [
    -10018,
    {
      name: "ambiguousApp",
      hint: "Multiple apps match that display name. Run `ccu apps` and pass the exact bundle ID.",
    },
  ],
  [
    -10020,
    {
      name: "screenLocked",
      hint: "macOS screen is currently locked. Unlock the Mac before running Computer Use.",
    },
  ],
]);

export function formatSkyError(rawError) {
  const text = typeof rawError === "string" ? rawError : rawError?.message || String(rawError);
  const codeMatch = text.match(/(-100\d{2})/);
  if (codeMatch) {
    const code = Number(codeMatch[1]);
    const info = SERVER_ERROR_HINTS.get(code);
    if (info) {
      return `[${info.name} ${code}] ${text}\nHint: ${info.hint}`;
    }
  }
  if (text.includes("not approved to use")) {
    return `${text}\nHint: This app is blocked by Computer Use policy (e.g. protected credential manager or \`ccu deny\` rule). Run \`ccu allow <bundleId>\` only if you intend to unlock it.`;
  }
  return text;
}

export class SandboxRestrictionError extends Error {
  constructor(detail = "") {
    const suffix = detail ? ` (${detail})` : "";
    super(
      `Sandbox restriction blocked macOS Computer Use IPC${suffix}.\n` +
        `Hint: Re-run \`ccu\` outside the command sandbox (e.g. \`BypassSandbox: true\` in Antigravity/agy, \`dangerouslyDisableSandbox: true\` in Claude Code, or escalated permissions in Codex).`,
    );
    this.name = "SandboxRestrictionError";
    this.code = "CCU_SANDBOX_RESTRICTED";
  }
}

export function isRecoverableBridgeStartupError(err) {
  const msg = typeof err === "string" ? err : err?.message || String(err);
  return (
    msg.includes("Sky Computer Use service startup request failed") ||
    msg.includes("Sky Computer Use native pipe startup failed") ||
    msg.includes("Sky Computer Use native pipe is closed") ||
    msg.includes("node_repl process exited unexpectedly") ||
    msg.includes("Daemon connection closed before replying")
  );
}
