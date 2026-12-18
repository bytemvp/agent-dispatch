# agent-dispatch

[English](./README.md) | 简体中文

一个**通用、跨宿主**的 Coding Agent 调度工作流 **Skill**（内置零依赖本地 Web 监控台，并附带可选的 **Antigravity 原生 MCP App 监控插件**；适用于 **Claude Code、Codex CLI、Antigravity、OpenCode、pi、omp、GitHub Copilot CLI、Qwen Code、Cursor、Herdr / Sheprd** 等所有支持 Agent Skills 的工具）：由**当前宿主 Agent** 负责**调研代码、制定实施方案、Code Review 与独立验证**；到具体编码实施阶段时，支持**单任务委派**或**大任务拆分并行委派**（可不同子任务混搭不同 Agent，或同一 Agent 多开并行，各自运行在隔离的 Git worktree 中），并在 Review 发现问题时自动针对失败子任务返工闭环。

## 核心工作流

```text
用户提需求
   │
   ▼
[Phase 1] 当前宿主 Agent 调研代码 & 输出方案
   │
   ▼
[Phase 2] dispatch.mjs detect 探测本机可用 Agent → 弹窗 / 列表让用户选择执行者
   │
   ├─ 选择「调整方案 / 暂不执行」 ──▶ 修订方案
   ├─ 选择「由当前 Agent 直接实施」 ──▶ 当前宿主自行完成
   └─ 选择本地 Agent (如 pi / omp / codex / claude / opencode / agy / copilot / qwen / 自定义档位)
         │
         ▼
   [Phase 3] dispatch.mjs run 派发 headless 任务（记录 git 基线 / 可选 worktree）
         │
         ▼
   [Phase 4] 当前宿主 Agent 审查 diff + 独立跑测试/构建
         │
         ├─ 通过 ──▶ (若使用 worktree 则 apply + clean) ──▶ 汇总交付
         └─ 未通过
               │
               ├─ 返工轮次 < maxAutoFixRounds (默认 2) ──▶ --resume-run 自动带 Review 意见返工 ──▶ 回到 Phase 4
               └─ 超过上限 ──▶ 询问用户决定（继续修 / 换 agent / 当前 Agent 接管 / 保留现状）
```

## 快速安装

前置依赖：Node.js >= 20，以及至少一个本地 coding agent CLI（例如 `pi`、`omp`、`codex`、`claude`、`opencode`、`agy`、`copilot`、`qwen`）。

### 方式一：使用 `skills` CLI（标准 Agent Skills 生态，仅装纯 Skill）

```bash
npx skills add bytemvp/agent-dispatch
```

> 说明：纯 Skill 本身即包含完整调度能力与跨宿主本地 Web 监控台；若使用 **Antigravity** 并希望一并安装对话内嵌 / 侧边栏原生 MCP App 插件，请使用下方「方式二」。

### 方式二：使用内置多 Agent 智能安装器（推荐，自动覆盖本机已安装的所有 Agent 与 Antigravity 插件）

无参数运行时，安装器会自动安装到跨工具标准目录 `~/.agents/skills/agent-dispatch`，同步安装到本机已探测到的 Agent 目录（Claude Code、Codex、Antigravity、OpenCode、pi、omp、GitHub Copilot CLI、Qwen Code、Cursor），并在检测到 Antigravity 时自动同步安装配套 MCP App 监控插件（`~/.gemini/config/plugins/agent-dispatch`），同时输出本机可用的 Worker CLI 列表；重复运行即原地热更新：

