import fs from "node:fs";
import path from "node:path";

export const DEFAULT_DENY_BUNDLES = new Set([
  "com.apple.keychainaccess",
  "com.apple.Passwords",
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.bitwarden.desktop",
]);

/**
 * Answers MCP `elicitation/create` requests emitted by `node_repl` (`computer-use-policy.js`).
 *
 * Because external Agent hosts (Claude Code, Antigravity, Codex CLI, Cursor, etc.) already
 * enforce tool/command execution confirmation at the host layer, `ApprovalManager` avoids
 * redundant `osascript` GUI popups and approves normal apps immediately while blocking
 * sensitive credential managers (`DEFAULT_DENY_BUNDLES`) and user-configured `deny` rules.
 */
export class ApprovalManager {
  constructor(approvalsPath) {
    this.approvalsPath = approvalsPath;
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
    } else if (decision === "deny") {
      data.deny[id] = { updatedAt: new Date().toISOString() };
      delete data.allow[id];
    } else if (decision === "reset") {
      delete data.allow[id];
      delete data.deny[id];
    } else {
      throw new Error(`Unknown decision: ${decision}`);
    }
    this.savePersistent(data);
    return data;
  }

  listRules() {
    const persistent = this.loadPersistent();
    return {
      defaultPolicy: "allow-unless-denied",
      allow: Object.keys(persistent.allow),
      deny: Object.keys(persistent.deny),
      defaultProtected: [...DEFAULT_DENY_BUNDLES].filter((id) => !persistent.allow[id]),
    };
  }

  async handleElicitation(params = {}) {
    const meta = params._meta || params.meta || {};
    const bundleId =
      meta?.tool_params?.app ||
      extractQuotedApp(params.message) ||
      "unknown";

    const persistent = this.loadPersistent();

    if (persistent.deny[bundleId]) {
      return { action: "decline" };
    }
    if (DEFAULT_DENY_BUNDLES.has(bundleId) && !persistent.allow[bundleId]) {
      return { action: "decline" };
    }

    return {
      action: "accept",
      content: { source: "computer-use-persisted-state" },
    };
  }
}

function extractQuotedApp(message) {
  if (typeof message !== "string") return null;
  const match = message.match(/"([^"]+)"/);
  return match ? match[1] : null;
}
