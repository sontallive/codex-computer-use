# ADR-0001: 采用极简「零依赖 npm CLI + 标准 Agent Skill」生态原生架构

- **状态**：Accepted
- **日期**：2026-12-01
- **关联调研**：[01 - Codex App Computer Use 接口架构深度逆向与实测报告](../research/01-codex-computer-use-architecture.md)

---

## 1. 设计原则：拒绝过度设计，全面拥抱现有生态

围绕 **“足够简单、开箱即用、功能完备”** 三个核心诉求，对交付形态进行收敛：

- **一条 `npm install -g` 完成 CLI + Agent Skill 双挂载**：
  - CLI 代码与 `skills/computer-use/SKILL.md` 打包在**同一个零依赖 npm 包**中；
  - 用户只需执行一条 `npm install -g codex-computer-use`，`postinstall` 钩子会自动把内置的 `SKILL.md` 软链到 `~/.agents/skills/computer-use` 及已安装的 `~/.claude/skills`、`~/.codex/skills` 目录中（无需手动装第二个包）；同时也完全兼容社区 `npx skills add <owner>/codex-computer-use` 纯 Skill 分发流与 `ccu skill [install|remove]` 手动修复/移除。
- **不做冗余的重量级 MCP Server 层**：
  - MCP Server 会在每轮对话固定占用数千 Token 的 Schema 上下文，且各家客户端对 `elicitation/create` 与图片回传支持参差不齐；
  - 采用与 `agent-browser`、`agent-device`、`cad` 完全一致的 **「Skill 渐进式披露 + 轻量 CLI」** 范式：闲时仅占 ~50 Tokens，需要操控桌面应用时 Agent 读取 `SKILL.md` 并通过终端调用 `ccu`，截图直接落盘为标准 `.png` 供 Agent 原生读图工具查看；多步连续操作直接用现成的 Shell `&&` 串联，无需发明复杂的批量 JSON 协议。

---

## 2. 极简但完备的四模块实现方案

整个 npm 包保持 **`dependencies: {}`（零第三方运行时依赖，纯 Node.js 原生模块）**，仅由以下核心模块组成：

```text
codex-computer-use/
├── package.json                  # 零依赖 ESM 包，导出 `ccu` 与 `codex-computer-use` 命令
├── bin/
│   └── ccu.mjs                   # CLI 可执行入口
├── src/
│   ├── cli.mjs                   # 简洁语义化命令（doctor / apps / state / click / set / type / paste / key / scroll / drag / select / action / stop / allow）
│   ├── daemon.mjs                # 对用户完全透明的按需后台热会话（保持 ~145ms 响应 + AX 增量差分树 + 20s 空闲自动收起 HUD + 5min 空闲自退出）
│   ├── sky-bridge.mjs            # 官方签名 node_repl + @oai/sky 进程桥接、容器内安全导出 PNG 截图、尺寸解析
│   ├── approval.mjs              # 零冗余 Elicitation 应答与安全风控（复用宿主确认，默认拦截密码管理器 + 支持 deny/allow 名单）
│   ├── discovery.mjs             # 零配置自动寻址 ChatGPT.app 与 Codex Computer Use.app
│   ├── keymap.mjs                # 快捷键容错归一化（兼容 cmd+c / opt / enter -> xdotool keysym）
│   └── errors.mjs                # -10000 ~ -10020 全量底层错误码可读化与修复指引
└── skills/
    └── computer-use/
        └── SKILL.md              # 标准 Agent Skill（原生适配 `npx skills add`）
```

### 为什么这套极简架构同时保证了「完备性」？

1. **透明热会话（无感解决冷启动与状态丢失）**：用户和 Agent 只管敲普通的 `ccu` 命令；底层首次调用时自动在后台拉起轻量 Unix Socket 会话进程，既让后续命令保持 **~145ms** 极速响应，又完整保留了跨命令的 **AX 无障碍树增量 Diff**，且空闲 20 秒自动发送 `turn_ended` 收起顶部 HUD 状态条、空闲 5 分钟自动退出不留僵尸进程。
2. **100% 覆盖 `@oai/sky` 原生能力**：应用发现、AX 树差分观测、窗口级独立截图导出、元素编号/坐标点击（含右键/双击/长按/修饰键）、控件值直写、`text/md/html` 富粘贴（自动恢复原剪贴板）、组合快捷键、四向滚动、拖拽、前后缀消歧文本选区、AX 次级动作全部原生支持。
3. **零双重确认打断 + 默认高敏风控**：由于外部 Agent 宿主在执行命令层已有权限确认，桥接层自动应答常规应用的 `elicitation/create`（彻底去除 `osascript` 二次弹窗阻塞），同时默认拦截钥匙串与主流密码管理器并保留 `ccu deny` 策略控制。
