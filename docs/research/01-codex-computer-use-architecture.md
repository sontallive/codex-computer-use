# 01 - Codex App Computer Use 接口架构深度逆向与实测报告

> **结论先行**：Codex Desktop（现合并打包于 macOS `/Applications/ChatGPT.app`）向 Codex CLI 提供的 Computer Use 并非简单的全屏截图+全局鼠标模拟，而是一套 **“原生特权宿主服务 (`SkyComputerUseService`) + 官方签名 MCP 桥接运行时 (`node_repl`) + 应用窗口级无障碍树差分与截图 SDK (`@oai/sky`)”** 的四层架构。  
> 第三方进程**不能（也不应）**直接连接底层 Unix Socket（受 Apple Team ID `2DC432GLL2` 代码签名与 App Group TCC 强校验保护），但**完全可以通过合法调用官方签名的 `node_repl` MCP 进程加载 `@oai/sky`**，在无需打开 ChatGPT 前台界面的情况下以 **~145ms** 的延迟复用完整的 macOS Computer Use 能力。

---

## 1. 四层技术栈全景解析

通过对 `/Users/sontal/code/codex`（`codex-rs`）、`~/.codex/plugins/cache/openai-bundled/` 以及 `/Applications/ChatGPT.app/Contents/Resources/cua_node/` 的静态分析与实测，完整链路如下：

```mermaid
flowchart LR
    subgraph Host["外部 AI Agent (Claude / Antigravity / Cursor / CLI)"]
        Agent["Agent Host"]
    end

    subgraph SignedBridge["Layer 2 & 3: 官方签名运行时 (TeamID: 2DC432GLL2)"]
        NodeRepl["node_repl (rmcp 3.5.1 Stdio MCP)"]
        SkySDK["@oai/sky (Trusted Service Worker)"]
        NodeRepl --> SkySDK
    end

    subgraph NativeService["Layer 1: macOS 原生特权服务 (TeamID: 2DC432GLL2)"]
        CUAService["Codex Computer Use.app\n(SkyComputerUseService)"]
        Appshot["Package_Appshot\n(应用窗口独立截图)"]
        AXEngine["Package_ComputerUse\n(AX 无障碍树 + Diff + 事件注入)"]
        Perms["Package_SkyPermissions\n(TCC 权限 + 应用风控 + HUD)"]
        CUAService --> Appshot
        CUAService --> AXEngine
        CUAService --> Perms
    end

    Agent <-->|"MCP over stdio\n(JSON-RPC 2.0 + Elicitation)"| NodeRepl
    SkySDK <-->|"4B LE Frame + JSON-RPC 2.0\nCodexComputerUseIPC-5\nApp Group Unix Socket"| CUAService
```

### Layer 1：`Codex Computer Use.app` (`SkyComputerUseService`)
- **安装位置**：
  - 主路径：`~/.codex/computer-use/Codex Computer Use.app`
  - 内置兜底路径：`/Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app`
- **Bundle ID**：`com.openai.sky.CUAService`（`LSUIElement = 1` 后台常驻代理应用）
- **核心职责**：
  1. **统一承载 macOS TCC 权限**：辅助功能（Accessibility）、录屏（Screen Recording）、AppleEvents、日历/通讯录等权限全部归属该签名 App，调用方 Agent 无需重复向系统申请录屏或辅助功能授权。
  2. **应用窗口级隔离操作（App-Scoped Window Targeting）**：不同于传统全桌面截图方案，macOS 端按目标应用（Bundle ID 或应用名）单独抓取窗口图像（`Appshot`）与 AX 树，**不暴露无关隐私窗口、不受多显示器全局坐标换算干扰，且支持后台自动拉起未运行应用**。
  3. **交互状态栏（HUD）与硬件级中断**：操作期间展示系统级提示条（配置见 `~/.codex/computer-use/config.json`，支持 `Esc` 一键随时中断并返回 `-10012 userStoppedSession`）。
