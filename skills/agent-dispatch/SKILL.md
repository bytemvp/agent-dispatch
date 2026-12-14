---
name: agent-dispatch
description: >-
  Use when the user asks the current AI coding agent to design the implementation
  plan and review/verify the code while delegating actual coding to a user-selected
  local coding agent CLI (such as pi, codex, claude, opencode, agy, or custom CLI
  profiles). Triggers on requests like "出方案并让本地 agent 实施", "弹出选择框选本地
  coding agent", "plan and delegate implementation", or invoking agent-dispatch
  explicitly.
---

# agent-dispatch: Plan + Dispatch + Review

The **current host agent** acts as **Architect & Code Reviewer**; a user-selected local coding CLI executes the implementation.

Resolve `<skill-dir>` from the directory containing this `SKILL.md` file (for example, `.agents/skills/agent-dispatch` in the workspace or `~/.agents/skills/agent-dispatch` / your agent's global skills directory), so `<runner>` is `node "<skill-dir>/scripts/dispatch.mjs"`.

## Phase 1: Research & Plan

1. Inspect the relevant codebase files and understand existing patterns, build/test commands, and constraints.
2. If critical requirements are ambiguous, clarify them with the user before finalizing the plan.
3. Produce a concise, concrete implementation plan containing:
   - Goal and scope
   - Exact files to create/modify and planned changes
   - Verification commands (tests, typecheck, lint, build) and acceptance criteria
4. **Do NOT edit project source files yet.**

## Phase 2: Detect & Select Local Agent

1. Run detection against the target workspace using your terminal/command tool:
   ```bash
   node "<skill-dir>/scripts/dispatch.mjs" detect --cwd "<workspace>"
   ```
2. Parse the JSON output (`agents`, `defaults`, `isGitRepo`).
3. Present the concise plan to the user **and prompt the user to choose an executor** in the same turn (single-select):
   - **Host progressive enhancement**: If your host provides a native interactive picker/question tool (such as `ask_question` or `AskUserQuestion`), call it directly. Otherwise, display a clear numbered option list in chat and wait for the user's reply.
   - List every item in `agents` (built-ins, configured `profiles`, and `customAgents`). Format each option clearly, e.g. `"pi — pi coding assistant (id: pi)"` or `"codex-high — Codex High Reasoning (id: codex-high)"`. Prefix the first/best-fit available option with `(Recommended)`.
   - Append two fallback options:
     - `"由当前 Agent 直接实施（不委派外部 agent）"`
     - `"调整方案 / 暂不执行"`
4. Branch based on the user's answer:
   - If **"调整方案 / 暂不执行"**: stop and ask what to adjust in the plan.
   - If **"由当前 Agent 直接实施（不委派外部 agent）"**: implement the plan directly with your own tools, then verify and report.
   - Otherwise: map the chosen option back to its `id` and proceed to Phase 3.

## Phase 3: Dispatch Implementation (with Live Progress Visibility)

1. Write a self-contained implementation brief markdown file in a scratch/temp directory (never inside the target repo unless requested):
   - Include: goal, workspace path, exact files/symbols to edit, step-by-step plan, constraints/edge cases, and the exact verification commands the worker should run before finishing.
2. Launch the selected worker via your terminal/command tool:
   ```bash
   node "<skill-dir>/scripts/dispatch.mjs" run \
     --agent "<selected-id>" \
     --cwd "<workspace>" \
     --prompt-file "<brief-path>"
   ```
   - `dispatch.mjs run` streams live formatted progress lines (`[<agent> #<round> mm:ss] 💭/🔧/✏️/💬 ...`) to **`stderr`** by default while keeping **`stdout`** clean JSON.
   - Optional overrides (only if user requested or plan requires): `--isolation worktree` (git repos only) or `--permission danger-full-access`.
3. **Live Progress Relay (progressive enhancement for long runs)**:
   - If your host supports live status indicators or async command notifications (for example `update_focus`, `NotificationTimeoutSeconds: 25`, and `manage_task(Action: "status")`), set the initial status to `"Dispatching <selected-id> to implement changes"` and, whenever a periodic notification fires, inspect the latest `[<agent> #<round> ...]` lines from `stderr` once, update status, and output a brief 1–2 line progress update to the user (never busy-poll in a loop).
   - If your host runs shell commands synchronously without background notifications, simply let the command run to completion (users still see live `stderr` streaming in the terminal/tool pane).
4. Once the worker finishes, parse the `stdout` JSON output (`ok`, `runId`, `round`, `sessionId`, `execCwd`, `changedFiles`, `newUntrackedFiles`, `activityLog`, `activityTotalSteps`, `artifacts.progressLog`, `artifacts.diffFile`, `lastMessage`, `stderrPreview`).

## Phase 4: Independent Code Review & Verification

**Never rely solely on the worker's self-report.** Even when `ok: true`, always verify independently:

1. Review `activityLog` (or `artifacts.progressLog`) to see the exact operations the worker performed, then inspect `changedFiles`, `newUntrackedFiles`, and `preExistingDirtyFiles` (if `isolation` is `worktree`, inspect files under `execCwd`).
2. Read `artifacts.diffFile` and open modified/new files directly to review correctness, edge cases, style, security, and adherence to the plan.
3. Run the planned verification commands (tests, typecheck, build) yourself in `execCwd` and observe actual exit codes and output.

## Phase 5: Bounded Auto-Rework Loop

- Read `maxAutoFixRounds` from `detect.defaults.maxAutoFixRounds` (default `2`). Track `reworkRound` starting at `0`.
- **If Review passes and all verification commands pass**: proceed to Phase 6.
- **If blocking issues or verification failures remain**:
  1. If `reworkRound < maxAutoFixRounds`:
     - Increment `reworkRound`.
     - Write a structured Review Feedback markdown file listing: exact files & lines, root causes, actual failing command output, and a concrete fix checklist.
     - Resume the **same** worker run:
       ```bash
       node "<skill-dir>/scripts/dispatch.mjs" run \
         --agent "<selected-id>" \
         --cwd "<workspace>" \
         --resume-run "<runId>" \
         --prompt-file "<feedback-path>"
       ```
     - Return to **Phase 4**.
  2. If `reworkRound >= maxAutoFixRounds` and issues still remain:
     - Report the remaining issues and verification output concisely to the user, then prompt the user (using your host's native picker tool if available, or a numbered list in chat) with options:
       - `"继续让 <selected-id> 再修 1 轮"`
       - `"换一个本地 agent 来修复"` (then re-show available agents if chosen)
       - `"由当前 Agent 亲自修复收尾"`
       - `"停止并保留当前改动"`

## Phase 6: Finalize & Report

1. If `isolation === "worktree"`:
   - Apply verified changes back into `<workspace>`:
     ```bash
     node "<skill-dir>/scripts/dispatch.mjs" worktree-apply --run-id "<runId>"
     ```
   - Clean up the temporary worktree:
     ```bash
     node "<skill-dir>/scripts/dispatch.mjs" worktree-clean --run-id "<runId>"
     ```
   - Re-run a quick sanity check in `<workspace>` if needed after applying.
2. Provide a concise final summary citing:
   - Chosen agent, total rounds, modified/created files, and observed verification results
   - A compact **Worker Execution Trace** (distilled from `activityLog` / `artifacts.progressLog`) showing the key operations the external agent performed (commands run, files edited, major milestones) and linking `artifacts.progressLog` when helpful.

## References

- Configuration schema (`profiles`, `customAgents`, `defaults`): [references/config-schema.md](./references/config-schema.md)
- Built-in CLI adapter flags, permissions, and troubleshooting: [references/adapters.md](./references/adapters.md)
