# ADR-0001: 采用「Core Bridge + 标准 MCP Server + 常驻会话 CLI + Agent Skill」一体化架构

- **状态**：Proposed（待确认进入开发）
- **日期**：2026-12-01
- **关联调研**：[01 - Codex App Computer Use 接口架构深度逆向与实测报告](../research/01-codex-computer-use-architecture.md)

---

## 1. 背景与决策问题

我们需要将 Codex App（`/Applications/ChatGPT.app`）底层优秀的 macOS Computer Use 能力封装为插件，提供给任意外部 AI Agent（Claude Code、Antigravity、Gemini CLI、Cursor、Windsurf、Cline、OpenCode、自研 Agent 等）使用，核心设计准则是 **高易用性（Usability）** 与 **高完备性（Completeness）**。

需要决策项目的最终交付形态：
1. **方案 A**：纯 Agent Skill（`SKILL.md` + 每次独立启动进程的 CLI 脚本）
2. **方案 B**：纯 MCP Server（仅提供原子 MCP 工具）
3. **方案 C**：直连 Unix Socket 重写客户端（绕开 `node_repl`）
4. **方案 D（推荐）**：**共享核心桥接层（Core Bridge）之上，同时提供「标准 MCP Server + 薄客户端常驻会话 CLI + 配套 `SKILL.md` + 一键安装诊断器」的一体化双模包**

---

## 2. 候选方案对比评估

| 评估维度 | 方案 A：纯无状态 CLI + Skill | 方案 B：纯 MCP Server | 方案 C：直连 `computeruse.sock` | **方案 D：Core + MCP + 会话 CLI + Skill（推荐）** |
| :--- | :--- | :--- | :--- | :--- |
| **合规与可行性** | 可行 | 可行 | **不可行**：受 `2DC432GLL2` 代码签名与 App Group TCC 保护，直接被 `-10000` 拒绝 | **完全合规**：标准 stdio 驱动官方签名 `node_repl` |
| **跨 Agent 覆盖率** | 仅覆盖有 Bash 工具的 Agent；无原生 `ImageContent` | 仅覆盖支持 MCP 的 Host；纯 CLI/脚本型 Agent 无法用 | - | **100% 全覆盖**：支持 MCP 的走 MCP，纯命令行/子 Agent 走 CLI + Skill |
| **性能与 AX 差分状态保持** | **差**：每次冷启动 ~300-1500ms，且进程退出丢失 AX Tree Diff 上下文 | **优**：长连接保活，~145ms/次，完整保留 AX Diff 状态 | - | **双优**：MCP 本身长连接；CLI 自动连接本地轻量空闲自毁 Daemon，同样 ~145ms 且保留 AX Diff |
| **模型操作成功率** | 有 `SKILL.md` 指导方法论，但缺原生多模态图片回传 | 有结构化 Schema 与图片回传，但缺高阶操作策略指导，易退化为盲目截屏点坐标 | - | **最高**：MCP 提供强类型工具（含批量动作 `cu_batch`），Skill 提供“AX 优先、坐标兜底、HTML 富粘贴”方法论 |
| **安装与接入易用性** | 需手工配路径 | 需手工改各家 JSON 配置文件 | - | **极简**：`npx codex-computer-use setup` 自动体检 + 一键写入目标 Agent 配置与 Skill |

**决策结论**：选择 **方案 D**。单一 npm/Node 包（零原生编译依赖，可直接复用用户本机 Node 或 `ChatGPT.app` 自带的 `cua_node/bin/node` 运行！）同时承担 **MCP Server**、**CLI** 与 **Skill 分发器** 三种角色。

---

## 3. 核心架构设计（如何把「易用性」与「完备性」做到极致）

