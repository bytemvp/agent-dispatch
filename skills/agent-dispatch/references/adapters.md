# Built-in CLI Adapters & Windows Notes

## Adapter Matrix

| ID | CLI | Headless Execution | Session Resume | `workspace-write` | `danger-full-access` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `pi` | `pi` | `-p --mode json --approve --exclude-tools ask_question -- @<promptFile> <instruction>` | Deterministic UUID via `--session-id <uuid>` on every round | Default (`--approve`) | Default (`--approve`) |
| `codex` | `codex` | `exec -s workspace-write --json -o <lastMsg> --skip-git-repo-check -` (stdin) | `exec resume --json -o <lastMsg> --skip-git-repo-check <threadId> -` | `-s workspace-write` | `--dangerously-bypass-approvals-and-sandbox` |
| `claude` | `claude` | `-p --output-format stream-json --verbose` (stdin) | `-p --resume <sessionId> --output-format stream-json --verbose` (stdin) | `--permission-mode acceptEdits` | `--dangerously-skip-permissions` |
| `opencode` | `opencode` | `run --format json -f <promptFile> <instruction>` | `run --session <sessionId> --format json -f <promptFile> <instruction>` | CLI default | CLI default |
| `agy` | `agy` | `--output-format stream-json --disable-slash-commands -p <prompt>` | `--output-format stream-json --disable-slash-commands --resume <sessionId> -p <prompt>` | `--mode auto` | `--dangerously-skip-permissions` |

## Live Progress Streaming

During `dispatch.mjs run`, JSONL events emitted by each adapter are parsed incrementally line-by-line:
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
