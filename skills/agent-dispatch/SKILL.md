---
name: agent-dispatch
description: >-
  Use when the user asks the current AI coding agent to design the implementation
  plan and review/verify the code while delegating actual coding to one or more
  user-selected local coding agent CLIs (such as pi, omp, codex, claude, opencode,
  agy, copilot, qwen, or custom CLI profiles) in single-task or parallel multi-subtask mode.
  Triggers on requests like "出方案并让本地 agent 实施", "弹出选择框选本地 coding
  agent", "拆分并行委派多个 agent", "plan and delegate implementation", or
  invoking agent-dispatch explicitly.
---

# agent-dispatch: Plan + Dispatch (Single or Parallel) + Review

The **current host agent** acts as **Architect & Code Reviewer**; one or more user-selected local coding CLIs execute the implementation.

Resolve `<skill-dir>` from the directory containing this `SKILL.md` file (for example, `.agents/skills/agent-dispatch` in the workspace or `~/.agents/skills/agent-dispatch` / your agent's global skills directory), so `<runner>` is `node "<skill-dir>/scripts/dispatch.mjs"`.

## Phase 1: Research, Plan & Scope Decomposition

1. Inspect the relevant codebase files and understand existing patterns, build/test commands, and constraints.
2. If critical requirements are ambiguous, clarify them with the user before finalizing the plan.
3. Decide whether the work fits **Single-Task Mode** or **Parallel Multi-Subtask Mode**:
   - Use **Single-Task Mode** when the change is cohesive, tightly coupled, or touches only a small set of overlapping files.
   - Use **Parallel Multi-Subtask Mode** when the task is large and naturally splits into 2+ substantial, separable subtasks with **clear, non-overlapping file ownership** (for example: backend API + frontend UI + test suite, or multiple independent modules).
   - If subtasks have ordering dependencies (e.g., shared types/schema first, then parallel feature modules), organize them into sequential **Waves** (Wave 1 → review & apply → Wave 2). Newly created worktrees automatically inherit uncommitted changes from the main workspace, so Wave 2 can build directly on Wave 1 without creating temporary Git commits.
4. Produce a concise, concrete implementation plan containing:
   - Goal and scope
   - Exact files to create/modify and planned changes (for Parallel Mode: table of subtasks with `taskId`, goal, owned files, and Wave number if multi-wave)
   - Verification commands (tests, typecheck, lint, build) and acceptance criteria
5. **Do NOT edit project source files yet.**

## Phase 2: Detect & Select Local Agent(s)

1. Run detection against the target workspace using your terminal/command tool:
   ```bash
   node "<skill-dir>/scripts/dispatch.mjs" detect --cwd "<workspace>"
   ```
2. Parse the JSON output (`agents`, `defaults`, `isGitRepo`).
3. Present the concise plan to the user **and prompt the user to choose executor(s)** in the same turn:
   - **Host progressive enhancement**: If your host provides a native interactive picker/question tool (such as `ask_question` or `AskUserQuestion`), call it directly. Otherwise, display a clear numbered option list in chat and wait for the user's reply.

### Path A: Single-Task Selection
- Present a single-select question listing every item in `agents` (built-ins, configured `profiles`, and `customAgents`), e.g. `"pi — pi coding assistant (id: pi)"` or `"codex-high — Codex High Reasoning (id: codex-high)"`. Prefix the best-fit available option with `(Recommended)`.
- Append two fallback options:
  - `"由当前 Agent 直接实施（不委派外部 agent）"`
  - `"调整方案 / 暂不执行"`

### Path B: Parallel Multi-Subtask Selection (Recommended Assignment + One-Click Switch)
- In the plan presented above the prompt, propose a concrete recommended agent assignment across the detected `agents` (either heterogeneous by strengths, e.g. `backend→codex, frontend→claude, tests→pi`, or multiple instances of the same strong agent, e.g. `t1→codex, t2→codex, t3→codex`).
- Prompt with **one** primary single-select question:
  1. `"(Recommended) 按推荐分配并行执行（例如 t1→<a1>, t2→<a2>, ...）"`
  2. `"全部子任务统一用同一个 Agent 多开并行（下一步选定 Agent）"`
  3. `"手动为每个子任务单独指定 Agent（支持混搭或多开）"`
  4. `"不拆分，合并为单个任务执行"`
  5. `"由当前 Agent 直接实施（不委派外部 agent）"`
  6. `"调整方案 / 暂不执行"`
- Follow-up based on choice:
  - If **#1**: proceed directly to Phase 3 (Parallel Batch).
  - If **#2**: ask one single-select question listing available `agents` to pick the shared agent for all parallel subtasks.
  - If **#3**: ask a single multi-question picker (one question per subtask listing available `agents`, or a single concise mapping prompt in text hosts like `t1:codex t2:claude t3:codex`) so the user assigns every subtask in one turn.
  - If **#4**: fall back to **Path A** (Single-Task Selection).
  - If **#5**: implement directly with your own tools, then verify and report.
  - If **#6**: stop and ask what to adjust in the plan.

## Phase 3: Dispatch Implementation (with Live Progress Visibility)

### Mode A: Single Task (`dispatch.mjs run`)
1. Write a self-contained implementation brief markdown file in a scratch/temp directory (never inside the target repo unless requested), including goal, workspace path, exact files/symbols, step-by-step plan, edge cases, and verification commands.
2. Launch the selected worker:
   ```bash
   node "<skill-dir>/scripts/dispatch.mjs" run \
     --agent "<selected-id>" \
     --cwd "<workspace>" \
     --prompt-file "<brief-path>"
   ```
   - Optional overrides (if requested or required): `--run-id "<preassigned-id>"`, `--isolation worktree`, `--permission danger-full-access`, or `--no-open-ui` / `--no-ui`.

### Mode B: Parallel Batch (`dispatch.mjs run-batch`)
1. Write one self-contained brief markdown file per subtask in a scratch/temp directory. Each brief **must explicitly state the subtask's owned files and forbid editing files owned by sibling subtasks** to prevent merge overlaps.
2. Write a JSON manifest file in the scratch/temp directory:
   ```json
   {
     "cwd": "<workspace>",
     "concurrency": 3,
     "isolation": "worktree",
     "tasks": [
       { "id": "backend", "agent": "codex", "promptFile": "./backend-brief.md" },
       { "id": "frontend", "agent": "claude", "promptFile": "./frontend-brief.md" },
       { "id": "tests", "agent": "codex", "promptFile": "./tests-brief.md" }
     ]
   }
   ```
   - Supports **different agents** and **multiple instances of the same agent** (differentiated by unique `id`).
   - In Git repos, `run-batch` defaults to `isolation: "worktree"`, giving every subtask its own detached worktree seeded with any current uncommitted workspace changes. Non-Git directories automatically fall back to `workspace` mode.
3. Launch the parallel batch with a single command:
   ```bash
   node "<skill-dir>/scripts/dispatch.mjs" run-batch --manifest "<manifest-path>"
   ```
   - Optional flags: `--batch-id "<preassigned-batch-id>"`, `--no-open-ui` / `--no-ui`.
   - `run-batch` streams live tagged progress lines (`[<taskId>/<agent> #<round> mm:ss] ...` and `[batch mm:ss] ✅/❌ ...`) to **`stderr`** while keeping **`stdout`** clean JSON, and persists rich structured events to `events.jsonl`.

### Live Progress Visibility (Universal MCP App + Local Web Monitor)
- **MCP App-Capable Desktop Hosts (Antigravity, Claude Desktop, Cursor, VS Code, Codex Desktop, WorkBuddy, ChatGPT)**: If the `agent-dispatch` MCP App tools (`watch_dispatch` / `open_dispatch_monitor`) are available in your host:
  1. Generate a unique `<runId>` (e.g. `run-<timestamp>`) or `<batchId>` (e.g. `batch-<timestamp>`) upfront and pass `--run-id "<runId>" --no-open-ui` (or `--batch-id "<batchId>" --no-open-ui`) when launching `dispatch.mjs` asynchronously (`WaitMsBeforeAsync: 500`, `NotificationTimeoutSeconds: 30`).
  2. In the **same turn**, immediately call `watch_dispatch({ runId })` (or `watch_dispatch({ batchId })`) so a live inline monitor streams directly in the conversation from second 0 (full thinking blocks, merged tool cards, file changes, and abort controls; full dashboard available via `open_dispatch_monitor`).
- **Cross-Host Local Web Monitor**: When MCP App tools are not registered (pure terminals, CLI hosts, Herdr/Sheprd), `dispatch.mjs` automatically starts a singleton zero-dependency local HTTP+SSE monitor (`http://127.0.0.1:47821`, also exposing Streamable HTTP `/mcp`) and opens it cleanly (using `sheprd browser open --beside --no-focus` inside Herdr, reusing any existing connected browser tab without popping duplicates). Users can also run `dispatch.mjs ui`, `dispatch.mjs mcp`, or `dispatch.mjs abort --run-id <id>` manually.
- **Host Status Relay**: If your host supports live status indicators or async command notifications (`update_focus`, `NotificationTimeoutSeconds`, `manage_task`), set initial status to `"Dispatching <agent or batch>"` and, on periodic wakeups, inspect the latest `stderr` lines once and post a brief 1–2 line summary (never busy-poll in a loop).

## Phase 4: Independent Code Review & Verification

**Never rely solely on any worker's self-report.** Even when `ok: true`, always verify independently:

1. **Single task**: inspect `activityLog` / `artifacts.progressLog`, `changedFiles`, `newUntrackedFiles`, `artifacts.diffFile`, modified files under `execCwd`, and run planned verification commands in `execCwd`.
2. **Parallel batch**:
   - Inspect `summary`, `overlappingFiles`, and each entry in `tasks` (`ok`, `taskId`, `agentId`, `runId`, `execCwd`, `changedFiles`, `newUntrackedFiles`, `artifacts.diffFile`, `activityLog`).
   - Review every subtask's `artifacts.diffFile` and modified files in its `execCwd` (worktree) and run targeted unit checks per subtask as appropriate.
   - Note: full cross-module integration tests should be run in `<workspace>` right after `batch-apply` in Phase 6 (before `batch-clean`).

## Phase 5: Bounded Auto-Rework Loop (Targeted Subtask Rework)

- Read `maxAutoFixRounds` from `detect.defaults.maxAutoFixRounds` (default `2`). Track `reworkRound` starting at `0` (per subtask in parallel mode).
- **If Review passes and verification passes**: proceed to Phase 6.
- **If blocking issues or verification failures remain** (in parallel mode, rework **only** the failing subtask(s) — never re-run already passing subtasks):
  1. If `reworkRound < maxAutoFixRounds`:
     - Increment `reworkRound`.
     - Write a structured Review Feedback markdown file listing exact files & lines, root causes, actual failing command output, and a concrete fix checklist.
     - Resume that specific worker run:
       ```bash
       node "<skill-dir>/scripts/dispatch.mjs" run \
         --agent "<subtask-agent-id>" \
         --cwd "<workspace>" \
         --resume-run "<subtask-runId>" \
         --prompt-file "<feedback-path>"
       ```
     - Return to **Phase 4** for that subtask.
  2. If `reworkRound >= maxAutoFixRounds` and issues still remain:
     - Report the remaining issues concisely to the user, then prompt (using your host's native picker tool if available, or a numbered list in chat) with options:
       - `"继续让 <selected-id> 再修 1 轮"`
       - `"换一个本地 agent 来修复"`
       - `"由当前 Agent 亲自修复收尾"`
       - `"停止并保留当前改动"`

## Phase 6: Finalize, Merge & Report

1. **Single task (`isolation === "worktree"`)**:
   - Apply verified changes back into `<workspace>`:
     ```bash
     node "<skill-dir>/scripts/dispatch.mjs" worktree-apply --run-id "<runId>"
     ```
   - Clean up the temporary worktree:
     ```bash
     node "<skill-dir>/scripts/dispatch.mjs" worktree-clean --run-id "<runId>"
     ```
2. **Parallel batch (`isolation === "worktree"`)**:
   - Apply all passing subtasks back into `<workspace>` (runs automatic cross-task overlap & main-workspace conflict preflight before writing any file):
     ```bash
     node "<skill-dir>/scripts/dispatch.mjs" batch-apply --batch-id "<batchId>"
     ```
   - If `batch-apply` returns `ok: false` with `conflicts`:
     - Apply non-conflicting subtasks first via `--tasks <non-conflicting-ids>` if helpful, then inspect the conflicting `filePath` copies listed in `conflicts[].tasks` and merge them cleanly yourself in `<workspace>`.
   - Run full integrated verification commands (tests, typecheck, build) in `<workspace>` to confirm all merged subtasks work together.
   - Clean up all temporary worktrees:
     ```bash
     node "<skill-dir>/scripts/dispatch.mjs" batch-clean --batch-id "<batchId>"
     ```
   - If the plan has additional **Waves** (e.g., Wave 2 depending on Wave 1), proceed to the next Wave (its worktrees will automatically inherit Wave 1's merged uncommitted changes).
3. Provide a concise final summary citing:
   - Chosen agent(s) (per subtask if parallel), total rounds, modified/created files, and observed verification results
   - A compact **Worker Execution Trace** distilled from `activityLog` / `artifacts.progressLog` (linking `artifacts.progressLog` when helpful).

## References

- Configuration schema (`profiles`, `customAgents`, `defaults`, `run-batch` manifest): [references/config-schema.md](./references/config-schema.md)
- Built-in CLI adapter flags, permissions, and troubleshooting: [references/adapters.md](./references/adapters.md)