```mermaid
flowchart TB
    subgraph Consumers["任意外部 AI Agent 生态"]
        MCPHost["MCP 客户端\n(Claude Code / Cursor / Antigravity / Cline / T3)"]
        CLIAgent["Skill + Bash 型 Agent / 终端用户\n(SKILL.md + `ccu` CLI)"]
    end

    subgraph CCU["codex-computer-use (本项目)"]
        MCPServer["Standard MCP Server\n(`ccu mcp`)"]
        CLIClient["Thin CLI + Local Session Daemon\n(`ccu state / click / batch ...`)"]
        SkillDoc["Companion Skill\n(`skills/computer-use/SKILL.md`)"]
        SetupDoctor["Installer & Doctor\n(`ccu setup` / `ccu doctor`)"]

        subgraph Core["Core Bridge Engine (`src/core/`)"]
            Discovery["Runtime Auto-Discovery\n(自动定位 ChatGPT.app / Codex Computer Use.app)"]
            Approval["3-Tier Approval Adapter\n(MCP Elicitation -> macOS 原生弹窗 -> Policy 规则)"]
            ShotPipe["Screenshot & Coord Pipeline\n(容器内安全读图 -> MCP ImageContent + 临时 PNG 文件)"]
            Lifecycle["Turn & Idle Lifecycle Manager\n(空闲自动 `turn_ended` 收起 HUD + 异常退场清理)"]
            ErrMapper["Error Translator\n(21 种底层错误码 -> 可执行修复建议)"]
        end

        MCPServer --> Core
        CLIClient --> Core
        SkillDoc -.->|"最佳实践指导"| MCPHost
        SkillDoc -.->|"命令调用规范"| CLIAgent
    end

    Core <-->|"stdio JSON-RPC"| Official["官方签名 node_repl + @oai/sky\n↔ SkyComputerUseService"]
    MCPHost <--> MCPServer
    CLIAgent <--> CLIClient
```

### 3.1 面向「易用性（Usability）」的四大关键设计

1. **零配置运行时自动发现（Zero-Config Auto-Discovery）**
   - 自动按优先级探测：
     - `node_repl` 与 `node`：环境变量覆盖 → `/Applications/ChatGPT.app/Contents/Resources/cua_node/` → `~/Applications/ChatGPT.app/...` → `~/.cache/codex-runtimes/...`
     - `Codex Computer Use.app`：`~/.codex/computer-use/Codex Computer Use.app` → `/Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/@oai/sky/Codex Computer Use.app`
   - 即使用户只装了 `ChatGPT.app` 从未手配过环境变量，也能**零配置直接启动**。

2. **三层自适应应用授权适配器（Solving the Elicitation Deadlock）**
   针对外部 MCP Host 普遍不支持 `elicitation/create` 的痛点，在遵守用户知情同意安全原则的前提下提供平滑体验：
   - **Tier 1 — 规则命中（Policy Fast-Path）**：读取 `~/.config/codex-computer-use/policy.json`：
     - 内置高敏默认拒绝保护（如钥匙串访问 `com.apple.keychainaccess`、常见密码管理器等默认 `deny`，除非用户显式放行）；
     - 已由用户选择过“始终允许（Always Allow）”或当前会话已批准（Session Allow）的 `bundleId` 直接放行，避免每次点击都重复弹窗。
   - **Tier 2 — 原生协议透传（MCP Elicitation Passthrough）**：若上游 MCP Client 在 `initialize` 握手时声明了 `capabilities.elicitation`，优先透传给宿主原生审批 UI。
   - **Tier 3 — macOS 原生系统弹窗兜底（Native macOS Alert Fallback）**：当上游客户端不支持 Elicitation 时，桥接层调用 macOS 原生置顶对话框（展示目标应用名、Bundle ID、风险等级，提供 **「拒绝 / 本次会话允许 / 始终允许」** 三个按钮），**保证在任何 Agent（Cursor、Cline、终端脚本等）中都既安全又绝对不会死锁**！

3. **一键体检与多生态自动注册（`ccu doctor` & `ccu setup`）**
   - `ccu doctor`：逐项检查 `ChatGPT.app` 版本、`Codex Computer Use.app` 签名状态、与 `SkyComputerUseService` 的连通性、辅助功能与录屏 TCC 权限状态，任何缺失直接给出可点击/可执行的修复指引。
   - `ccu setup`：自动将 MCP Server 配置与配套 `SKILL.md` 安装到指定生态（支持 `--target claude-code | antigravity | cursor | codex | gemini | opencode | all`），彻底告别手写复杂 JSON 配置。

4. **语义化强类型工具 + `cu_batch` 批量动作（告别裸写 JS）**
   - 不把脆弱的 `js({ code })` 暴露给外部模型，而是封装为语义清晰、带严格 JSON Schema 校验的独立工具；
   - 同时为了保留原生 REPL **“一次工具调用完成多步确定性操作”** 的极速优势，专门设计 **`cu_batch`** 工具：接收结构化动作数组（如 `[click(12), set_value(12, "hello"), press_key("Return")]`），在同一次调用内顺序执行并在末尾自动返回最新 AX 状态，兼顾 **零语法错误** 与 **极低多轮往返延迟**。

