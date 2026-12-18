# agent-dispatch

[English](./README.md) | 简体中文

一个**通用、跨宿主**的 Coding Agent 调度工作流 Skill（适用于 **Claude Code、Codex CLI、Antigravity、OpenCode、pi、omp、GitHub Copilot CLI、Qwen Code、Cursor** 等所有支持 Agent Skills 的工具）：由**当前宿主 Agent** 负责**调研代码、制定实施方案、Code Review 与独立验证**；到具体编码实施阶段时，支持**单任务委派**或**大任务拆分并行委派**（可不同子任务混搭不同 Agent，或同一 Agent 多开并行，各自运行在隔离的 Git worktree 中），并在 Review 发现问题时自动针对失败子任务返工闭环。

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

### 方式一：使用 `skills` CLI（标准 Agent Skills 生态）

```bash
npx skills add bytemvp/agent-dispatch
```

### 方式二：使用内置多 Agent 智能安装器（推荐，自动覆盖本机已安装的所有 Agent）

无参数运行时，安装器会自动安装到跨工具标准目录 `~/.agents/skills/agent-dispatch`，并同步安装到本机已探测到的 Agent 目录（Claude Code、Codex、Antigravity、OpenCode、pi、omp、GitHub Copilot CLI、Qwen Code、Cursor），同时输出本机可用的 Worker CLI 列表；重复运行即原地升级：

```bash
# 全局自动探测并安装到本机已有的所有 Agent 目录
npx -y --allow-git=all github:bytemvp/agent-dispatch

# 仅安装到指定 Agent（支持逗号分隔或 all）
npx -y --allow-git=all github:bytemvp/agent-dispatch --agent claude,codex
npx -y --allow-git=all github:bytemvp/agent-dispatch --agent all

# 查看本机探测到的宿主 Agent 目录
npx -y --allow-git=all github:bytemvp/agent-dispatch --list-agents

# 全局安装并同时启用默认触发规则（安全写入独立规则文件或 AGENTS.md / CLAUDE.md / copilot-instructions.md / QWEN.md 标记块）
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-rule

# 仅安装到当前项目的 .agents/skills/agent-dispatch（可搭配 --agent claude,cursor 等）
npx -y --allow-git=all github:bytemvp/agent-dispatch --project .

# 卸载 skill（加 --with-rule / --remove-rule 可精准清理规则块，不破坏原有配置）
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
| `antigravity` | `~/.gemini/config/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | 独立文件 `~/.gemini/config/rules/agent-dispatch.md` / `<ws>/.agents/rules/agent-dispatch.md` |
| `opencode` | `~/.config/opencode/skills/agent-dispatch` | `<ws>/.opencode/skills/agent-dispatch` | 标记块写入 `~/.config/opencode/AGENTS.md` / `<ws>/AGENTS.md` |
| `pi` | `~/.pi/agent/skills/agent-dispatch` | `<ws>/.pi/skills/agent-dispatch` | 标记块写入 `~/.pi/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `omp` | `~/.omp/agent/skills/agent-dispatch` | `<ws>/.omp/skills/agent-dispatch` | 标记块写入 `~/.omp/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `copilot` | `~/.copilot/skills/agent-dispatch` | `<ws>/.github/skills/agent-dispatch` | 标记块写入 `~/.copilot/copilot-instructions.md` / `<ws>/.github/copilot-instructions.md` |
| `qwen` | `~/.qwen/skills/agent-dispatch` | `<ws>/.qwen/skills/agent-dispatch` | 标记块写入 `~/.qwen/QWEN.md` / `<ws>/QWEN.md` |
| `cursor` | `~/.cursor/skills/agent-dispatch` | `<ws>/.cursor/skills/agent-dispatch` | 项目级独立文件 `<ws>/.cursor/rules/agent-dispatch.mdc` |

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

## 实时进度可见性

派发任务给外部 Agent 后，执行过程不再是黑盒：
- **终端 / 命令卡片实时流**：`dispatch.mjs run` 会实时解析各 Agent 的流式 JSON 事件（`codex` / `pi` / `omp` / `opencode` / `copilot` 的 JSONL 及 `claude` / `agy` / `qwen` 的 `stream-json`），将思考摘要、工具调用、命令执行、文件改动实时打印到 `stderr`（同时保持 `stdout` 为纯净 JSON，可通过 `--quiet` 关闭）。
- **宿主渐进增强播报**：当宿主支持后台任务超时唤醒或状态栏（如 `NotificationTimeoutSeconds`、`manage_task`、`update_focus`）时，会自动同步最新进度并播报阶段进展；普通终端宿主直接等待执行结束即可。
- **操作轨迹回放**：所有步骤会实时写入 `artifacts.progressLog`，并在返回 JSON 中附带结构化 `activityLog`，交付总结时一并呈现外部 Agent 的关键操作轨迹。

## 自定义配置与模型档位

可在全局 `~/.agents/agent-dispatch.json` 或项目级 `<workspace>/.agents/agent-dispatch.json` 配置模型预设（`profiles`）和自定义 CLI（`customAgents`），它们会直接扁平出现在同一个选择列表中。运行时产物默认存放在系统临时目录 `agent-dispatch/runs`（可通过环境变量 `AGENT_DISPATCH_RUN_DIR` 覆盖）。详细字段见 [config-schema.md](skills/agent-dispatch/references/config-schema.md)。

示例（`~/.agents/agent-dispatch.json`）：

```json
{
  "defaults": {
    "maxAutoFixRounds": 2,
    "permissionMode": "workspace-write",
    "isolation": "workspace",
    "timeoutSeconds": 900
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

## 测试

```bash
npm test
```

## 开源协议

MIT — 详见 [LICENSE](./LICENSE)。
