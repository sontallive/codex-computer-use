# codex-computer-use (`ccu`)

**Native macOS Computer Use CLI & Agent Skill for Codex CLI, Claude Code, Cursor, and AI Coding Agents**

![Platform](https://img.shields.io/badge/platform-macOS%2014.4%2B-000000?logo=apple&logoColor=white)
![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/dependencies-0-blue)
![License](https://img.shields.io/badge/license-MIT-green)

English | [简体中文](./README.zh-CN.md)

`codex-computer-use` (`ccu`) exposes the native **macOS Computer Use** engine bundled in **OpenAI ChatGPT Desktop / Codex Desktop** (`SkyComputerUseService` + `@oai/sky` + signed `node_repl`) as a **zero-dependency npm CLI and standard Agent Skill**. It brings fast (`~145ms`), app-scoped macOS GUI automation, Accessibility (AX) tree diffs, and isolated window screenshots to **Codex CLI**, **Claude Code**, **Cursor**, **Antigravity**, **Gemini CLI**, **OpenCode**, and any shell-capable AI agent.

## Key Highlights

- **One-Command Install (`CLI + Agent Skill`)**: Zero third-party npm dependencies (`dependencies: {}`). Global install sets up the `ccu` binary and automatically symlinks `skills/computer-use/SKILL.md` into `~/.agents/skills`, `~/.claude/skills`, and `~/.codex/skills` (~50 idle tokens instead of thousands of always-on MCP schema tokens).
- **App-Scoped AX Tree Diffs & Independent Window Screenshots**: Powered by `SkyComputerUseService` (`Appshot` + Accessibility engine)—launches background apps on demand, returns incremental AX tree diffs (`~` changed, `+` added) to cut token usage, captures isolated target-window PNGs without multi-monitor coordinate drift, and supports `text`/`md`/`html` rich paste with automatic clipboard restoration.
- **~145ms Transparent Warm Session**: The first `ccu` command spawns an on-demand local Unix socket daemon (`~/.codex-computer-use/daemon.sock`) that preserves cross-command AX diff state, auto-dismisses the macOS top HUD banner after 3s idle (or immediately with `--stop`), and auto-exits after 5 minutes idle with no zombie processes.
- **Zero Redundant Popups + Built-in Credential Guardrails**: Relies on the host agent's native tool confirmation (eliminating double `osascript` approval popups), blocks Keychain Access, Apple Passwords, 1Password, and Bitwarden by default, supports custom `ccu allow` / `ccu deny` rules, and honors instant `Esc` hardware takeover (`userStoppedSession -10012`).

## Why `codex-computer-use`?

| Capability | `codex-computer-use` (`ccu`) | Full-Screen Vision / `CGEvent` Clickers | Raw AppleScript / `osascript` | Heavyweight Computer-Use MCP Servers |
| :--- | :--- | :--- | :--- | :--- |
| **Window Targeting & Multi-Monitor Safety** | App-scoped (`Appshot` + AX) per window; zero coordinate drift across displays | Full-screen coordinates; fragile with overlapping windows or Retina scaling | App scripting varies widely; brittle UI scripting across Electron/Web apps | Often couples proprietary turn metadata or full-screen capture |
| **Idle Context Overhead** | **~50 tokens** (Agent Skill progressive disclosure) | Low if CLI, high if tool schema attached | Low, but requires trial-and-error scripting | **2,000–5,500+ tokens** of always-loaded schemas & instructions |
| **Per-Step Token Cost** | Incremental AX tree diffs first; `--shot` only when needed | Sends large screenshots on every step | Text-only but high retry cost on dynamic UIs | Often mixes raw JS eval or full trees every turn |
| **Action Latency & Batching** | **~145ms** warm IPC + single-turn `ccu do` multi-step batching | High screenshot + VLM round-trip per click | Subprocess startup per script | Extra MCP framing + `elicitation/create` compatibility issues |
| **Rich Input & Clipboard Preservation** | `text` / `md` / `html` paste with auto clipboard restore + direct AX `set` | Usually keystrokes only; IME issues with CJK | Overwrites user clipboard unless manually saved | Varies; often lacks rich HTML/Markdown paste |
| **Credential & Takeover Safety** | Blocks password managers by default + `ccu deny` + `Esc` instant abort | Often unrestricted global input | Prompting gaps or `osascript` popup fatigue | `elicitation/create` unsupported by many non-Codex hosts |

## Compatible AI Agents

Because `ccu` ships as both a standalone CLI and a standard `SKILL.md` (`Agent Skills` specification), it works out of the box across:

- **OpenAI Codex CLI** (`~/.codex/skills/computer-use`)
- **Claude Code** (`~/.claude/skills/computer-use`)
- **`~/.agents/skills`-compatible agents & `npx skills` ecosystem**: **Cursor**, **Antigravity (`agy`)**, **Windsurf**, **Gemini CLI**, **OpenCode**, **Cline**, **Roo Code**, and custom shell-capable agents.

## Prerequisites

- **macOS 14.4+** (Apple Silicon or Intel)
- **ChatGPT Desktop** (`/Applications/ChatGPT.app`) or **Codex Desktop** (`/Applications/Codex.app`), with **Codex Computer Use** granted **Accessibility** and **Screen Recording** permissions in *System Settings → Privacy & Security*
- **Node.js >= 20**

## Quick Installation

Install globally in one command (`postinstall` automatically symlinks the bundled `computer-use` Skill into `~/.agents/skills`, `~/.claude/skills`, and `~/.codex/skills`):

```bash
# Install globally directly from GitHub
npm install -g github:sontallive/codex-computer-use

# (Once published to npmjs.org, you can also run: npm install -g codex-computer-use)

# Verify runtime discovery, TCC permissions, and Sky IPC connectivity
ccu doctor
```

Alternative install & Skill management options:

```bash
# Install only the Agent Skill via the skills CLI
npx skills add sontallive/codex-computer-use

# Or install globally from a local git clone
npm install -g .

# Repair or remove local Agent Skill symlinks manually (e.g., if --ignore-scripts was used)
ccu skill install
ccu skill remove
```

## Quick Usage & CLI Reference

### Single-Turn Multi-Step Batching (`ccu do` — Recommended)

`ccu do` runs multiple GUI actions in a single IPC round-trip, waits briefly for UI transitions, returns the resulting AX tree diff, and dismisses the HUD when `--stop` is passed:

```bash
# Launch Calculator, switch to Scientific mode, paste an expression, evaluate, and dismiss HUD
ccu do com.apple.calculator \
  "key cmd+2" \
  "paste (sin(30)^2 + cos(30)^2) * (10! / 7!) + sqrt(625) * 2^8" \
  "key Return" \
  --stop

# Inspect Safari AX indices, then batch-click, fill URL, and navigate in one command
ccu state com.apple.Safari
ccu do com.apple.Safari "click 42" "set 42 https://openai.com" "key Return" --stop
```

### Common Subcommands

All single-action commands also accept `-s`/`--state`, `--shot` (capture app window PNG), and `--stop` (dismiss HUD immediately):

```bash
ccu doctor                                             # Check runtime, permissions, and Sky service health
ccu apps --running                                     # List running controllable macOS apps & bundle IDs
ccu state com.apple.Notes                              # Observe AX tree (full on 1st call, incremental diff after)
ccu state com.apple.Safari --shot                      # Capture isolated app-window PNG (outputs path + pixel size)
ccu paste com.apple.Notes "Summary" --format md -s --stop # Paste text/md/html and auto-restore clipboard
ccu scroll com.apple.Safari down 2 -s                  # Scroll down 2 pages and return updated AX diff
ccu drag com.apple.Safari 100,200 400,200 -s           # Drag between window-relative coordinates
ccu action com.apple.Safari 42 "Show Menu" -s          # Invoke secondary AX action on element 42
ccu stop                                               # Dismiss top HUD banner (--kill exits background daemon)
ccu allow com.apple.Safari                             # Pre-authorize an app bundle ID
ccu deny com.apple.Passwords                           # Explicitly block an app bundle ID
```

For multiline, CJK, or rich HTML/Markdown content, pipe via `stdin`:

```bash
cat <<'EOF' | ccu do com.apple.Notes "key cmd+n" "paste --stdin --format html" --stop
<h2>Summary</h2><ul><li>Item 1</li><li>Item 2</li></ul>
EOF
```

## How It Works

```text
AI Agent (Codex CLI / Claude Code / Cursor / Antigravity / Gemini CLI)
  │  reads skills/computer-use/SKILL.md (~50 idle tokens)
  ▼
ccu CLI (bin/ccu.mjs — zero-dependency Node.js >= 20)
  │  Unix socket IPC (~145ms warm latency, preserves AX diffs)
  ▼
Warm Daemon (src/daemon.mjs — launched on OpenAI-signed cua_node/bin/node)
  │  loads @oai/sky directly (avoids @oai/cua's ~21KB prompt injection)
  ▼
Signed node_repl (TeamID: 2DC432GLL2, NODE_REPL_LAZY_TRUSTED_WORKER=0)
  │  App Group Unix Socket (CodexComputerUseIPC-5)
  ▼
Codex Computer Use.app / SkyComputerUseService
  └─ Window-scoped Appshot PNGs + AX Tree Diff + Input Injection + HUD
```

- [Architecture Research & Reverse-Engineering Report](./docs/research/01-codex-computer-use-architecture.md)
- [ADR-0001: Zero-Dependency npm CLI + Standard Agent Skill Architecture](./docs/adr/0001-npm-cli-and-skill-architecture.md)
- [Agent Skill Definition (`skills/computer-use/SKILL.md`)](./skills/computer-use/SKILL.md)

## FAQ

### Does this require an OpenAI API key or consume API credits?
No. All GUI observation and actions execute **100% locally** through the `Codex Computer Use.app` (`SkyComputerUseService`) runtime bundled with **ChatGPT Desktop** or **Codex Desktop** on your Mac.

### Why build a CLI + Agent Skill instead of an MCP Server?
MCP servers keep large tool schemas in context on every turn, and most non-Codex MCP hosts do not implement MCP `elicitation/create` (which `@oai/sky` emits per app). Wrapping `node_repl` + `@oai/sky` in a thin CLI + `SKILL.md` keeps idle context to ~50 tokens, avoids `@oai/cua`'s ~5,500-token model-specific prompt injection, works uniformly across every shell-capable AI agent, and writes window screenshots directly to PNG files for native multimodal readers.

### Does ChatGPT Desktop or Codex Desktop need to stay open in the foreground?
No. As long as the app is installed and **Codex Computer Use** has Accessibility and Screen Recording permissions, the signed `node_repl` bridge wakes `Codex Computer Use.app` in the background on demand—even when the ChatGPT or Codex window is closed.

### How are password managers and sensitive apps protected?
`ApprovalManager` blocks `com.apple.keychainaccess`, `com.apple.Passwords`, `com.1password.1password`, `com.agilebits.onepassword7`, and `com.bitwarden.desktop` by default. You can add or override rules anytime with `ccu deny <bundleId>` / `ccu allow <bundleId>`, and pressing `Esc` immediately aborts the active session (`-10012`).

## License

[MIT](./LICENSE)