---

### 3.2 面向「完备性（Completeness）」的五大关键设计

1. **100% 覆盖 `@oai/sky` 原生能力矩阵（共 14 个核心工具 + 可选音频工具）**

   | 工具名（MCP） | 对应 CLI 子命令 | 功能完备性说明 |
   | :--- | :--- | :--- |
   | `cu_doctor` | `ccu doctor` | 环境、服务连通性、macOS 权限与审批策略自检 |
   | `cu_list_apps` | `ccu apps` | 列出所有可操控与运行中的 macOS 应用（含 `bundleId`） |
   | `cu_get_state` | `ccu state <app>` | 获取应用 AX 无障碍树（默认增量 Diff，可选 `--full`）+ 按需获取窗口截图（`includeScreenshot`）+ 首次应用专属操作提示 |
   | `cu_click` | `ccu click <app>` | 支持 `elementIndex` 或窗口坐标 `(x, y)`；支持左/中/右键、单击/双击/三击、按住时长 `durationSec`、修饰键 `holdKey` |
   | `cu_set_value` | `ccu set-value <app>` | 按 `elementIndex` 原生直写输入框/控件值 |
   | `cu_type_text` | `ccu type <app>` | 向当前焦点输入文本 |
   | `cu_paste` | `ccu paste <app>` | 支持 `text` / `md` / `html` 三种格式富粘贴，自动备份并恢复系统剪贴板 |
   | `cu_press_key` | `ccu key <app>` | 发送单键或组合快捷键（兼容常见别名标准化，如 `cmd+c` 自动归一化为 `super+c`！） |
   | `cu_scroll` | `ccu scroll <app>` | 按 `elementIndex` 或 `(x, y)` 向四个方向按页数滚动 |
   | `cu_drag` | `ccu drag <app>` | 窗口内 `(fromX, fromY)` 到 `(toX, toY)` 拖拽 |
   | `cu_select_text` | `ccu select-text <app>` | 支持 `prefix` / `suffix` 消歧的精确文本选中或光标前置/后置定位 |
   | `cu_secondary_action`| `ccu action <app>` | 执行元素暴露的次级无障碍动作（展开折叠行、弹出菜单、增减滑块等） |
   | `cu_batch` | `ccu batch <app>` | 原子化顺序执行一组 UI 动作（遇错即停并报告停在哪一步），末尾自动附带最新状态 |
   | `cu_finish` | `ccu finish` | 显式结束当前 Computer Use 回合，立即收起屏幕顶部 HUD 提示条 |
   | `cu_audio_start` / `stop` | `ccu audio start/stop` | *(默认关闭，通过 `--enable-audio` 开启)* 系统/应用音频录制能力 |

2. **双通道无障碍截图管线与坐标对齐（Dual Screenshot Pipeline）**
   - 在拥有 App Group 权限的 `node_repl` 内部完成截图文件读取，避免外部 TCC 拦截；
   - **双通道输出**：
     - 对 MCP Client：返回标准 MCP `ImageContent`（支持配置最大边长压缩或 JPEG/PNG 格式以控制视觉 Token 消耗）+ 结构化图像宽高元数据 `{ width, height, coordinateSpace: "window-screenshot-px" }`；
     - 对 CLI / 文件型 Agent：同步落盘到受控临时目录（如 `/tmp/codex-computer-use/shots/<session>/<ts>-<bundleId>.png`，自动按数量/过期时间滚动清理），直接返回可读绝对路径。

3. **按键别名与 App 标识符自动容错归一化（Ergonomic Normalization）**
   - **快捷键容错**：不同模型习惯输出不同风格的快捷键（如 Claude 常写 `cmd+shift+p` 或 `Command+C`，而底层 `@oai/sky` 要求 X11 keysym 风格如 `super+Shift_L+p` / `Return` / `BackSpace`）。桥接层内置键名映射转换器，无缝兼容 `cmd/command/meta -> super`、`opt/option -> alt`、`enter -> Return`、`esc -> Escape` 等写法！
   - **应用名消歧容错**：当传入显示名（如 `"Chrome"`）遇到 `-10018 ambiguousApp` 或未精确匹配时，桥接层可自动查询 `list_apps()` 进行不区分大小写/Bundle ID 模糊匹配并给出清晰候选建议。

