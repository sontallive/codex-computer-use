# codex-computer-use

基于 **Codex Desktop / ChatGPT.app** 底层提供的 macOS Computer Use 运行时（`node_repl` + `@oai/sky` + `SkyComputerUseService`），构建一个面向任意 AI Agent（Claude Code、Antigravity、Gemini CLI、Cursor、Windsurf、Cline、OpenCode 等）开箱即用的 **高易用、全完备 Computer Use 桥接插件**。

## 当前进展

已完成 **阶段 0：全链路接口逆向、实测验证与架构设计**：

- **接口调研报告**：[docs/research/01-codex-computer-use-architecture.md](./docs/research/01-codex-computer-use-architecture.md)
  - 完整拆解四层架构、签名边界（Team ID `2DC432GLL2`）、IPC 协议（`CodexComputerUseIPC-5`）、11+2 项原生能力与 21 种错误码；
  - 定位外部 Agent 直接复用 `.mcp.json` 失败的五大痛点（`elicitation/create` 审批死锁、App Group 截图 TCC 隔离、21 KB 提示词污染、HUD 未回收、路径硬编码）。
- **架构决策记录（ADR-0001）**：[docs/adr/0001-hybrid-mcp-cli-skill-architecture.md](./docs/adr/0001-hybrid-mcp-cli-skill-architecture.md)
  - 确定采用 **「Core Bridge + 标准 MCP Server + 常驻会话 CLI + 配套 `SKILL.md` + 一键体检安装器」** 一体化双模架构，兼顾 100% 生态覆盖、~145ms 低延迟、AX 增量差分树保持与原生弹窗兜底审批。
- **最小实测原型**：[prototypes/probe-sky-mcp.mjs](./prototypes/probe-sky-mcp.mjs)
  - 验证通过官方签名 `node_repl` 纯净加载 `@oai/sky`，冷启动+调用全链路 ~304ms，单次 IPC 仅 ~145ms。

## 目录结构

```text
codex-computer-use/
├── AGENTS.md                                            # 面向协作编码 Agent 的项目上下文与参考路径
├── README.md                                            # 项目说明
├── docs/
│   ├── adr/
│   │   └── 0001-hybrid-mcp-cli-skill-architecture.md    # 交付形态与系统架构决策（易用性 + 完备性设计）
│   └── research/
│       ├── 00-research-plan.md                          # 调研计划与完成状态
│       └── 01-codex-computer-use-architecture.md        # 底层机制深度逆向与实测报告
└── prototypes/
    └── probe-sky-mcp.mjs                                # 可直接运行的连通性与延迟验证脚本
```
