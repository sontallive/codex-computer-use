# codex-computer-use (`ccu`)

基于 macOS **ChatGPT / Codex Desktop** 内置的原生 Computer Use 引擎（`node_repl` + `@oai/sky` + `SkyComputerUseService`），封装的**零依赖 npm CLI + 标准 Agent Skill**，让 Claude Code、Antigravity、Cursor、Gemini CLI、OpenCode 等任意 AI Agent 开箱即用高质量的 macOS 桌面操控能力。

## 核心特点

- **极简接入，一条命令装完**：零第三方 npm 依赖（`dependencies: {}`），全局安装一个 npm 包（`npm i -g codex-computer-use`），同时自动装好 `ccu` 命令并把内置的 `SKILL.md` 挂载到本地各主流 Agent（`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`），零常驻 MCP Schema 上下文负担。
- **应用窗口级无障碍差分与独立截图**：直接复用 Codex App 原生 `SkyComputerUseService`，支持后台唤醒目标应用、增量返回 AX 无障碍树 Diff（大幅省 Token）、独立截取目标应用窗口（不受多显示器坐标漂移干扰）、`text/md/html` 富粘贴并自动恢复原剪贴板。
- **无感后台热会话**：首次执行 `ccu` 命令自动按需唤醒本地轻量会话（单次操作仅 **~145ms**，跨命令保留 AX Diff 上下文），空闲 20 秒自动收起顶部 HUD 状态条，空闲 5 分钟自动退出不留僵尸进程。
- **零冗余二次弹窗 + 高敏保护**：直接复用宿主 Agent 自身的工具调用确认机制，不再用 `osascript` 二次弹窗打断流程；底层默认拦截钥匙串与密码管理器（1Password / Bitwarden / 系统密码等），并支持 `ccu deny <bundleId>` 自定义黑名单。

## 前置条件

- macOS 14.4+（Apple Silicon / Intel）
- 已安装官方 **ChatGPT Desktop**（`/Applications/ChatGPT.app`，并在系统设置中授予 `Codex Computer Use` 辅助功能与录屏权限）

## 快速安装

只需要装**一个** npm 包（`postinstall` 会自动把内置的 `computer-use` Skill 软链到 `~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`）：

```bash
# 本地仓库安装（发布到 npm 后直接：npm install -g codex-computer-use）
npm install -g /Users/sontal/code/codex-computer-use

# 可选：环境与连通性自检
ccu doctor
```

> 补充：如果你不想全局安装，也可以走纯 Skill 生态命令 `npx skills add <owner>/codex-computer-use`（未装全局 CLI 时会自动回退通过 `npx -y codex-computer-use` 调用）；若安装时加了 `--ignore-scripts`，可随时用 `ccu skill` 手动修复软链，或用 `ccu skill remove` 清理软链。

## 常用命令速览

```bash
# 推荐主流程：单次调用批量执行多步 + 自动返回最新 AX 状态 + 结束收起 HUD（对标 Codex 原生体验）
ccu do com.apple.calculator \
  "key cmd+2" \
  "paste (sin(30)^2 + cos(30)^2) * (10! / 7!) + sqrt(625) * 2^8" \
  "key Return" \
  --stop

# 状态观测与单步子命令（所有动作子命令均支持 -s/--state、--shot、--stop）
ccu doctor                                    # 检查运行时、权限与底层服务状态
ccu apps --running                            # 查看运行中的可操控应用及 bundleId
ccu state com.apple.Notes                     # 获取应用无障碍树（首次全量，后续默认增量 Diff）
ccu state com.apple.Safari --shot             # 同时导出应用窗口独立截图（输出可读 PNG 路径与像素宽高）
ccu do com.apple.Safari "click 42" "set 42 https://openai.com" "key Return" --stop
ccu paste com.apple.Notes "内容" --format md -s --stop # 粘贴 text/md/html 并自动恢复原剪贴板
ccu scroll com.apple.Safari down 2 -s         # 向下滚动 2 页并立即返回最新 AX Diff
ccu drag com.apple.Safari 100,200 400,200 -s  # 窗口内坐标拖拽并返回最新状态
ccu action com.apple.Safari 42 "Show Menu" -s # 触发元素暴露的次级无障碍动作
ccu stop                                      # 手动收起屏幕顶部 HUD 提示条（--kill 关闭后台热会话）
ccu allow com.apple.Safari                    # 预先将指定应用加入持久允许名单
```

## 文档与调研归档

- [深度逆向与实测报告](./docs/research/01-codex-computer-use-architecture.md)
- [ADR-0001: 零依赖 npm CLI + 标准 Agent Skill 架构决策](./docs/adr/0001-npm-cli-and-skill-architecture.md)
- [Agent Skill 定义 (`skills/computer-use/SKILL.md`)](./skills/computer-use/SKILL.md)