```bash
# 全局自动探测并安装到本机已有的所有 Agent 目录（含 Antigravity 原生监控插件）
npx -y --allow-git=all github:bytemvp/agent-dispatch

# 安装时跳过 Antigravity MCP App 插件（仅装纯 Skill）
npx -y --allow-git=all github:bytemvp/agent-dispatch --no-plugin

# 为本机已探测到的其他桌面客户端安全注册通用 MCP App 监控服务
# （支持 Claude Desktop、Cursor、VS Code、Claude Code、Codex Desktop、WorkBuddy、CodeBuddy，绝不覆盖原有 MCP 配置）
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-mcp
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-mcp --mcp-client claude-desktop,cursor,vscode,codex,workbuddy

# 精准移除各桌面客户端中的 agent-dispatch MCP 条目
npx -y --allow-git=all github:bytemvp/agent-dispatch --remove-mcp

# 仅安装到指定 Agent（支持逗号分隔或 all）
npx -y --allow-git=all github:bytemvp/agent-dispatch --agent claude,codex
npx -y --allow-git=all github:bytemvp/agent-dispatch --agent all

# 查看本机探测到的宿主 Agent 目录
npx -y --allow-git=all github:bytemvp/agent-dispatch --list-agents

# 全局安装并同时启用默认触发规则（安全写入独立规则文件或 AGENTS.md / CLAUDE.md / copilot-instructions.md / QWEN.md 标记块）
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-rule

# 仅安装到当前项目的 .agents/skills/agent-dispatch（可搭配 --agent claude,cursor 等）
npx -y --allow-git=all github:bytemvp/agent-dispatch --project .

# 卸载 skill 与配套插件（加 --with-rule / --remove-rule 可精准清理规则块，不破坏原有配置）
npx -y --allow-git=all github:bytemvp/agent-dispatch --uninstall --with-rule
```

也可以直接发给任意正在使用的 Coding Agent 让它自动安装：

```text
帮我安装 agent-dispatch skill：运行 `npx -y --allow-git=all github:bytemvp/agent-dispatch`，完成后告诉我安装到了哪些 Agent 目录以及本机检测到的可用 worker agent。
```

> 说明：
> - 通过 `npx` 运行时会自动采用复制模式（`copy-auto`）安装，避免软链指向临时 `_npx` 缓存目录导致断链，同时也兼容各平台（包括 Windows）的 Skill 扫描机制。
> - `--allow-git=all` 用于兼容 npm 12+ 默认禁用 git 依赖拉取的策略（旧版 npm 可直接运行 `npx -y github:bytemvp/agent-dispatch`）。

### 方式三：本地源码安装（适合二次开发）

```bash
node scripts/install.mjs
node scripts/install.mjs --uninstall
```

### 支持的宿主安装目标 (`--agent`)

| Target ID | 全局 Skill 目录 | 项目级 Skill 目录 (`--project`) | `--with-rule` 写入方式 |
| :--- | :--- | :--- | :--- |
| `agents`（始终包含） | `~/.agents/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | 标记块写入 `~/.agents/AGENTS.md` / `<ws>/AGENTS.md` |
| `claude` | `~/.claude/skills/agent-dispatch` | `<ws>/.claude/skills/agent-dispatch` | 标记块写入 `~/.claude/CLAUDE.md` / `<ws>/CLAUDE.md` |
| `codex` | `~/.codex/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | 标记块写入 `~/.codex/AGENTS.md` / `<ws>/AGENTS.md` |
| `antigravity` | `~/.gemini/config/skills/agent-dispatch`（同时自动安装插件 `~/.gemini/config/plugins/agent-dispatch`，可用 `--no-plugin` 跳过） | `<ws>/.agents/skills/agent-dispatch` | 独立文件 `~/.gemini/config/rules/agent-dispatch.md` / `<ws>/.agents/rules/agent-dispatch.md` |
| `opencode` | `~/.config/opencode/skills/agent-dispatch` | `<ws>/.opencode/skills/agent-dispatch` | 标记块写入 `~/.config/opencode/AGENTS.md` / `<ws>/AGENTS.md` |
| `pi` | `~/.pi/agent/skills/agent-dispatch` | `<ws>/.pi/skills/agent-dispatch` | 标记块写入 `~/.pi/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `omp` | `~/.omp/agent/skills/agent-dispatch` | `<ws>/.omp/skills/agent-dispatch` | 标记块写入 `~/.omp/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `copilot` | `~/.copilot/skills/agent-dispatch` | `<ws>/.github/skills/agent-dispatch` | 标记块写入 `~/.copilot/copilot-instructions.md` / `<ws>/.github/copilot-instructions.md` |
| `qwen` | `~/.qwen/skills/agent-dispatch` | `<ws>/.qwen/skills/agent-dispatch` | 标记块写入 `~/.qwen/QWEN.md` / `<ws>/QWEN.md` |
| `cursor` | `~/.cursor/skills/agent-dispatch` | `<ws>/.cursor/skills/agent-dispatch` | 项目级独立文件 `<ws>/.cursor/rules/agent-dispatch.mdc` |
| `workbuddy` | `~/.workbuddy-ai/skills/agent-dispatch` | `<ws>/.workbuddy/skills/agent-dispatch` | 标记块写入 `~/.workbuddy-ai/AGENTS.md` / `<ws>/AGENTS.md` |
| `codebuddy` | `~/.codebuddy/skills/agent-dispatch` | `<ws>/.codebuddy/skills/agent-dispatch` | 标记块写入 `~/.codebuddy/AGENTS.md` / `<ws>/AGENTS.md` |

