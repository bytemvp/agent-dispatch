# agy-dispatch

一个用于 **Antigravity / `agy` CLI** 的工作流 Skill：由 Antigravity 负责**调研代码、制定实施方案、Code Review 与独立验证**；到具体编码实施阶段时，通过原生选择框（`ask_question`）让你从本机已安装的 Coding Agent（`pi`、`codex`、`claude`、`opencode`、`agy` 或自定义 CLI/预设档位）中选择执行者，并在 Review 发现问题时自动返工闭环。

## 核心工作流

```text
用户提需求
   │
   ▼
[Phase 1] Antigravity 调研代码 & 输出方案
   │
   ▼
[Phase 2] dispatch.mjs detect 探测本机可用 Agent → 弹出 ask_question 选择框
   │
   ├─ 选择「调整方案 / 暂不执行」 ──▶ 修订方案
   ├─ 选择「Antigravity 直接实施」 ──▶ Antigravity 自行完成
   └─ 选择本地 Agent (如 pi / codex / codex-high / agy-high)
         │
         ▼
   [Phase 3] dispatch.mjs run 派发 headless 任务（记录 git 基线 / 可选 worktree）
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

前置依赖：Node.js >= 20，以及至少一个本地 coding agent CLI（例如 `pi`、`codex`、`claude`、`opencode`、`agy`）。

### 方式一：一句话让 Agent 自动安装（推荐，零手动操作）

直接复制下面任意一句话发给 Antigravity，Agent 会自动完成下载、安装/升级与本机可用 Coding Agent 检测：

```text
帮我安装 agy-dispatch skill：运行 `npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch`，完成后告诉我安装路径和本机检测到的可用 agent。
```

如果你希望所有实质性编码任务都默认启用这套流程（同时自动写入全局 `always_on` Rule），直接发送：

```text
帮我安装并全局启用 agy-dispatch skill：运行 `npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch --with-rule`，完成后告诉我安装路径和本机检测到的可用 agent。
```

### 方式二：终端一行命令安装（无需 `git clone`，重复运行即升级）

```bash
# 全局安装到 ~/.gemini/config/skills/agy-dispatch，并自动探测本机可用 agent（跨 npm 版本 & 无需 git）
npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch

# 全局安装并同时启用 always_on Rule（~/.gemini/config/rules/agy-dispatch.md）
npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch --with-rule

# 仅安装到当前项目的 .agents/skills/agy-dispatch
npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch --project .

# 卸载 skill（加 --with-rule 可一并卸载 Rule）
npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch --uninstall --with-rule
```

> 说明：
> - 通过 `npx` 运行时会自动采用复制模式（`copy-auto`）安装，避免软链指向临时 `_npx` 缓存目录导致断链；再次运行同一命令会自动原地升级。
> - 如需更短的命令，也可使用 `npx -y --allow-git=all github:bytemvp/agy-dispatch`（npm 12+ 默认禁用 git 拉取时需要 `--allow-git=all`）。

### 方式三：本地源码链接安装（适合二次开发）

```bash
# 链接到 ~/.gemini/config/skills/agy-dispatch（Windows 使用目录联接 junction，POSIX 使用软链）
node scripts/install.mjs

# 卸载全局链接
node scripts/install.mjs --uninstall
```

## 支持的内置 Agent

| ID | CLI | 无头执行与权限策略 | 会话续传 (`--resume-run`) |
| :--- | :--- | :--- | :--- |
| `pi` | `pi` | `-p --mode json --approve --exclude-tools ask_question` | 固定 `--session-id <uuid>` |
| `codex` | `codex` | `exec -s workspace-write --json`（支持 `danger-full-access`） | `exec resume <threadId>` |
| `claude` | `claude` | `-p --output-format json --permission-mode acceptEdits` | `-p --resume <sessionId>` |
| `opencode` | `opencode` | `run --format json -f <promptFile>` | `run --session <sessionId>` |
| `agy` | `agy` | `-p --output-format json --disable-slash-commands --mode auto`（支持 `--dangerously-skip-permissions`） | `-p --resume <sessionId>` |

## 自定义配置与模型档位

可在全局 `~/.gemini/config/agy-dispatch.json` 或项目级 `<workspace>/.agents/agy-dispatch.json` 配置模型预设（`profiles`）和自定义 CLI（`customAgents`），它们会直接扁平出现在同一个选择框中。详细字段见 [config-schema.md](skills/agy-dispatch/references/config-schema.md)。

示例（`~/.gemini/config/agy-dispatch.json`）：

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
    }
  }
}
```

## 可选：全局默认启用 Rule

`agy-dispatch` 默认作为按需激活的 Skill（当你在提问中表达“出方案并让本地 agent 实施 / 弹出选择框 / 用 agy-dispatch”等意图时触发）。如果你希望**所有实质性编码任务**默认走这套流程，可以直接在安装时加上 `--with-rule` 自动写入 `~/.gemini/config/rules/agy-dispatch.md`：

```bash
npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch --with-rule
```

写入的规则内容如下（如需移除可运行 `--remove-rule`）：

```markdown
---
trigger: always_on
---
For non-trivial code implementation tasks in a workspace (excluding pure Q&A, single-line quick fixes, or when the user explicitly asks you to edit directly), load and follow the `agy-dispatch` skill: design the plan first, detect local coding agents, prompt the user to select an executor via `ask_question`, dispatch implementation, and independently review & verify the result.
```

## 测试

```bash
npm test
```
