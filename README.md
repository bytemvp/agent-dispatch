# agent-worker

一个用于 **Antigravity / `agy` CLI** 的工作流 Skill：由 Antigravity 负责**调研代码、制定实施方案、Code Review 与独立验证**；到具体编码实施阶段时，通过原生选择框（`ask_question`）让你从本机已安装的 Coding Agent（`pi`、`codex`、`claude`、`opencode`、`gemini` 或自定义 CLI/预设档位）中选择执行者，并在 Review 发现问题时自动返工闭环。

## 核心工作流

```text
用户提需求
   │
   ▼
[Phase 1] Antigravity 调研代码 & 输出方案
   │
   ▼
[Phase 2] worker.mjs detect 探测本机可用 Agent → 弹出 ask_question 选择框
   │
   ├─ 选择「调整方案 / 暂不执行」 ──▶ 修订方案
   ├─ 选择「Antigravity 直接实施」 ──▶ Antigravity 自行完成
   └─ 选择本地 Agent (如 pi / codex / codex-high)
         │
         ▼
   [Phase 3] worker.mjs run 派发 headless 任务（记录 git 基线 / 可选 worktree）
         │
         ▼
   [Phase 4] Antigravity 审查 diff + 独立跑测试/构建
         │
         ├─ 通过 ──▶ (若使用 worktree 则 apply + clean) ──▶ 汇总交付
         └─ 未通过
               │
               ├─ 返工轮次 < maxAutoFixRounds (默认 2) ──▶ --resume-run 自动带 Review 意见返工 ──▶ 回到 Phase 4
               └─ 超过上限 ──▶ 弹窗让用户决定（继续修 / 换 agent / Antigravity 接管 / 保留现状）
```

## 快速安装

前置依赖：Node.js >= 20，以及至少一个本地 coding agent CLI（例如 `pi`、`codex`、`claude`、`opencode`、`gemini`）。

```bash
# 安装到 ~/.gemini/config/skills/agent-worker（Windows 使用目录联接 junction，POSIX 使用软链）
node scripts/install.mjs

# 探测本机可用的本地 agent
node skills/agent-worker/scripts/worker.mjs detect --cwd .
```

如需卸载全局链接：

```bash
node scripts/install.mjs --uninstall
```

## 支持的内置 Agent

| ID | CLI | 无头执行与权限策略 | 会话续传 (`--resume-run`) |
| :--- | :--- | :--- | :--- |
| `pi` | `pi` | `-p --mode json --approve --exclude-tools ask_question` | 固定 `--session-id <uuid>` |
| `codex` | `codex` | `exec -s workspace-write --json`（支持 `danger-full-access`） | `exec resume <threadId>` |
| `claude` | `claude` | `-p --output-format json --permission-mode acceptEdits` | `-p --resume <sessionId>` |
| `opencode` | `opencode` | `run --format json -f <promptFile>` | `run --session <sessionId>` |
| `gemini` | `gemini` | `--output-format json --approval-mode auto_edit` | `--resume <sessionId>` |

## 自定义配置与模型档位

可在全局 `~/.gemini/config/agent-worker.json` 或项目级 `<workspace>/.agents/agent-worker.json` 配置模型预设（`profiles`）和自定义 CLI（`customAgents`），它们会直接扁平出现在同一个选择框中。详细字段见 [config-schema.md](skills/agent-worker/references/config-schema.md)。

示例（`~/.gemini/config/agent-worker.json`）：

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
    }
  }
}
```

## 可选：全局默认启用 Rule

`agent-worker` 默认作为按需激活的 Skill（当你在提问中表达“出方案并让本地 agent 实施 / 弹出选择框 / 用 agent-worker”等意图时触发）。如果你以后希望**所有实质性编码任务**默认走这套流程，可在 `~/.gemini/config/rules/agent-worker.md` 写入以下规则：

```markdown
---
trigger: always_on
---
For non-trivial code implementation tasks in a workspace (excluding pure Q&A, single-line quick fixes, or when the user explicitly asks you to edit directly), load and follow the `agent-worker` skill: design the plan first, detect local coding agents, prompt the user to select an executor via `ask_question`, dispatch implementation, and independently review & verify the result.
```

## 测试

```bash
npm test
```
