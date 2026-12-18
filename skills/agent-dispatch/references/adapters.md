# Built-in CLI Adapters & Windows Notes

## Adapter Matrix

| ID | CLI | Headless Execution | Session Resume | `workspace-write` | `danger-full-access` | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `pi` | `pi` | `-p --mode json --approve --exclude-tools ask_question -- @<promptFile> <instruction>` | Deterministic UUID via `--session-id <uuid>` on every round | Default (`--approve`) | Default (`--approve`) | Verified locally |
| `omp` | `omp` | `-p --mode json --no-pty --auto-approve @<promptFile> <instruction>` | Deterministic lowercase UUID via `--session-id <uuid>` on every round | `--auto-approve` | `--approval-mode yolo` | Verified locally |
| `codex` | `codex` | `exec -s workspace-write --json -o <lastMsg> --skip-git-repo-check -` (stdin) | `exec resume --json -o <lastMsg> --skip-git-repo-check <threadId> -` | `-s workspace-write` | `--dangerously-bypass-approvals-and-sandbox` | Verified locally |
| `claude` | `claude` | `-p --output-format stream-json --verbose` (stdin) | `-p --resume <sessionId> --output-format stream-json --verbose` (stdin) | `--permission-mode acceptEdits` | `--dangerously-skip-permissions` | Implemented per official CLI spec |
| `opencode` | `opencode` | `run --format json -f <promptFile> <instruction>` | `run --session <sessionId> --format json -f <promptFile> <instruction>` | CLI default | CLI default | Implemented per official CLI spec |
| `agy` | `agy` | `--output-format stream-json --disable-slash-commands -p <prompt>` | `--output-format stream-json --disable-slash-commands --resume <sessionId> -p <prompt>` | `--mode auto` | `--dangerously-skip-permissions` | Verified locally |
| `copilot` | `copilot` | `--output-format json --autopilot --allow-tool write -p <prompt>` (optional `--model`, `--agent`; prompts over 16k chars reference `<promptFile>`) | `--resume <sessionId>` | `--allow-tool write` | `--yolo` | Implemented per official CLI spec |
| `qwen` | `qwen` | `--output-format stream-json --approval-mode auto-edit -p <prompt>` (optional `-m <model>`; prompts over 16k chars reference `<promptFile>`) | `--resume <sessionId>` | `--approval-mode auto-edit` | `--yolo` | Implemented per official CLI spec |

### Verification Status & Least-Privilege Permissions

- **Verified locally**: `pi`, `omp`, `codex`, and `agy` were exercised end-to-end against locally installed CLIs (headless invocation, streaming progress parsing, and session resume).
- **Implemented per official CLI spec**: `claude`, `opencode`, `copilot`, and `qwen` are implemented from their published headless CLI flags and JSON/JSONL event schemas; their adapter behavior is covered by unit and mock-CLI tests, but not yet against locally installed binaries.
- **`copilot` least-privilege default**: `workspace-write` only grants `--allow-tool write`. If a task needs shell execution, add `"extraArgs": ["--allow-tool", "shell"]` to a Copilot profile (or use `permissionMode: "danger-full-access"` / `--yolo` for full access).
- **`qwen` permissions**: `workspace-write` uses `--approval-mode auto-edit`; `danger-full-access` uses `--yolo`.

## Live Progress Streaming

During `dispatch.mjs run`, JSONL / `stream-json` events emitted by each adapter (including `copilot` JSONL and `qwen` `stream-json`) are parsed incrementally line-by-line:
- Formatted single-line steps (`[<agent> #<round> mm:ss] 💭/🔧/✏️/💬 ...`) stream immediately to **`stderr`** (disable with `--quiet`) while **`stdout`** remains pure structured JSON.
- Every step is appended to `artifacts.progressLog` (`round-<n>-progress.log`) and summarized in the JSON output's `activityLog` array.
- If a worker produces no output for 15 seconds while thinking, a lightweight heartbeat line (`⏳ 正在思考/执行中...`) is emitted to `stderr` so the command card stays alive.

## Windows Shim Handling

`dispatch.mjs` scans `PATH` explicitly checking `.exe`, `.com`, `.cmd`, `.bat`, and `.ps1` (even when `.ps1` is absent from `PATHEXT`):

- **`.ps1` shims** (for example `pi.ps1`): executed via `pwsh` (falling back to `powershell.exe`) with `-NoProfile -ExecutionPolicy Bypass -File <path>` so argv and UTF-8 stdin pass cleanly without shell quoting loss.
- **`.cmd` / `.bat` wrappers** (for example npm's `codex.cmd`): executed via `cmd.exe /d /s /c` with explicit quoting and `windowsVerbatimArguments: true`, keeping all long/multiline prompt content on `stdin` or in `@promptFile`.

## Troubleshooting

- **Agent missing from `detect`**: verify the CLI works in your shell (`Get-Command <cli>` on Windows or `which <cli>` on macOS/Linux) or configure an absolute path via `customAgents`.
- **Auth or API key errors**: run the local CLI interactively once (or check its `auth` status) before dispatching headless runs.
- **Worktree mode in non-Git folder**: `--isolation worktree` requires a Git repository; use default `workspace` mode for non-Git directories.
