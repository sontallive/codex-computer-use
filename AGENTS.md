# AGENTS.md

## Project Overview

`codex-computer-use` aims to expose and adapt the Computer Use interface provided by **Codex App** to **Codex CLI** so that external AI agents can use it reliably.

**Important:** Do not prematurely lock the repository into a heavy framework or single packaging format until the research phase concludes whether the best form factor is an **Agent Skill**, **MCP Server**, **CLI**, or a **Hybrid** approach.

## Key Local Reference Paths

When researching how Codex App exposes Computer Use to Codex CLI, inspect these local sources (read-only):

1. **Official OpenAI Codex Repo**: `/Users/sontal/code/codex`
   - Focus on `codex-rs/` (MCP client/server wiring, app-server protocol, plugin loader, computer-use tool definitions, image/screenshot handling).
2. **Local Codex Bundled Plugins**: `/Users/sontal/.codex/plugins/cache/openai-bundled/`
   - `unified-computer-use/` (`.mcp.json`, `.codex-plugin/plugin.json`, helper scripts)
   - `computer-use/` (`skills/`, `.codex-plugin/plugin.json`)
   - `codex-app-tools/` (`server.mjs`, `scripts/launch_codex_app_tools_mcp`, `.mcp.json`)
   - `browser/` (`scripts/`, `docs/`, `.codex-plugin/plugin.json`)
3. **Codex Desktop App Bundle** (if installed): `/Applications/Codex.app`

## Working Conventions

- Record findings under `docs/research/`.
- Record architecture decisions (e.g., Skill vs. MCP vs. Hybrid) under `docs/adr/`.
- Put throwaway or spike scripts under `prototypes/` before promoting production code into `src/` or `packages/`.