- **底层 IPC 协议细节**：
  - **Socket 路径**：`~/Library/Group Containers/2DC432GLL2.com.openai.sky.CUAService/IPC/computeruse.sock`
  - **帧格式**：`4 字节 Little-Endian UInt32 长度前缀`（上限 8 MiB） + UTF-8 `JSON-RPC 2.0` 负载
  - **协议版本**：`clientApiVersion: "CodexComputerUseIPC-5"`
  - **核心安全边界（极关键）**：
    - Socket 位于 macOS 受保护的 App Group Container（`2DC432GLL2.com.openai.sky.CUAService`）内，非同组签名的普通进程访问该目录会直接触发 macOS TCC 拦截/挂起。
    - 服务端强校验对端进程签名，未授权进程连接直接返回 `ServerErrorCode.senderProcessNotAuthenticated (-10000)`。

### Layer 2：`node_repl`（官方签名 MCP 执行宿主）
- **二进制路径**：`/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node_repl`（配套 Node 运行时位于同目录 `bin/node`）
- **签名与 Entitlements**：同样由 `Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)` 签名，内嵌 `com.apple.security.application-groups = ["2DC432GLL2.com.openai.sky.CUAService", ...]`，**是官方赋予合法访问 `SkyComputerUseService` 权限的标准 Stdio MCP Server（基于 `rmcp 3.5.1`，协议版本 `2025-06-18`）**。
- **按需自启动能力**：若 `SkyComputerUseService` 尚未运行，`node_repl` 内置的 `launchServices.openApplication` 会自动在后台唤醒 `Codex Computer Use.app` 并建立连接，**不依赖 `ChatGPT.app` 主界面处于打开状态**。
- **关键启动约束（实测发现）**：
  - 必须显式设置环境变量 `NODE_REPL_LAZY_TRUSTED_WORKER="0"`。若省略该变量，`node_repl` 会在沙箱收紧后才惰性拉起 Trusted Worker，导致连接原生管道超时（`Sky Computer Use native pipe startup failed`）。

### Layer 3：`@oai/sky` vs `@oai/cua`（JavaScript 控制层）
`cua_node/lib/node_modules/@oai/` 下包含两层封装：
1. **`@oai/sky`（底层跨平台原生桌面控制 SDK，强烈推荐作为桥接基座）**：
   - 纯净、零额外提示词污染，直接映射 `SkyComputerUseService` 的全部能力。
   - 若设置 `NODE_REPL_JS_BANNER=""` 并在内部按需 `import("@oai/sky")`，首次冷启动+调用总耗时仅 **~304ms**，热调用仅 **~145ms**。
2. **`@oai/cua`（`tinyskyAlt`，面向 ChatGPT/Codex 自有模型的统一封装）**：
   - 在 `@oai/sky` 之上混入了 `@oai/browser-desktop`（强耦合 `ChatGPT.app` 内部命名管道与 `chatgpt.com/backend-api/aura/identity` 鉴权，脱离 Codex Turn Metadata 会报错 `Missing required Codex turn metadata: session_id, turn_id`）。
   - 首次调用会自动向返回结果注入 **~21 KB（约 5,500 tokens）** 针对 OpenAI 自研模型微调的专属说明（例如强制输出 `::browser-complete{...}` 标记、`@Browser` / `Dot` / `Orbit` 内部概念），对 Claude / Gemini / DeepSeek 等外部模型属于严重噪声。
   - 注：Chrome、Safari、Arc、Brave、Edge 等本地桌面浏览器**本身就是标准 macOS 应用**，通过 `@oai/sky` 即可直接完整读取页面 AX 无障碍树、截图与操控，完全无需耦合私有的 `@oai/browser-desktop`。

---

## 2. `@oai/sky` (macOS) 完整能力清单与错误码表

### 2.1 核心方法签名与特性（共 11 项常规能力 + 2 项音频扩展）

