# codex-computer-use

基于 **Codex App** 向 **Codex CLI** 提供的 Computer Use 接口，构建一个面向通用 AI Agent（如 Claude Code、Antigravity / Gemini、Cursor、OpenCode 等）复用的 Computer Use 插件 / 桥接层。

## 当前阶段

项目处于 **阶段 0：接口逆向与形态调研（Research & Prototyping）**。

最终交付形态将在完成接口与生态兼容性调研后确定，候选方案包括：
- **Agent Skill**（基于轻量 CLI / 脚本封装 + `SKILL.md` 指令规范）
- **MCP Server**（标准 Model Context Protocol 工具服务）
- **Hybrid（MCP + Skill）**（底层 MCP / CLI 维持会话与调用，上层 Skill 提供操作策略与坐标/截图最佳实践）
- 其他原生插件或协议适配形态

## 目录结构

```text
codex-computer-use/
├── AGENTS.md                         # 面向协作编码 Agent 的项目上下文与参考路径
├── README.md                         # 项目说明
├── docs/
│   ├── adr/                          # 架构决策记录（确定交付形态与协议栈后归档）
│   └── research/
│       └── 00-research-plan.md       # 调研大纲与本地参考入口
└── prototypes/                       # 接口连通性验证与最小原型实验目录
```

## 本地关联研究资料

- **官方 Codex 仓库源码**：`/Users/sontal/code/codex`
- **本地 Codex Bundled Plugins 缓存**：`~/.codex/plugins/cache/openai-bundled/`
  - `computer-use`
  - `unified-computer-use`
  - `codex-app-tools`
  - `browser`