## 支持的内置 Worker Agent

| ID | CLI | 无头执行与权限策略 | 会话续传 (`--resume-run`) | 验证状态 |
| :--- | :--- | :--- | :--- | :--- |
| `pi` | `pi` | `-p --mode json --approve --exclude-tools ask_question` | 固定 `--session-id <uuid>` | 本地已验证 |
| `omp` | `omp` | `-p --mode json --no-pty --auto-approve @<promptFile>`（支持 `--approval-mode yolo`） | 固定 `--session-id <uuid>` | 本地已验证 |
| `codex` | `codex` | `exec -s workspace-write --json`（支持 `danger-full-access`） | `exec resume <threadId>` | 本地已验证 |
| `claude` | `claude` | `-p --output-format stream-json --verbose --permission-mode acceptEdits` | `-p --resume <sessionId>` | 按官方 CLI 规范实现 |
| `opencode` | `opencode` | `run --format json -f <promptFile>` | `run --session <sessionId>` | 按官方 CLI 规范实现 |
| `agy` | `agy` | `--output-format stream-json --disable-slash-commands --mode auto -p <prompt>`（支持 `--dangerously-skip-permissions`） | `--resume <sessionId> -p <prompt>` | 本地已验证 |
| `copilot` | `copilot` | `--output-format json --autopilot --allow-tool write -p <prompt>`（支持 `--yolo`、`--model`、`--agent`；超过 16k 字符时引用 `<promptFile>`） | `--resume <sessionId>` | 按官方 CLI 规范实现 |
| `qwen` | `qwen` | `--output-format stream-json --approval-mode auto-edit -p <prompt>`（支持 `--yolo`、`-m <model>`；超过 16k 字符时引用 `<promptFile>`） | `--resume <sessionId>` | 按官方 CLI 规范实现 |

> 验证说明：`pi`、`omp`、`codex`、`agy` 已在本地端到端验证；`claude`、`opencode`、`copilot`、`qwen` 按官方无头 CLI 规范实现，并通过单元测试与 Mock CLI 端到端测试。`copilot` 默认采用最小权限（`--allow-tool write`），如需执行 shell 命令可在 profile 中增加 `extraArgs: ["--allow-tool", "shell"]`。

### 模块化适配器结构

所有内置 Worker 适配器均按“一适配器一文件”拆分为零依赖 ESM 模块，位于 `skills/agent-dispatch/scripts/adapters/`（`pi.mjs`、`omp.mjs`、`codex.mjs`、`claude.mjs`、`opencode.mjs`、`agy.mjs`、`copilot.mjs`、`qwen.mjs`、`custom.mjs`），通过 [index.mjs](skills/agent-dispatch/scripts/adapters/index.mjs) 统一注册，公共解析逻辑放在 [shared.mjs](skills/agent-dispatch/scripts/adapters/shared.mjs)。扩展新 CLI 时只需新增单个适配器文件并在 `index.mjs` 注册即可。完整参数与 Windows 兼容细节见 [adapters.md](skills/agent-dispatch/references/adapters.md)。

## 多任务并行委派（`run-batch`）

面对可以拆分为多个独立模块的大任务（例如后端 + 前端 + 测试，或多个独立功能块），`agent-dispatch` 支持**多 Agent 并行派发**：
- **支持混搭不同 Agent，也支持同一 Agent 多开**：例如 `backend → codex`、`frontend → claude`、`tests → pi`，或者同时并发启动 3 个 `codex` 实例（默认并发上限 `maxConcurrency: 3`）。
- **推荐分配 + 一键切换**：宿主先给出子任务拆分与推荐 Agent 分配，1 次选择即可按推荐启动、全切同一个 Agent 多开，或逐个子任务单独指定。
- **自动 worktree 隔离与冲突预检**：Git 仓库下每个并行子任务自动分配独立 detached worktree，且自动同步主工作区未提交改动（方便 Wave 1 → Wave 2 分波次衔接，不污染 Git 提交历史）；`batch-apply` 合并前会检测跨子任务文件重叠，无冲突一键合入、有冲突阻断交宿主合并；单个子任务失败只需对其 `runId` 局部 `--resume-run` 返工，已通过的子任务无需重跑。

