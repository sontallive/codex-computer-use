# AGENTS.md

## Project Overview

`codex-computer-use` aims to expose and adapt the Computer Use interface provided by **Codex App** to **Codex CLI** so that external AI agents can use it reliably.

## Architecture Summary

`codex-computer-use` is intentionally lightweight and ecosystem-native:
- **Zero-dependency npm CLI (`ccu` / `codex-computer-use`)** + **Standard Agent Skill (`skills/computer-use/SKILL.md`)** bundled in a single npm package (`npm install -g` auto-links the skill via `postinstall`, and remains compatible with `npx skills add` and `ccu skill [install|remove]`).
- **Critical macOS Signing Constraint**: `SkyBridge` (`node_repl`) must be spawned from a process running on OpenAI's signed `cua_node/bin/node` (`TeamIdentifier = 2DC432GLL2`), which `src/daemon.mjs` enforces automatically via `spawn(runtime.nodeBin, [entryScript, "__daemon"])` while allowing the thin CLI (`bin/ccu.mjs`) to run on any user `node` installation (`>= 20`). Never replace `runtime.nodeBin` with `process.execPath` in `spawnBackgroundDaemon`, or macOS TCC / `SkyComputerUseService` will reject the native pipe connection.
- **Mandatory `node_repl` env**: Always keep `NODE_REPL_LAZY_TRUSTED_WORKER="0"` and `NODE_REPL_JS_BANNER=""` when spawning `node_repl`.

## Key Local Reference Paths

When researching how Codex App exposes Computer Use to Codex CLI, inspect these local sources (read-only):

1. **Official OpenAI Codex Repo**: `../codex` (`https://github.com/openai/codex`)
   - Focus on `codex-rs/` (MCP client/server wiring, app-server protocol, plugin loader, computer-use tool definitions, image/screenshot handling).
2. **Local Codex Bundled Plugins**: `~/.codex/plugins/cache/openai-bundled/`
   - `unified-computer-use/` (`.mcp.json`, `.codex-plugin/plugin.json`, helper scripts)
   - `computer-use/` (`skills/`, `.codex-plugin/plugin.json`)
   - `codex-app-tools/` (`server.mjs`, `scripts/launch_codex_app_tools_mcp`, `.mcp.json`)
   - `browser/` (`scripts/`, `docs/`, `.codex-plugin/plugin.json`)
3. **Codex Desktop App Bundle** (if installed): `/Applications/Codex.app`

## Working Conventions

- Record findings under `docs/research/`.
- Record architecture decisions (e.g., Skill vs. MCP vs. Hybrid) under `docs/adr/`.
- Put throwaway or spike scripts under `prototypes/` before promoting production code into `src/` or `packages/`.
