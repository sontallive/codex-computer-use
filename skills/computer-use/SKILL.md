---
name: computer-use
description: Control native macOS desktop applications and browsers through Codex Computer Use (`ccu`). Use when a task requires reading or operating macOS GUI apps—inspecting Accessibility (AX) trees, taking app-window screenshots, clicking controls, setting field values, pasting rich text/Markdown/HTML, scrolling, dragging, or pressing shortcuts. Prefer purpose-built APIs or CLIs when available.
---

# macOS Computer Use (`ccu`)

Operate local macOS apps through `ccu` (powered by ChatGPT / Codex Desktop's native Sky Accessibility & Appshot engine). Targets individual app windows without multi-monitor coordinate drift and preserves AX tree diffs across calls.

## Critical Execution Rules

1. **Always bypass the command sandbox on the VERY FIRST call**: `ccu` communicates with macOS `SkyComputerUseService` over host Unix sockets outside workspace sandboxes. Always pass `BypassSandbox: true` (Antigravity / `agy`), `dangerouslyDisableSandbox: true` (Claude Code), or escalated permissions on **every** `ccu` command—never run a sandboxed attempt first.
2. **Use maximum synchronous wait time** (e.g. `WaitMsBeforeAsync: 10000`, never tiny 1–3s timeouts): Sky automatically waits ~1–5s after actions for UI loading indicators to settle.
3. **Minimize shell turns with `ccu do`**: Every extra command adds an LLM turn and user approval prompt. Batch all deterministic actions into **one** `ccu do <app> ...` call, and pass `--stop` on the final GUI call to dismiss the HUD banner in the same command.
4. **Never use `osascript` / AppleScript / JXA / CGEvent** unless the user explicitly asks for them.

## Core Workflows (1–2 Commands Total)

### Fast Path (1 Command) — Shortcut / Paste Driven Apps
`ccu do` auto-launches closed apps, runs all steps in one Sky turn, prints the resulting AX state/diff automatically, and `--stop` cleans up the HUD:

```bash
# Example: Calculate complex expression in Calculator (Basic -> Scientific -> Paste -> Evaluate -> Stop HUD)
ccu do com.apple.calculator \
  "key cmd+2" \
  "paste (sin(30)^2 + cos(30)^2) * (10! / 7!) + sqrt(625) * 2^8" \
  "key Return" \
  --stop
```

### Standard Path (2 Commands) — Inspect AX Indices Then Batch Act

```bash
# 1. Inspect AX tree (auto-launches app; first call is ALREADY full — omit --full!)
ccu state com.apple.Safari

# 2. Batch click/set/key + auto-return updated AX diff + dismiss HUD in ONE call
ccu do com.apple.Safari \
  "click 42" \
  "set 42 https://example.com" \
  "key Return" \
  --stop
```

- **Do NOT pass `--full` routinely**: First observation of an app is automatically full, and default incremental diffs (`~` changed, `+` added) already capture mode switches and updates in far fewer tokens. Pass `--full` only if element indices become desynchronized.
- **Stop as soon as the result is visible**: Once the AX output shows the expected value or target state, reply immediately—do not run redundant verification or standalone `ccu stop` calls.

### Visual Context & Coordinate Fallback (`--shot`)

Use `--shot` only when AX elements are incomplete (canvases, unlabelled icons) or visual verification is required:

```bash
ccu state com.apple.Safari --shot
# Prints: # Screenshot: /var/folders/.../screenshots/...png (1280x800px)
```

View the `.png` path with your file/image reader, then act using window-screenshot `x,y` coordinates:

```bash
ccu do com.apple.Safari "click 640,320" --stop
```

## App Targeting (Skip `ccu apps`!)

- **Pass the app's name or bundle ID directly** (e.g. `ccu state "Clash Verge"`, `ccu state com.apple.Safari`). `ccu` automatically resolves display names (case-insensitive) to exact bundle IDs—do **not** waste an extra turn running `ccu apps` first unless resolution reports no match or ambiguity.
- Common bundle IDs: Calculator `com.apple.calculator` | Notes `com.apple.Notes` | Reminders `com.apple.reminders` | Safari `com.apple.Safari` | Chrome `com.google.Chrome` | Finder `com.apple.finder` | Mail `com.apple.mail` | Calendar `com.apple.iCal` | Preview `com.apple.Preview` | TextEdit `com.apple.TextEdit` | System Settings `com.apple.systempreferences`.
- **AX-first (omit `--shot` initially)**: Even Electron/Tauri/WebView apps expose full AX trees on macOS. Run `ccu state <app>` without `--shot` first; add `--shot` only if controls are missing from the AX tree.

## Command & `ccu do` Step Reference

| Command / `ccu do` Step | Purpose |
| --- | --- |
| `ccu state <app> [--full] [--shot [out.png]] [--stop]` | Observe AX tree (diff after 1st call) & optional screenshot |
| `ccu do <app> "<step1>" ["<step2>" ...] [--shot] [--full] [--stop]` | **Preferred**: run multiple steps in one IPC call + return final AX state |
| Step `"click <el\|x,y> [--right\|--middle] [--double] [--hold-key <k>] [--duration <s>]"` | Click AX element index (`42`) or window coords (`320,240`) |
| Step `"set <el> <value>"` | Directly set value of an editable AX control (fast, IME-safe) |
| Step `"paste [--stdin] [--format text\|md\|html] <text>"` | Paste text/Markdown/HTML and **auto-restore user's clipboard** |
| Step `"type <text>"` | Type characters into current focus |
| Step `"key <chord> [--duration <s>]"` | Press key/shortcut (`Return`, `Escape`, `Tab`, `cmd+c`, `cmd+shift+p`, `opt+left`) |
| Step `"scroll <up\|down\|left\|right> [pages] [--at <el\|x,y>]"` | Scroll window or specific element/coordinate by pages |
| Step `"drag <fromX,fromY> <toX,toY>"` | Drag between two window-screenshot coordinates |
| Step `"select <el> <text> [--prefix <s>] [--suffix <s>] [--mode text\|before\|after]"` | Select substring or position cursor inside an editable element |
| Step `"action <el> <actionName>"` | Invoke exposed secondary AX action (`Show Menu`, `Expand`, `Raise`, etc.) |
| `ccu apps [--running]` / `ccu doctor` / `ccu stop` | List apps / check runtime & permissions / manually dismiss HUD |

For multiline, CJK, or rich HTML/Markdown content, pipe via stdin into `ccu do`:

```bash
cat <<'EOF' | ccu do com.apple.Notes "key cmd+n" "paste --stdin --format html" --stop
<h2>Summary</h2><ul><li>Item 1</li><li>Item 2</li></ul>
EOF
```

## Safety & User Takeover

- **Confirm high-impact actions**: Ask the user before deleting data, sending external messages/emails/forms, executing financial transactions, or changing OS security settings.
- **Respect user takeover**: On `userStoppedSession (-10012)` (`Esc` pressed) or `userIntervened (-10016)`, stop immediately and ask the user before taking further GUI actions.
