# codex-computer-use (`ccu`)

**面向 Codex CLI、Claude Code、Cursor 等 AI Agent 的原生 macOS Computer Use CLI 与标准 Agent Skill**

![Platform](https://img.shields.io/badge/platform-macOS%2014.4%2B-000000?logo=apple&logoColor=white)
![Node.js](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white)
![Dependencies](https://img.shields.io/badge/dependencies-0-blue)
![License](https://img.shields.io/badge/license-MIT-green)

[English](./README.md) | 简体中文

`codex-computer-use`（`ccu`）基于 macOS **ChatGPT / Codex Desktop** 内置的原生 Computer Use 引擎（`SkyComputerUseService` + `@oai/sky` + 官方签名 `node_repl`），封装为**零依赖 npm CLI + 标准 Agent Skill**，让 **Codex CLI、Claude Code、Cursor、Antigravity、Gemini CLI、OpenCode** 等任意 AI Agent 以 **~145ms** 低延迟开箱使用应用窗口级 macOS 桌面操控、AX 无障碍树增量差分与独立窗口截图能力。

## 核心特点

- **极简接入，一条命令装完（CLI + Agent Skill）**：零第三方 npm 依赖（`dependencies: {}`），全局安装一个 npm 包即可同时装好 `ccu` 命令，并自动将内置的 `skills/computer-use/SKILL.md` 软链到 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`（闲时仅占 ~50 Tokens，彻底告别常驻 MCP Schema 上下文负担）。
- **应用窗口级 AX 无障碍差分与独立截图**：直接复用 `SkyComputerUseService`（`Appshot` + AX 引擎），支持后台按需拉起目标应用、增量返回 AX 无障碍树 Diff（`~` 变更、`+` 新增，大幅省 Token）、独立截取目标应用窗口 PNG（不受多显示器坐标漂移干扰），支持 `text/md/html` 富粘贴并自动恢复原剪贴板。
- **~145ms 无感后台热会话**：首次执行 `ccu` 命令自动按需唤醒本地 Unix Socket 后台会话（`~/.codex-computer-use/daemon.sock`），跨命令保留 AX Diff 上下文，空闲 3 秒自动收起顶部 HUD 状态条（或用 `--stop` 立即收起），空闲 5 分钟自动退出不留僵尸进程。
- **零冗余二次弹窗 + 高敏保护**：直接复用宿主 Agent 自身的工具调用确认机制，彻底去除 `osascript` 二次弹窗阻塞；默认拦截钥匙串访问、Apple 密码、1Password、Bitwarden 等密码管理器，支持 `ccu allow` / `ccu deny` 自定义名单，并支持屏幕 `Esc` 一键硬件级中断（`userStoppedSession -10012`）。

## 方案对比：为什么选择 `codex-computer-use`？

| 对比维度 | `codex-computer-use` (`ccu`) | 全屏截图 + 坐标键鼠模拟 | 传统 AppleScript / `osascript` | 重型 Computer-Use MCP Server |
| :--- | :--- | :--- | :--- | :--- |
| **窗口隔离与多屏稳定性** | 原生应用级窗口隔离（`Appshot` + AX），跨显示器零坐标漂移 | 依赖全屏坐标，窗口遮挡或 Retina 缩放易误点 | 各应用脚本支持度差异大，Electron / Web 应用极脆弱 | 常耦合私有会话元数据或全屏抓取 |
| **闲时上下文开销** | **~50 Tokens**（Skill 渐进式按需披露） | CLI 较低，若挂接 Tool Schema 则较高 | 较轻，但需要大量试错脚本 | **2,000–5,500+ Tokens** 常驻 Schema 与提示词 |
| **单步 Token 消耗** | 优先 AX 无障碍树增量 Diff，按需 `--shot` 截图 | 每一步都需要发送整屏大图给 VLM | 纯文本但动态 UI 容错率低、重试多 | 常每轮返回大段原始 JS 或全量树 |
| **执行延迟与批量能力** | **~145ms** 热调用 + `ccu do` 单回合多步批量执行 | 每次点击需经历截图 + 视觉模型往返 | 每次调用都要重新起进程 | 额外 MCP 通信开销 + `elicitation/create` 兼容坑 |
| **富文本与剪贴板保护** | 支持 `text/md/html` 富粘贴并**自动恢复原剪贴板** + AX 直写 | 通常仅支持逐字键入，中文输入法易冲突 | 覆写剪贴板后需手动恢复 | 多数缺少富 HTML/Markdown 粘贴支持 |
| **高敏防护与中断接管** | 默认拦截密码管理器 + `ccu deny` + `Esc` 立即中止 | 往往为无限制全局键鼠输入 | 缺乏统一风控或频繁弹 `osascript` 确认窗 | 非 Codex 宿主普遍不支持 `elicitation/create` |

## 兼容的 AI Agent 生态

`ccu` 同时以独立 CLI 与标准 `SKILL.md`（Agent Skills 规范）形态交付，兼容当前主流 AI Coding 与桌面 Agent：

- **OpenAI Codex CLI**（`~/.codex/skills/computer-use`）
- **Claude Code**（`~/.claude/skills/computer-use`）
- **兼容 `~/.agents/skills` 与 `npx skills` 生态的 Agent**：**Cursor**、**Antigravity (`agy`)**、**Windsurf**、**Gemini CLI**、**OpenCode**、**Cline**、**Roo Code** 及任意可调用 Shell 的自定义 Agent。

## 前置条件

- **macOS 14.4+**（Apple Silicon / Intel）
- 已安装官方 **ChatGPT Desktop**（`/Applications/ChatGPT.app`）或 **Codex Desktop**（`/Applications/Codex.app`），并在 *系统设置 → 隐私与安全性* 中授予 **Codex Computer Use**「辅助功能」与「录屏」权限
- **Node.js >= 20**

## 快速安装

只需要装**一个** npm 包（`postinstall` 会自动把内置的 `computer-use` Skill 软链到 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`）：

```bash
# 直接从 GitHub 一条命令全局安装
npm install -g github:sontallive/codex-computer-use

# （后续发布到 npm 后也可直接执行：npm install -g codex-computer-use）

# 环境、权限与 Sky IPC 连通性自检
ccu doctor
```

补充安装与 Skill 管理方式：

```bash
# 不想全局安装 CLI 时，也可走纯 Skill 生态命令
npx skills add sontallive/codex-computer-use

# 或在本地克隆仓库中全局安装：
npm install -g .

# 若安装时加了 --ignore-scripts，可随时手动修复或清理 Skill 软链
ccu skill install
ccu skill remove
```

## 常用命令速览

### 推荐主流程：单回合多步批量执行（`ccu do`）

`ccu do` 会在单次 IPC 调用中连续执行多个步骤、自动等待界面过渡稳定、返回最新 AX 状态 Diff，并在传入 `--stop` 时立即收起顶部 HUD：

```bash
# 打开计算器 -> 切到科学型 -> 粘贴公式 -> 求值 -> 自动收起 HUD（对标 Codex 原生体验）
ccu do com.apple.calculator \
  "key cmd+2" \
  "paste (sin(30)^2 + cos(30)^2) * (10! / 7!) + sqrt(625) * 2^8" \
  "key Return" \
  --stop

# 观测 Safari AX 索引后，单条命令完成点击、填网址与回车跳转
ccu state com.apple.Safari
ccu do com.apple.Safari "click 42" "set 42 https://openai.com" "key Return" --stop
```

### 状态观测与单步子命令

所有动作子命令均支持 `-s`/`--state`、`--shot`（导出应用窗口独立截图）与 `--stop`（立即收起 HUD）：

```bash
ccu doctor                                            # 检查运行时、权限与底层服务状态
ccu apps --running                                    # 查看运行中的可操控应用及 bundleId
ccu state com.apple.Notes                             # 获取应用无障碍树（首次全量，后续默认增量 Diff）
ccu state com.apple.Safari --shot                     # 同时导出应用窗口独立截图（输出可读 PNG 路径与像素宽高）
ccu paste com.apple.Notes "内容" --format md -s --stop # 粘贴 text/md/html 并自动恢复原剪贴板
ccu scroll com.apple.Safari down 2 -s                 # 向下滚动 2 页并立即返回最新 AX Diff
ccu drag com.apple.Safari 100,200 400,200 -s          # 窗口内坐标拖拽并返回最新状态
ccu action com.apple.Safari 42 "Show Menu" -s         # 触发元素暴露的次级无障碍动作
ccu stop                                              # 手动收起屏幕顶部 HUD 提示条（--kill 关闭后台热会话）
ccu allow com.apple.Safari                            # 预先将指定应用加入持久允许名单
ccu deny com.apple.Passwords                          # 显式禁止操控指定应用
```

如需输入多行文本、中文或富文本 HTML/Markdown，可通过 `stdin` 管道传入：

```bash
cat <<'EOF' | ccu do com.apple.Notes "key cmd+n" "paste --stdin --format html" --stop
<h2>工作总结</h2><ul><li>已完成自动化测试</li><li>结果已归档</li></ul>
EOF
```

## 工作原理与技术架构

```text
AI Agent (Codex CLI / Claude Code / Cursor / Antigravity / Gemini CLI)
  │  按需读取 skills/computer-use/SKILL.md（闲时仅 ~50 Tokens）
  ▼
ccu CLI (bin/ccu.mjs — 零依赖 Node.js >= 20)
  │  Unix Socket IPC（~145ms 热调用，跨命令保留 AX Diff）
  ▼
Warm Daemon (src/daemon.mjs — 运行于 OpenAI 签名 cua_node/bin/node)
  │  直接加载 @oai/sky（绕过 @oai/cua 的 ~21KB 私有提示词污染）
  ▼
Signed node_repl (TeamID: 2DC432GLL2, NODE_REPL_LAZY_TRUSTED_WORKER=0)
  │  App Group Unix Socket (CodexComputerUseIPC-5)
  ▼
Codex Computer Use.app / SkyComputerUseService
  └─ 应用窗口独立 Appshot 截图 + AX 增量 Diff + 事件注入 + 顶部 HUD
```

- [深度逆向与实测报告](./docs/research/01-codex-computer-use-architecture.md)
- [ADR-0001: 零依赖 npm CLI + 标准 Agent Skill 架构决策](./docs/adr/0001-npm-cli-and-skill-architecture.md)
- [Agent Skill 定义 (`skills/computer-use/SKILL.md`)](./skills/computer-use/SKILL.md)

## 常见问题 (FAQ)

### 需要消耗 OpenAI API Key 或 API 额度吗？
不需要。所有桌面界面观测与操作均通过本机 **ChatGPT Desktop / Codex Desktop** 自带的 `Codex Computer Use.app`（`SkyComputerUseService`）**100% 本地执行**，不调用远程模型 API，也不消耗你的 API 额度。

### 为什么不直接做成 MCP Server，而是 CLI + Agent Skill？
原生 `node_repl` / `@oai/sky` 会对每个应用发出 MCP `elicitation/create` 反向审批请求，绝大多数第三方 MCP 宿主（如 Cursor、Windsurf、Cline 等）尚未实现该协议，直接挂载 `.mcp.json` 会报错拒绝；同时 `@oai/cua` 会注入约 21 KB（5,500+ Tokens）面向 OpenAI 自研模型微调的专有指令。封装为轻量 CLI + 标准 `SKILL.md` 后，闲时仅占 ~50 Tokens，所有能调终端的 Agent 都能一致使用，且窗口截图直接保存为本地 PNG 供原生读图工具查看。

### 使用时 ChatGPT Desktop 或 Codex Desktop 必须保持前台打开吗？
不需要。只要桌面应用已安装且 **Codex Computer Use** 已获得辅助功能与录屏权限，签名后的 `node_repl` 会在后台按需拉起 `Codex Computer Use.app`，即使 ChatGPT 或 Codex 主窗口处于关闭状态也能正常调用。

### 如何保障钥匙串、密码管理器等敏感应用不被误操作？
`ApprovalManager` 默认拦截 `com.apple.keychainaccess`、`com.apple.Passwords`、`com.1password.1password`、`com.agilebits.onepassword7`、`com.bitwarden.desktop`。你也可以随时用 `ccu deny <bundleId>` / `ccu allow <bundleId>` 自定义应用级风控规则，或在屏幕顶部 HUD 出现时按下 `Esc` 立即硬件级中断（`-10012`）。

## 开源协议

[MIT](./LICENSE)