```bash
# 按 manifest 并行执行多个子任务
node skills/agent-dispatch/scripts/dispatch.mjs run-batch --manifest batch.json

# 检查冲突并合并回主工作区，随后清理临时 worktree
node skills/agent-dispatch/scripts/dispatch.mjs batch-apply --batch-id <batchId>
node skills/agent-dispatch/scripts/dispatch.mjs batch-clean --batch-id <batchId>
```

## 实时进度可见性与可视化监控窗口

派发任务给外部 Agent 后，执行过程不再是黑盒。`agent-dispatch` 核心是**纯 Skill + 零依赖本地监控服务**，并额外为 Antigravity 提供可选的配套 MCP App 插件，三层共享同一套极简纯标签 UI（无杂乱 Emoji、完整思考流、合并工具卡片、Markdown 回复渲染、主从视图 ↔ 多列并行泳道切换、代码 Diff 预览与一键中止）：

| 使用宿主 | 监控窗口展示方式 | 注册 / 启用方式 |
| :--- | :--- | :--- |
| **Antigravity** | 对话内嵌无滚动条实时流（`watch_dispatch`）+ 右侧边栏 / 左侧全局面板（`open_dispatch_monitor`），点击文件直达编辑器 | 默认自动安装插件 `~/.gemini/config/plugins/agent-dispatch`（可用 `--no-plugin` 跳过） |
| **Claude Desktop / Cursor / VS Code** | 复用同一份标准 **MCP Apps (SEP-1865)** 服务端，支持在对话内直接渲染内嵌实时流卡片 | 安装时加 `--with-mcp` 安全合并进 `claude_desktop_config.json` / `mcp.json` |
| **Codex Desktop / Claude Code / WorkBuddy / CodeBuddy** | 注册标准 stdio MCP 服务端（支持内嵌的桌面端直接内嵌，纯终端自动平滑回退本地 Web 监控台） | 安装时加 `--with-mcp` 安全写入 `config.toml` / `.claude.json` / `mcp.json` |
| **ChatGPT（Streamable HTTP 连接器）** | `monitor.mjs` 内置标准 Streamable HTTP 端点 `http://127.0.0.1:47821/mcp`，可配合开发模式/隧道接入 | 运行 `dispatch.mjs ui` 即自动暴露 `/mcp` |
| **Herdr / Sheprd** | 自动拉起本地单实例服务（`127.0.0.1:47821`），并调用 `sheprd browser open --beside --no-focus` 在终端旁分栏打开 | 无需插件（纯 Skill 开箱即用） |
| **任意终端 / 其他桌面客户端** | 自动拉起单实例本地 HTTP+SSE Web 监控台并单标签复用打开（空闲自动退出） | 无需插件（纯 Skill 开箱即用） |

核心机制与常用命令：
- **统一结构化事件流 (`events.jsonl`)**：`dispatch.mjs run` / `run-batch` 实时解析并自动合并高频思考增量，完整保留思考过程、工具起止与入参/输出、文件变更与耗时，同时保持 `stderr` 实时流与 `stdout` 纯净 JSON 100% 兼容。
- **独立监控、MCP 与进程控制命令**：
  ```bash
  # 手动启动/打开本地 Web 监控台（同时在 /mcp 提供 Streamable HTTP 端点；不弹窗可加 --no-open）
  node skills/agent-dispatch/scripts/dispatch.mjs ui

  # 以标准 stdio 模式启动通用 MCP App 服务端（供任意桌面客户端接入）
  node skills/agent-dispatch/scripts/dispatch.mjs mcp

  # 查看指定 run 的结构化事件流
  node skills/agent-dispatch/scripts/dispatch.mjs events --run-id <runId>

  # 干净中止正在执行的单个任务或并行批次
  node skills/agent-dispatch/scripts/dispatch.mjs abort --run-id <runId>
  node skills/agent-dispatch/scripts/dispatch.mjs abort --batch-id <batchId>

  # 派发时按需控制监控窗口行为（--no-open-ui 仅后台启动服务不弹窗；--no-ui 完全关闭）
  node skills/agent-dispatch/scripts/dispatch.mjs run --agent codex --cwd . --prompt-file brief.md --no-open-ui
  ```
