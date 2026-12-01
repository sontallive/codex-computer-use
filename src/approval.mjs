import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_DENY_BUNDLES = new Set([
  "com.apple.keychainaccess",
  "com.apple.Passwords",
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.bitwarden.desktop",
]);

export class ApprovalManager {
  constructor(approvalsPath, options = {}) {
    this.approvalsPath = approvalsPath;
    this.sessionAllowed = new Set();
    this.autoApprove = options.autoApprove ?? process.env.CCU_AUTO_APPROVE === "1";
    this.promptFn = options.promptFn || promptMacOSAlert;
  }

  loadPersistent() {
    try {
      if (!fs.existsSync(this.approvalsPath)) {
        return { allow: {}, deny: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(this.approvalsPath, "utf8"));
      return {
        allow: parsed?.allow && typeof parsed.allow === "object" ? parsed.allow : {},
        deny: parsed?.deny && typeof parsed.deny === "object" ? parsed.deny : {},
      };
    } catch {
      return { allow: {}, deny: {} };
    }
  }

  savePersistent(data) {
    const dir = path.dirname(this.approvalsPath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.approvalsPath, JSON.stringify(data, null, 2) + "\n", {
      mode: 0o600,
    });
  }

  setRule(bundleId, decision) {
    const id = bundleId.trim();
    if (!id) throw new Error("Bundle ID is required.");
    const data = this.loadPersistent();
    if (decision === "allow") {
      data.allow[id] = { updatedAt: new Date().toISOString() };
      delete data.deny[id];
      this.sessionAllowed.add(id);
    } else if (decision === "deny") {
      data.deny[id] = { updatedAt: new Date().toISOString() };
      delete data.allow[id];
      this.sessionAllowed.delete(id);
    } else if (decision === "reset") {
      delete data.allow[id];
      delete data.deny[id];
      this.sessionAllowed.delete(id);
    } else {
      throw new Error(`Unknown decision: ${decision}`);
    }
    this.savePersistent(data);
    return data;
  }

  listRules() {
    const persistent = this.loadPersistent();
    return {
      allow: Object.keys(persistent.allow),
      deny: Object.keys(persistent.deny),
      defaultProtected: [...DEFAULT_DENY_BUNDLES].filter((id) => !persistent.allow[id]),
      sessionAllowed: [...this.sessionAllowed],
    };
  }

  /**
   * Handles an MCP `elicitation/create` request emitted by `node_repl` (`computer-use-policy.js`).
   */
  async handleElicitation(params = {}) {
    const meta = params._meta || params.meta || {};
    const bundleId =
      meta?.tool_params?.app ||
      extractQuotedApp(params.message) ||
      "unknown";
    const displayName =
      meta?.tool_params_display?.find((d) => d.name === "app")?.value ||
      extractQuotedApp(params.message) ||
      bundleId;
    const allowPersistent =
      Array.isArray(meta?.persist) ? meta.persist.includes("always") : true;

    const persistent = this.loadPersistent();

    if (persistent.deny[bundleId]) {
      return { action: "decline" };
    }
    if (DEFAULT_DENY_BUNDLES.has(bundleId) && !persistent.allow[bundleId]) {
      return { action: "decline" };
    }
    if (persistent.allow[bundleId] || this.sessionAllowed.has(bundleId) || this.autoApprove) {
      return {
        action: "accept",
        content: { source: "computer-use-persisted-state" },
      };
    }

    const choice = await this.promptFn({
      bundleId,
      displayName,
      subtitle: meta?.subtitle || null,
      riskLevel: meta?.riskLevel || "low",
      allowPersistent,
    });

    if (choice === "always") {
      this.setRule(bundleId, "allow");
      return { action: "accept", content: {}, _meta: { persist: "always" } };
    }
    if (choice === "session") {
      this.sessionAllowed.add(bundleId);
      return { action: "accept", content: {}, _meta: { persist: "session" } };
    }
    return { action: "decline" };
  }
}

function extractQuotedApp(message) {
  if (typeof message !== "string") return null;
  const match = message.match(/"([^"]+)"/);
  return match ? match[1] : null;
}

async function promptMacOSAlert({ bundleId, displayName, subtitle, allowPersistent }) {
  const defaultBtn = allowPersistent ? "始终允许" : "本次允许";

  const detailLines = [
    `AI Agent 请求通过 Codex Computer Use 操控应用「${displayName}」(${bundleId})。`,
  ];
  if (subtitle) detailLines.push(subtitle);

  const script = `
on run argv
  set alertTitle to item 1 of argv
  set alertMsg to item 2 of argv
  set allowAlways to (item 3 of argv) is "1"
  set defBtn to item 4 of argv
  if allowAlways then
    set btnList to {"拒绝", "本次允许", "始终允许"}
  else
    set btnList to {"拒绝", "本次允许"}
  end if
  tell application "System Events"
    activate
    set res to display dialog alertMsg with title alertTitle buttons btnList default button defBtn cancel button "拒绝" with icon caution giving up after 60
  end tell
  if gave up of res then
    return "deny"
  end if
  set clicked to button returned of res
  if clicked is "始终允许" then return "always"
  if clicked is "本次允许" then return "session"
  return "deny"
end run
`;

  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/osascript",
      [
        "-e",
        script,
        "Computer Use 应用访问确认",
        detailLines.join("\n\n"),
        allowPersistent ? "1" : "0",
        defaultBtn,
      ],
      { timeout: 65000 },
    );
    return stdout.trim();
  } catch {
    return "deny";
  }
}
