---
name: computer-use
description: Control native macOS desktop applications and browsers through Codex Computer Use (`ccu`). Use when a task requires reading or operating macOS GUI apps—inspecting Accessibility (AX) trees, taking app-window screenshots, clicking controls, setting field values, pasting rich text/Markdown/HTML, scrolling, dragging, or pressing shortcuts. Prefer purpose-built APIs or CLIs when available.
---

# macOS Computer Use (`ccu`)

Operate local macOS apps through `ccu` (powered by ChatGPT / Codex Desktop's native Sky Accessibility & Appshot engine). Each app is targeted by window without global multi-monitor coordinate drift, and background sessions preserve Accessibility (AX) tree diffs automatically.

## Setup

Run `ccu` directly. If `ccu` is not on `PATH`, run `npx -y codex-computer-use <cmd>` or install globally once with `npm install -g codex-computer-use`. Run `ccu doctor` if a command reports missing runtime or macOS permissions.

Do not use AppleScript (`osascript`), JXA, or raw CGEvent scripts unless explicitly requested by the user.

## Core Workflow

### 1. Observe Target App (AX-First)

```bash
# List available & running apps (shows display name and bundleId)
ccu apps

# Inspect an app's indexed Accessibility (AX) tree (launches app in background if needed)
ccu state com.apple.Notes
```

- Prefer passing exact **bundle IDs** (e.g. `com.apple.Safari`, `com.google.Chrome`, `com.apple.Notes`) to avoid ambiguity.
- `ccu state <app>` returns an **incremental diff** from the previous observation for token efficiency. Pass `--full` when you need a complete fresh tree.

### 2. Act & Verify in One Shell Turn

Chain deterministic actions with `&&` and end with `ccu state <app>` so fresh element indices are returned in one round trip:

```bash
ccu click com.apple.Safari 42 \
  && ccu set com.apple.Safari 42 "https://example.com" \
  && ccu key com.apple.Safari Return \
  && ccu state com.apple.Safari
```

### 3. Visual Context & Coordinate Fallback (`--shot`)

When an app has incomplete AX elements (custom canvases, games, unlabelled icons) or you need to visually verify layout, capture an app-window screenshot:

```bash
ccu state com.apple.Safari --shot
# Prints: # Screenshot: /var/folders/.../screenshots/1764...-com.apple.Safari.png (1280x800px)
```

Read the printed `.png` file with your image/file-viewing tool, then click or drag using **window-screenshot `x,y` coordinates**:

```bash
ccu click com.apple.Safari 640,320 && ccu state com.apple.Safari
```

### 4. Finish Cleanly

When the GUI portion of the task is complete, dismiss the macOS Computer Use HUD banner:

```bash
ccu stop
```

## Command Reference

| Command | Description |
| --- | --- |
| `ccu doctor` | Verify `ChatGPT.app` runtime, `SkyComputerUseService`, and permissions |
| `ccu apps [--running]` | List targetable macOS apps and their bundle IDs |
| `ccu state <app> [--full] [--shot [out.png]]` | Get AX tree (diff by default) and optional window screenshot |
| `ccu click <app> <el \| x,y> [--right\|--middle] [--double] [--hold-key <k>] [--duration <s>]` | Click AX element index (e.g. `42`) or window coords (e.g. `320,240`) |
| `ccu set <app> <el> <value>` | Directly set value of an editable AX control |
| `ccu type <app> <text>` | Type characters at current focus |
| `ccu paste <app> [text] [--stdin] [--format text\|md\|html]` | Paste content and **automatically restore the user's clipboard** |
| `ccu key <app> <chord>` | Press key or shortcut (`Return`, `Escape`, `Tab`, `cmd+c`, `cmd+shift+p`, `alt+Left`) |
| `ccu scroll <app> <up\|down\|left\|right> [pages] [--at <el\|x,y>]` | Scroll window or specific element/coordinate by page count |
| `ccu drag <app> <fromX,fromY> <toX,toY>` | Drag between two window-screenshot coordinates |
| `ccu select <app> <el> <text> [--prefix <s>] [--suffix <s>] [--mode text\|before\|after]` | Select substring or position cursor inside an editable element |
| `ccu action <app> <el> <actionName>` | Invoke an exposed secondary AX action (`Show Menu`, `Expand`, `Increment`, etc.) |
| `ccu stop` | Dismiss active Computer Use HUD immediately |

## Best Practices & Safety

- **No manual `sleep` needed**: `ccu state` automatically waits ~1–5s after recent actions for UI/loading indicators to settle.
- **Prefer `paste` for multiline, CJK, or rich content**: Pipe content cleanly via stdin to avoid shell escaping issues:
  ```bash
  cat <<'EOF' | ccu paste com.apple.Notes --stdin --format html
  <h2>Summary</h2><ul><li>Item 1</li><li>Item 2</li></ul>
  EOF
  ```
- **Re-derive indices**: Never reuse stale element indices across UI changes without checking the latest `ccu state`.
- **Confirm high-impact actions**: Ask the user before deleting files/cloud data, sending external messages/emails/forms, executing financial transactions, or changing OS security settings.
- **Respect user takeover**: If an error reports `userStoppedSession (-10012)` (`Esc` pressed) or `userIntervened (-10016)`, stop immediately and ask the user before taking further GUI actions.