- **操作轨迹回放**：所有步骤会实时写入 `artifacts.progressLog` 与 `artifacts.eventsLog`，并在返回 JSON 中附带结构化 `activityLog`，交付总结时一并呈现外部 Agent 的关键操作轨迹。

## 自定义配置与模型档位

可在全局 `~/.agents/agent-dispatch.json` 或项目级 `<workspace>/.agents/agent-dispatch.json` 配置模型预设（`profiles`）和自定义 CLI（`customAgents`），它们会直接扁平出现在同一个选择列表中。运行时产物默认存放在系统临时目录 `agent-dispatch/runs`（可通过环境变量 `AGENT_DISPATCH_RUN_DIR` 覆盖）。详细字段见 [config-schema.md](skills/agent-dispatch/references/config-schema.md)。

示例（`~/.agents/agent-dispatch.json`）：

```json
{
  "defaults": {
    "maxAutoFixRounds": 2,
    "permissionMode": "workspace-write",
    "isolation": "workspace",
    "timeoutSeconds": 900,
    "ui": {
      "enabled": true,
      "autoOpen": true,
      "port": 47821,
      "idleTimeoutSeconds": 1800
    }
  },
  "profiles": {
    "codex-high": {
      "adapter": "codex",
      "label": "codex (high reasoning)",
      "extraArgs": ["-c", "model_reasoning_effort=\"high\""]
    },
    "pi-sonnet": {
      "adapter": "pi",
      "label": "pi (sonnet:high)",
      "model": "sonnet",
      "thinking": "high"
    },
    "agy-high": {
      "adapter": "agy",
      "label": "agy (high effort)",
      "effort": "high"
    },
    "copilot-shell": {
      "adapter": "copilot",
      "label": "copilot (write + shell)",
      "extraArgs": ["--allow-tool", "shell"]
    },
    "qwen-coder": {
      "adapter": "qwen",
      "label": "qwen (qwen3-coder-plus)",
      "model": "qwen3-coder-plus"
    }
  }
}
```

## 可选：全局 / 项目默认启用 Rule (`--with-rule`)

`agent-dispatch` 默认作为按需激活的 Skill（当你在提问中表达“出方案并让本地 agent 实施 / 弹出选择框 / 用 agent-dispatch”等意图时触发）。如果你希望**所有实质性编码任务**默认走这套流程，可在安装时加上 `--with-rule`：

```bash
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-rule
```

- 对有独立规则目录的宿主（Antigravity `rules/agent-dispatch.md`、Cursor `.cursor/rules/agent-dispatch.mdc`）会写入独立规则文件。
- 对共享指令文件（`AGENTS.md` / `CLAUDE.md` / `copilot-instructions.md` / `QWEN.md`）会用 `<!-- agent-dispatch:start -->` 与 `<!-- agent-dispatch:end -->` 标记块幂等追加；运行 `--remove-rule` 时仅精准移除标记块，不会改动你原有的任何规则内容。

## 仓库生态目录结构

`agent-dispatch` 以跨宿主通用的 `skills/agent-dispatch/` 为唯一核心源码（包含调度引擎、模块化适配器、本地 Web 监控台与通用 SEP-1865 MCP App 服务端），并在 `plugins/` 下按各宿主生态标准提供对应插件清单壳：

```text
skills/agent-dispatch/        # 核心 Skill + 调度器 + 本地 Web 监控台 + 通用 MCP App 服务端
plugins/
├── antigravity/              # Antigravity 原生插件（plugin.json + mcp_config.json + logo）
├── claude-code/              # Claude Code 官方插件包（.claude-plugin/plugin.json + .mcp.json）
├── cursor/                   # Cursor / Agent Plugins 1.0 插件包（.cursor-plugin/plugin.json + mcp.json）
└── herdr/                    # Herdr / Sheprd 原生 Luau Mod（mod.toml + icon.svg + main.luau）
```

> 可通过 `node scripts/install.mjs --export-plugin claude-code ./dist-claude-plugin`（或 `cursor` / `antigravity` / `herdr`）一键导出完全独立自包含的生态插件包（例如用于 `claude --plugin-dir` 或 Cursor 本地插件加载）。

## 测试

```bash
npm test
```

## 开源协议

MIT — 详见 [LICENSE](./LICENSE)。
