# 00 - Computer Use 接口与插件形态调研计划

## 1. 背景与目标

Codex App 在本地运行时向 Codex CLI 提供了现成的 Computer Use 能力（含屏幕截图、鼠标键盘控制、应用/窗口级交互以及 macOS TCC 权限复用等）。本项目希望摸清这套接口的通信机制、鉴权/会话模型与工具定义，并封装为可供其他 Agent 直接使用的插件。

## 2. 待调研核心问题

### 2.1 Codex App ↔ Codex CLI 接口机制
- [ ] **传输层协议**：是通过本地 MCP Server（stdio / HTTP / SSE）、Unix Domain Socket、XPC，还是 Codex App Server RPC 暴露？
- [ ] **启动与发现机制**：Codex CLI 如何定位运行中的 Codex App 实例（环境变量、socket 路径、端口文件或进程参数）？
- [ ] **鉴权与会话隔离**：外部进程（非 Codex CLI 子进程）直接连接时是否存在 token、父进程校验或 session 绑定限制？
- [ ] **macOS 权限模型**：辅助功能（Accessibility）与录屏（Screen Recording）权限是否完全由 Codex App 宿主承担，外部调用方能否零额外授权复用？

### 2.2 工具集与数据格式（Schema Inventory）
- [ ] 梳理 `unified-computer-use`、`computer-use`、`codex-app-tools` 暴露的完整工具列表与参数签名。
- [ ] 截图返回格式（分辨率缩放比例、Retina 逻辑坐标 vs 物理像素映射、Base64 / 临时文件路径）。
- [ ] 安全确认机制（Confirmations / Safety checks）在接口层的表现形式。

### 2.3 插件交付形态评估（Skill vs MCP vs Hybrid）

| 维度 | 纯 MCP Server | 纯 Skill + CLI | Hybrid（MCP + Skill） |
| :--- | :--- | :--- | :--- |
| 跨 Agent 通用性（Claude Code / Antigravity / Cursor 等） | 待评估 | 待评估 | 待评估 |
| 截图回传与多模态上下文开销 | 待评估 | 待评估 | 待评估 |
| 长连接 / 会话状态保持成本 | 待评估 | 待评估 | 待评估 |
| 安装与配置复杂度 | 待评估 | 待评估 | 待评估 |

## 3. 本地研究入口清单

1. `/Users/sontal/code/codex` — 官方开源仓库（重点检索 `computer-use`、`unified-computer-use`、`app-server`、`plugins`）。
2. `/Users/sontal/.codex/plugins/cache/openai-bundled/unified-computer-use/`
3. `/Users/sontal/.codex/plugins/cache/openai-bundled/computer-use/`
4. `/Users/sontal/.codex/plugins/cache/openai-bundled/codex-app-tools/`