4. **全自动生命周期与防残留机制（Turn & HUD Hygiene）**
   - 内置可配置的 **Idle Turn Reaper**（例如连续 20 秒无新动作自动向 `node_repl` 发送 `turn_ended`），配合进程 `SIGINT` / `SIGTERM` / `exit` 清理钩子，确保即便上游 Agent 异常中断或忘记调用 `cu_finish`，macOS 顶部的“正在使用你的电脑”状态栏也不会永久悬挂。

5. **高质量配套 `SKILL.md`（把操作经验编码给模型）**
   - 随包提供遵循主流 Agent Skills 规范（兼容 Codex / Claude Code / Antigravity / Gemini CLI）的 `skills/computer-use/SKILL.md`：
     - 明确决策树：**API/CLI 优先 → AX `elementIndex` 优先 → 截图+坐标兜底**；
     - 指导多步表单使用 `cu_batch` + 多行/中文/富文本优先使用 `cu_paste`；
     - 内置高风险 UI 操作（删除数据、外发消息、支付、系统安全设置）执行前向用户二次确认的安全准则。

---

## 4. 拟定仓库目录蓝图与分阶段实施路线图（Roadmap）

### 4.1 目标目录结构

```text
codex-computer-use/
├── package.json                      # TypeScript ESM 包，提供 `codex-computer-use` 与 `ccu` 两个 bin 入口
├── tsconfig.json
├── src/
│   ├── core/
│   │   ├── discovery.ts              # 自动探测 ChatGPT.app / cua_node / Codex Computer Use.app
│   │   ├── repl-bridge.ts            # 管理官方 node_repl 子进程、JSON-RPC、@oai/sky 调用与重连
│   │   ├── approval.ts               # 3-Tier 审批适配器（Policy + MCP Elicitation + macOS 原生弹窗）
│   │   ├── screenshot.ts             # 容器内读图、尺寸解析、临时文件缓存滚动清理与 ImageContent 组装
│   │   ├── keymap.ts                 # 跨模型快捷键语法归一化（cmd/opt/enter -> xdotool keysym）
│   │   ├── errors.ts                 # -10000 ~ -10020 全错误码翻译与修复提示
│   │   └── lifecycle.ts              # Idle turn_ended 定时器与信号退出清理
│   ├── mcp/
│   │   ├── server.ts                 # 标准 MCP Server（暴露 14 个强类型工具）
│   │   └── schemas.ts                # Zod / JSON Schema 定义与详细参数描述
│   ├── daemon/
│   │   ├── server.ts                 # 供 CLI 复用的本地轻量会话守护进程（保留 AX Diff 状态）
│   │   └── client.ts                 # CLI 薄客户端，按需自动唤醒本地会话守护进程
│   └── cli/
│       ├── index.ts                  # `ccu` 命令行入口（mcp / doctor / setup / apps / state / click / batch ...）
│       └── setup.ts                  # 一键注册至 Claude Code / Antigravity / Cursor / Codex / Gemini
├── skills/
│   └── computer-use/
│       └── SKILL.md                  # 跨平台通用 Agent Skill（支持 MCP 模式与 CLI 模式）
├── docs/
│   ├── adr/
│   └── research/
└── test/
    ├── unit/                         # keymap、policy、errors、schema 单元测试
    └── integration/                  # 对接真实 node_repl 的非破坏性集成测试（doctor / list_apps / state）
```

### 4.2 分阶段实施里程碑

- **Milestone 1：Core Bridge 引擎与 `ccu doctor` 体检工具**
  - 完成运行时自动发现、`node_repl` 守护桥接、错误码翻译、快捷键归一化、截图导出管线与 `ccu doctor` 命令。
- **Milestone 2：三层审批适配器与标准 MCP Server（`ccu mcp`）**
  - 实现 `policy.json` + MCP Elicitation 透传 + macOS 原生弹窗兜底；完成全部 14 个核心 MCP 工具（含 `cu_batch`）与 Idle `turn_ended` 自动回收。
- **Milestone 3：常驻会话 CLI 与配套 `SKILL.md`**
  - 实现 CLI 薄客户端 + 空闲自退出本地 Session Daemon（让纯 Bash/Skill Agent 也拥有 ~150ms 热响应和 AX Diff 能力），编写打磨 `skills/computer-use/SKILL.md`。
- **Milestone 4：`ccu setup` 一键多生态安装器与端到端验收**
  - 支持一键配置到主流 Agent（Claude Code、Antigravity、Cursor、Codex 等），补齐完整文档、单元/集成测试与使用示例。