| 分类 | 方法名 | 核心参数 | 关键行为与设计亮点 |
| :--- | :--- | :--- | :--- |
| **应用发现** | `list_apps()` | 无 | 返回 `{ id (bundleId), displayName, isRunning, lastUsedDate, useCount }[]`。无需弹窗授权。 |
| **状态观测** | `get_app_state(args)` | `{ app, disableDiff?: boolean }` | 1) 若应用未启动，**自动在后台静默拉起**；<br>2) 动作后调用会自动智能等待 1~5s 直至加载指示器稳定；<br>3) 默认返回与上一帧的 **AX 无障碍树增量 Diff**（大幅节省 Token），首次访问附带 `<app_specific_instructions>`；<br>4) 返回应用窗口独立截图 `screenshot.url`（`file://`）。 |
| **点击交互** | `click(args)` | `{ app, element_index?, x?, y?, mouse_button?, click_count?, duration?, key? }` | 优先支持稳定的 AX `element_index` 点击；无 AX 节点时退回窗口内相对坐标 `(x, y)`；支持左/中/右键、多击、长按秒数与修饰键按住点击。 |
| **值直写** | `set_value(args)` | `{ app, element_index, value }` | 直接通过 AX 接口覆写输入框/控件值，无需聚焦敲键盘，极快且零输入法干扰。 |
| **文本输入** | `type_text(args)` | `{ app, text }` | 向目标应用当前焦点键入文本。 |
| **富文本粘贴** | `paste(args)` | `{ app, text, format: "text" \| "md" \| "html" }` | 通过系统剪贴板灌入纯文本、Markdown 或富文本 HTML，**粘贴完成后自动恢复用户原有的剪贴板内容**。 |
| **快捷键** | `press_key(args)` | `{ app, key, duration? }` | 支持 xdotool 风格组合键（如 `"Return"`, `"Tab"`, `"super+c"`, `"ctrl+shift+p"`）。 |
| **滚动** | `scroll(args)` | `{ app, direction, element_index?, x?, y?, pages? }` | 在指定元素或窗口坐标处按页数（支持小数）上下左右滚动。 |
| **拖拽** | `drag(args)` | `{ app, from_x, from_y, to_x, to_y }` | 窗口内相对坐标点对点拖拽。 |
| **精确选区** | `select_text(args)` | `{ app, element_index, text, prefix?, suffix?, selection_type? }` | 在可编辑元素内利用前后缀消歧定位子串，支持选中文本（`text`）或将光标置于其前/后（`cursor_before` / `cursor_after`）。 |
| **次级动作** | `perform_secondary_action(args)` | `{ app, element_index, action }` | 触发元素暴露的原生 AX 扩展动作（如 `Show Menu`、`Expand`、`Collapse`、`Increment`、`Cancel`）。 |
| **音频录制** *(可选)* | `start_audio_recording` / `stop_audio_recording` | `{ maxDurationMilliseconds? }` | 需开启环境变量 `SKY_ENABLE_AUDIO=1` 且通过高风险音频授权弹窗，返回录音文件 URL。 |
| **生命周期** | MCP `turn_ended` | `{ hook_event_name, session_id, turn_id }` | 通知宿主本轮操作结束，及时收起屏幕顶部 HUD 状态栏并释放会话态。 |

### 2.2 服务端错误码全集（`ServerErrorCode`）

完备的插件必须将底层数字错误码翻译为可行动的诊断提示：

| 错误码 | 名称 | 触发场景与插件侧处理策略 |
| :--- | :--- | :--- |
| `-10000` | `senderProcessNotAuthenticated` | 非 OpenAI 签名进程直连 Socket；必须始终通过官方 `node_repl` 桥接调用。 |
| `-10006` | `appNotAllowed` | 目标应用处于安全黑名单（如系统安全核心组件）或企业策略禁止，立即停止并告知用户。 |
| `-10007` | `runningApplicationNotFound` | 目标应用未找到或启动失败，引导先调用 `list_apps` 核对 Bundle ID。 |
| `-10008` | `accessibilityError` | 元素索引过期或目标控件不支持该 AX 操作；提示刷新 `get_app_state(disableDiff: true)` 或退回坐标模式。 |
| `-10009` | `permissionsNotGranted` | `Codex Computer Use.app` 缺少 macOS「辅助功能」或「录屏」权限；给出打开系统设置的精确指引。 |
| `-10010` | `invalidApp` | 应用标识符无效，提示改用 `list_apps` 返回的 `bundleId`。 |
| `-10012` | `userStoppedSession` | 用户在屏幕上按下了 `Esc` 主动中止 Computer Use；插件应立即停止重试并交还控制权。 |
| `-10013` | `incompatibleClientVersion` | `ChatGPT.app` 与 `~/.codex/computer-use` 版本不匹配；提示切换使用内置 `@oai/sky/Codex Computer Use.app` 或在 ChatGPT 中完成更新。 |
| `-10014` | `permissionsPending` | 系统权限弹窗正在等待用户点击同意。 |
| `-10015` | `blockedURL` | 访问受限 URL。 |
| `-10016` | `userIntervened` | 用户手动接管了鼠标/键盘；暂停自动化并重新确认用户意图。 |
| `-10018` | `ambiguousApp` | 应用显示名重名（如多个浏览器版本）；自动或提示改用精确 `bundleId` 重试。 |
| `-10020` | `screenLocked` | Mac 当前处于锁屏状态（`allow_locked_computer_use` 未开启）；提示解锁屏幕后继续。 |

