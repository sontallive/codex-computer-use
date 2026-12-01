# 00 - Computer Use 接口与插件形态调研计划

## 1. 背景与目标

Codex App 在本地运行时向 Codex CLI 提供了现成的 Computer Use 能力（含屏幕截图、鼠标键盘控制、应用/窗口级交互以及 macOS TCC 权限复用等）。本项目希望摸清这套接口的通信机制、鉴权/会话模型与工具定义，并封装为可供其他 Agent 直接使用的插件。

## 2. 核心调研进展（已全部完成）

详细结论见：
- 逆向与实测报告：[01-codex-computer-use-architecture.md](./01-codex-computer-use-architecture.md)
- 架构决策记录：[ADR-0001: Core Bridge + MCP Server + Stateful CLI + Agent Skill](../adr/0001-hybrid-mcp-cli-skill-architecture.md)
- 连通性实测原型：[prototypes/probe-sky-mcp.mjs](../../prototypes/probe-sky-mcp.mjs)

### 2.1 Codex App ↔ Codex CLI 接口机制
- [x] **传输层协议**：底层为 `SkyComputerUseService` 监听的 App Group Unix Domain Socket（4B LE 长度帧 + JSON-RPC 2.0，`CodexComputerUseIPC-5`）；上层由官方签名的 `node_repl`（`rmcp 3.5.1`）以标准 **MCP over stdio** 暴露。
- [x] **启动与发现机制**：`node_repl` 通过 `NODE_REPL_LAZY_TRUSTED_WORKER=0` 预加载 `@oai/sky/service`，若后台服务未启动则通过 `launchServices.openApplication` 自动唤醒 `Codex Computer Use.app`，不依赖 `ChatGPT.app` 前台运行。
- [x] **鉴权与会话隔离**：底层 Socket 校验 Apple Team ID `2DC432GLL2` 代码签名（非签名进程返回 `-10000 senderProcessNotAuthenticated`），因此外部插件必须且只需合法驱动官方 `node_repl` 进程；每次访问具体应用时通过 MCP `elicitation/create` 请求用户授权。
- [x] **macOS 权限模型**：辅助功能（Accessibility）与录屏（Screen Recording）权限完全由 `Codex Computer Use.app` 承担，外部 Agent 零额外系统 TCC 授权即可复用（但截图需在 `node_repl` 内读取后导出，避开 App Group 目录 TCC 隔离）。

### 2.2 工具集与数据格式（Schema Inventory）
- [x] 完整梳理 `@oai/sky` macOS 11 个核心方法 + 2 个可选音频方法 + `turn_ended` 生命周期接口，以及全部 21 个服务端错误码（`-10000` ~ `-10020`）。
- [x] 明确窗口级独立截图与 AX 增量差分树（AX Tree Diff）机制，实测热调用仅 ~145ms，屏蔽 `tinyskyAlt` 后彻底消除 21 KB 专有提示词污染。
- [x] 明确应用级 Elicitation 审批协议与高风险动作确认规范。

### 2.3 插件交付形态评估结论

- [x] **最终选定架构**：**Core Bridge + 标准 MCP Server (`ccu mcp`) + 常驻会话 CLI (`ccu <cmd>`) + 配套 `SKILL.md` + 一键安装体检工具 (`ccu setup` / `ccu doctor`)** 一体化方案，同时覆盖 MCP 型与 CLI/Skill 型 Agent。
