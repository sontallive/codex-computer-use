# codex-computer-use (`ccu`)

基于 macOS **ChatGPT / Codex Desktop** 内置的原生 Computer Use 引擎（`node_repl` + `@oai/sky` + `SkyComputerUseService`），封装的**零依赖 npm CLI + 标准 Agent Skill**，让 Claude Code、Antigravity、Cursor、Gemini CLI、OpenCode 等任意 AI Agent 开箱即用高质量的 macOS 桌面操控能力。

## 核心特点

- **极简接入，全面复用现有生态**：零第三方 npm 依赖（`dependencies: {}`），装一个 npm 包 + 标准 `SKILL.md` 即可在所有支持 Bash / Skills 的 Agent 中工作，零常驻 MCP Schema 上下文负担。
- **应用窗口级无障碍差分与独立截图**：直接复用 Codex App 原生 `SkyComputerUseService`，支持后台唤醒目标应用、增量返回 AX 无障碍树 Diff（大幅省 Token）、独立截取目标应用窗口（不受多显示器坐标漂移干扰）、`text/md/html` 富粘贴并自动恢复原剪贴板。
- **无感后台热会话**：首次执行 `ccu` 命令自动按需唤醒本地轻量会话（单次操作仅 **~145ms**，跨命令保留 AX Diff 上下文），空闲 20 秒自动收起顶部 HUD 状态条，空闲 5 分钟自动退出不留僵尸进程。
- **原生安全闭环**：首次操控未授权应用时自动弹出 macOS 原生确认弹窗（`拒绝 / 本次允许 / 始终允许`），默认保护钥匙串与密码管理器等高敏应用。

## 前置条件

- macOS 14.4+（Apple Silicon / Intel）
- 已安装官方 **ChatGPT Desktop**（`/Applications/ChatGPT.app`，并在系统设置中授予 `Codex Computer Use` 辅助功能与录屏权限）

## 快速安装

```bash
# 1. 全局安装 CLI（提供 `ccu` 与 `codex-computer-use` 命令）
npm install -g /Users/sontal/code/codex-computer-use
# （发布到 npm / GitHub 后可直接：npm install -g codex-computer-use）

# 2. 安装 Agent Skill 到本地各主流 Agent（~/.agents/skills、~/.claude/skills、~/.codex/skills）
ccu skill
# 或使用社区通用 skills CLI 安装到 40+ Agent：
# npx skills add <owner>/codex-computer-use

# 3. 环境与连通性自检
ccu doctor
```

## 常用命令速览

```bash
ccu doctor                                    # 检查运行时、权限与底层服务状态
ccu apps --running                            # 查看运行中的可操控应用及 bundleId
ccu state com.apple.Notes                     # 获取应用无障碍树（默认增量 Diff，加 --full 获取全量树）
ccu state com.apple.Safari --shot             # 同时导出应用窗口独立截图（自动输出可读 PNG 路径与像素宽高）
ccu click com.apple.Safari 42                 # 按无障碍元素编号点击（也支持窗口坐标如 320,240）
ccu set com.apple.Safari 42 "openai.com"      # 直接向输入框写入值
ccu key com.apple.Safari Return               # 发送按键或组合键（兼容 cmd+c / cmd+shift+p / opt+left 等）
ccu paste com.apple.Notes "内容" --format md  # 粘贴 text / md / html 并自动恢复系统原剪贴板
ccu scroll com.apple.Safari down 2            # 向下滚动 2 页
ccu drag com.apple.Safari 100,200 400,200     # 窗口内坐标拖拽
ccu action com.apple.Safari 42 "Show Menu"    # 触发元素暴露的次级无障碍动作
ccu stop                                      # 立即结束回合、收起屏幕顶部 HUD 提示条
ccu allow com.apple.Safari                    # 预先将指定应用加入持久允许名单
```

## 文档与调研归档

- [深度逆向与实测报告](./docs/research/01-codex-computer-use-architecture.md)
- [ADR-0001: 零依赖 npm CLI + 标准 Agent Skill 架构决策](./docs/adr/0001-npm-cli-and-skill-architecture.md)
- [Agent Skill 定义 (`skills/computer-use/SKILL.md`)](./skills/computer-use/SKILL.md)