---

## 3. 为什么其他 Agent 不能直接照搬 `.mcp.json`？（五大核心痛点）

如果用户直接把 `~/.codex/plugins/cache/openai-bundled/unified-computer-use/.../.mcp.json` 复制到 Claude Code、Cursor、Antigravity、Cline 或自定义 Agent 中，会立刻遇到以下 **5 个致命可用性障碍**：

1. **MCP Elicitation 反向审批死锁（最致命）**  
   `@oai/sky` 在每次访问具体应用前，都会通过 `computer-use-policy.js` 向 MCP Client 发送反向请求 `elicitation/create`（`"Allow Computer Use to use '<AppName>'?"`）。Codex CLI 在 `rmcp-client` 中专门实现了 `ElicitationClientService` 处理该请求，但**市面上绝大多数 MCP Host（Cursor、Windsurf、Cline、常规子 Agent、CLI 脚本等）尚未支持 `elicitation/create`**，直接连接会导致所有应用操作100%报错 `Computer Use was not approved to use <App>`。
2. **macOS App Group TCC 截图读取陷阱**  
   `sky.get_app_state` 返回的 `screenshot.url` 位于受 App Group 保护的路径中。只有携带 `2DC432GLL2` 签名的 `node_repl` 内部能够无感读取其字节流；若把原始 `file://` 路径直接交给外部无签名的 Agent 调 `read_file` 读取，会触发 macOS TCC 权限弹窗甚至进程阻塞。
3. **单工具裸写 JS + 21KB 专有提示词污染**  
   原生 `cua_repl` 只暴露一个宽泛的 `js({ code, title })` 工具，且默认注入 5,500+ tokens 的 OpenAI 内部规范（要求模型输出 `::browser-complete` 等特殊指令）。未经该规范微调的模型极易写错异步 JS 代码或被冲突指令干扰。
4. **缺少 `turn_ended` 生命周期回收钩子**  
   Codex 依靠私有的 `.codex-plugin` Hook（`Stop` / `SubagentStop` / `Interrupt`）在对话回合结束时调用 `turn_ended`。其他 Agent 没有同类 Hook，会导致屏幕上的“正在使用你的电脑”提示条长期残留。
5. **硬编码绝对路径与隐藏环境变量门槛**  
   原配置硬编码了特定版本号目录、特定用户名路径及多达十余个内部环境变量，App 自动升级后即失效，毫无开箱即用性可言。

---

## 4. 原型实测验证记录

已在仓库 [prototypes/probe-sky-mcp.mjs](../../prototypes/probe-sky-mcp.mjs) 完成最小闭环验证：
- **测试环境**：macOS arm64 + `/Applications/ChatGPT.app`（内置 `cua_node` 与 `@oai/sky@0.7.24`）
- **实测表现**：
  - 冷启动 `node_repl` + MCP `initialize` + `@oai/sky` 动态加载 + `SkyComputerUseService` 通信获取本机 16 个应用列表 + `turn_ended` 清理，**全链路仅 304ms**（其中纯 IPC 调用耗时 **145ms**）。
  - 通过设置 `NODE_REPL_JS_BANNER=""` 直接调用 `@oai/sky`，返回内容块数量为 `1`，**彻底消除了 21 KB 无关提示词污染**。

下一步关于插件最终形态（MCP vs Skill vs CLI）的权衡与系统架构设计，详见 [ADR-0001: 采用 Core Bridge + MCP Server + Stateful CLI + Agent Skill 一体化双模架构](../adr/0001-hybrid-mcp-cli-skill-architecture.md)。
