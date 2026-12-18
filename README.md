# agent-dispatch

English | [简体中文](./README.zh-CN.md)

A **universal, host-agnostic** coding agent dispatch **Skill** (with a built-in zero-dependency local Web Monitor and an optional **Antigravity native MCP App companion plugin**) for **Claude Code, Codex CLI, Antigravity, OpenCode, pi, omp, GitHub Copilot CLI, Qwen Code, Cursor, Herdr / Sheprd**, and any tool supporting Agent Skills.

Your **current host agent** acts as **Architect & Code Reviewer**—researching the codebase, drafting the implementation plan, reviewing diffs, and running independent verification—while dispatching actual coding to one or more **user-selected local coding CLIs** (`pi`, `omp`, `codex`, `claude`, `opencode`, `agy`, `copilot`, `qwen`, or custom CLI / model profiles)—either as a **single task** or as **parallel subtasks** (mixing different agents or fanning out multiple instances of the same agent in isolated Git worktrees)—with a bounded auto-rework loop when issues are found.

## Workflow

```text
User Request
   │
   ▼
[Phase 1] Host Agent researches codebase & drafts implementation plan
   │
   ▼
[Phase 2] dispatch.mjs detect scans local CLIs → prompt user to choose executor
   │
   ├─ "Adjust plan / hold off" ──▶ Revise plan
   ├─ "Implement directly with current agent" ──▶ Host agent edits directly
   └─ Pick a local CLI (e.g. pi / omp / codex / claude / opencode / agy / copilot / qwen / custom profile)
         │
         ▼
   [Phase 3] dispatch.mjs run dispatches headless task (git baseline / optional worktree)
         │
         ▼
   [Phase 4] Host Agent independently reviews diff & runs tests/build
         │
         ├─ Pass ──▶ (if worktree: apply + clean) ──▶ Final summary
         └─ Issues found
               │
               ├─ reworkRound < maxAutoFixRounds (default 2) ──▶ --resume-run with review feedback ──▶ back to Phase 4
               └─ Limit reached ──▶ Ask user (retry 1 round / switch agent / host takes over / stop)
```

## Quick Install

Prerequisites: **Node.js >= 20** and at least one local coding agent CLI (`pi`, `omp`, `codex`, `claude`, `opencode`, `agy`, `copilot`, `qwen`, or a custom CLI).

### Option 1: Install via `skills` CLI (Agent Skills ecosystem, Skill-only)

```bash
npx skills add bytemvp/agent-dispatch
```

> Note: The standalone Skill includes full multi-agent dispatch and the cross-host local Web Monitor. If you use **Antigravity** and also want the native inline / side-pane MCP App monitor plugin installed automatically, use **Option 2** below.

### Option 2: Built-in Multi-Agent Installer (Recommended — Skills + Antigravity Companion Plugin)

Running with no flags installs into the cross-agent standard directory (`~/.agents/skills/agent-dispatch`), syncs to every installed host agent directory detected on your machine (Claude Code, Codex, Antigravity, OpenCode, pi, omp, GitHub Copilot CLI, Qwen Code, Cursor), and automatically installs the optional Antigravity MCP App monitor plugin (`~/.gemini/config/plugins/agent-dispatch`) when Antigravity is detected. Re-running hot-updates in place:

```bash
# Auto-detect and install globally into all locally present agent directories (plus Antigravity plugin)
npx -y --allow-git=all github:bytemvp/agent-dispatch

# Skip installing the Antigravity MCP App companion plugin (Skill-only)
npx -y --allow-git=all github:bytemvp/agent-dispatch --no-plugin

# Also register the universal MCP App monitor server in detected desktop clients
# (Claude Desktop, Cursor, VS Code, Claude Code, Codex Desktop, WorkBuddy, CodeBuddy; safely merged without touching existing servers)
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-mcp
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-mcp --mcp-client claude-desktop,cursor,vscode,codex,workbuddy

# Cleanly remove only the agent-dispatch MCP entry from desktop client configs
npx -y --allow-git=all github:bytemvp/agent-dispatch --remove-mcp

# Install only for specific host agent(s) (comma-separated or "all")
npx -y --allow-git=all github:bytemvp/agent-dispatch --agent claude,codex
npx -y --allow-git=all github:bytemvp/agent-dispatch --agent all

# Inspect supported host targets and local detection status
npx -y --allow-git=all github:bytemvp/agent-dispatch --list-agents

# Install and enable the default always-on trigger rule
# (standalone rule file or managed fenced block in AGENTS.md / CLAUDE.md / copilot-instructions.md / QWEN.md)
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-rule

# Install into a single project (<cwd>/.agents/skills/agent-dispatch; combinable with --agent)
npx -y --allow-git=all github:bytemvp/agent-dispatch --project .

# Uninstall skill & plugin (add --with-rule / --remove-rule to cleanly strip managed rules without touching user content)
npx -y --allow-git=all github:bytemvp/agent-dispatch --uninstall --with-rule
```

You can also ask any coding agent directly in chat:

```text
Install the agent-dispatch skill by running `npx -y --allow-git=all github:bytemvp/agent-dispatch`, then tell me which agent directories it installed into and which local worker CLIs were detected.
```

> Notes:
> - Running via `npx` copies skill files directly (`copy-auto`) instead of creating symlinks into ephemeral `_npx` cache directories, ensuring reliable skill discovery across macOS, Linux, and Windows.
> - `--allow-git=all` ensures compatibility with npm 12+'s stricter git dependency policy (older npm versions can also run `npx -y github:bytemvp/agent-dispatch`).

### Option 3: Local Source Install (for development)

```bash
node scripts/install.mjs
node scripts/install.mjs --uninstall
```

### Supported Host Targets (`--agent`)

| Target ID | Global Skill Dir | Project Skill Dir (`--project`) | `--with-rule` Behavior |
| :--- | :--- | :--- | :--- |
| `agents` (always included) | `~/.agents/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | Managed block in `~/.agents/AGENTS.md` / `<ws>/AGENTS.md` |
| `claude` | `~/.claude/skills/agent-dispatch` | `<ws>/.claude/skills/agent-dispatch` | Managed block in `~/.claude/CLAUDE.md` / `<ws>/CLAUDE.md` |
| `codex` | `~/.codex/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | Managed block in `~/.codex/AGENTS.md` / `<ws>/AGENTS.md` |
| `antigravity` | `~/.gemini/config/skills/agent-dispatch` (also installs plugin `~/.gemini/config/plugins/agent-dispatch`; opt out via `--no-plugin`) | `<ws>/.agents/skills/agent-dispatch` | Standalone `~/.gemini/config/rules/agent-dispatch.md` / `<ws>/.agents/rules/agent-dispatch.md` |
| `opencode` | `~/.config/opencode/skills/agent-dispatch` | `<ws>/.opencode/skills/agent-dispatch` | Managed block in `~/.config/opencode/AGENTS.md` / `<ws>/AGENTS.md` |
| `pi` | `~/.pi/agent/skills/agent-dispatch` | `<ws>/.pi/skills/agent-dispatch` | Managed block in `~/.pi/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `omp` | `~/.omp/agent/skills/agent-dispatch` | `<ws>/.omp/skills/agent-dispatch` | Managed block in `~/.omp/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `copilot` | `~/.copilot/skills/agent-dispatch` | `<ws>/.github/skills/agent-dispatch` | Managed block in `~/.copilot/copilot-instructions.md` / `<ws>/.github/copilot-instructions.md` |
| `qwen` | `~/.qwen/skills/agent-dispatch` | `<ws>/.qwen/skills/agent-dispatch` | Managed block in `~/.qwen/QWEN.md` / `<ws>/QWEN.md` |
| `cursor` | `~/.cursor/skills/agent-dispatch` | `<ws>/.cursor/skills/agent-dispatch` | Project standalone `<ws>/.cursor/rules/agent-dispatch.mdc` |
| `workbuddy` | `~/.workbuddy-ai/skills/agent-dispatch` | `<ws>/.workbuddy/skills/agent-dispatch` | Managed block in `~/.workbuddy-ai/AGENTS.md` / `<ws>/AGENTS.md` |
| `codebuddy` | `~/.codebuddy/skills/agent-dispatch` | `<ws>/.codebuddy/skills/agent-dispatch` | Managed block in `~/.codebuddy/AGENTS.md` / `<ws>/AGENTS.md` |

## Built-in Worker Adapters

| ID | CLI | Headless Execution & Permissions | Session Resume (`--resume-run`) | Status |
| :--- | :--- | :--- | :--- | :--- |
| `pi` | `pi` | `-p --mode json --approve --exclude-tools ask_question` | Deterministic `--session-id <uuid>` | Verified locally |
| `omp` | `omp` | `-p --mode json --no-pty --auto-approve @<promptFile>` (supports `--approval-mode yolo`) | Deterministic `--session-id <uuid>` | Verified locally |
| `codex` | `codex` | `exec -s workspace-write --json` (supports `danger-full-access`) | `exec resume <threadId>` | Verified locally |
| `claude` | `claude` | `-p --output-format stream-json --verbose --permission-mode acceptEdits` | `-p --resume <sessionId>` | Implemented per official CLI spec |
| `opencode` | `opencode` | `run --format json -f <promptFile>` | `run --session <sessionId>` | Implemented per official CLI spec |
| `agy` | `agy` | `--output-format stream-json --disable-slash-commands --mode auto -p <prompt>` (supports `--dangerously-skip-permissions`) | `--resume <sessionId> -p <prompt>` | Verified locally |
| `copilot` | `copilot` | `--output-format json --autopilot --allow-tool write -p <prompt>` (supports `--yolo`, `--model`, `--agent`; >16k prompts reference `<promptFile>`) | `--resume <sessionId>` | Implemented per official CLI spec |
| `qwen` | `qwen` | `--output-format stream-json --approval-mode auto-edit -p <prompt>` (supports `--yolo`, `-m <model>`; >16k prompts reference `<promptFile>`) | `--resume <sessionId>` | Implemented per official CLI spec |

> Verification note: `pi`, `omp`, `codex`, and `agy` are verified locally end-to-end; `claude`, `opencode`, `copilot`, and `qwen` are implemented against their official headless CLI specs and covered by unit + mock-CLI tests. `copilot` defaults to least privilege (`--allow-tool write`); add `extraArgs: ["--allow-tool", "shell"]` to its profile if shell execution is required.

### Modular Adapter Layout

Each worker adapter lives in its own zero-dependency ESM module under `skills/agent-dispatch/scripts/adapters/` (`pi.mjs`, `omp.mjs`, `codex.mjs`, `claude.mjs`, `opencode.mjs`, `agy.mjs`, `copilot.mjs`, `qwen.mjs`, `custom.mjs`), wired through [index.mjs](skills/agent-dispatch/scripts/adapters/index.mjs) with shared parsing helpers in [shared.mjs](skills/agent-dispatch/scripts/adapters/shared.mjs). Adding a new built-in CLI only requires creating a single adapter file and registering it in `index.mjs`. See [adapters.md](skills/agent-dispatch/references/adapters.md) for full CLI flags and Windows shim notes.

## Parallel Multi-Agent Dispatch (`run-batch`)

For large tasks that split into multiple separable subtasks (e.g., backend + frontend + tests, or independent modules), `agent-dispatch` supports **parallel batch execution**:
- **Mix different agents OR fan out the same agent**: Assign `backend → codex`, `frontend → claude`, `tests → pi`, or launch 3 parallel instances of `codex` simultaneously (controlled by `maxConcurrency`, default `3`).
- **One-click assignment UX**: The host proposes a recommended subtask-to-agent assignment and lets you confirm in one step, switch all subtasks to the same agent, or customize each subtask individually.
- **Automatic Git worktree isolation & conflict preflight**: Each parallel subtask runs in its own detached Git worktree (automatically seeded with any uncommitted workspace edits so multi-wave tasks build cleanly on earlier waves without temporary commits). `batch-apply` checks for cross-task file overlaps before writing anything to your main workspace, and failed subtasks can be reworked individually via `run --resume-run <runId>`.

```bash
# Run multiple subtasks in parallel from a manifest
node skills/agent-dispatch/scripts/dispatch.mjs run-batch --manifest batch.json

# Merge verified non-conflicting worktree changes back to the workspace & clean up
node skills/agent-dispatch/scripts/dispatch.mjs batch-apply --batch-id <batchId>
node skills/agent-dispatch/scripts/dispatch.mjs batch-clean --batch-id <batchId>
```

## Live Progress Visibility & Visual Monitor

Dispatched workers never run as a black box. At its core, `agent-dispatch` is a **zero-dependency Skill with a built-in local Web Monitor**, paired with an optional **Antigravity MCP App companion plugin**. All hosts share the exact same clean, tag-based UI (no cluttered emojis, full thinking blocks, merged tool start/end cards, rendered Markdown replies, Master-Detail ↔ Multi-Column Parallel Swimlanes toggle, live Diff viewer, and 1-click Abort):

| Host Environment | Monitor Surface | Registration / Setup |
| :--- | :--- | :--- |
| **Antigravity** | Frameless inline conversation stream (`watch_dispatch`) + Side Pane & Global Sidebar (`open_dispatch_monitor`) with direct file opening | Auto-installed to `~/.gemini/config/plugins/agent-dispatch` (opt out via `--no-plugin`) |
| **Claude Desktop / Cursor / VS Code** | Native inline **MCP Apps (SEP-1865)** card powered by the exact same zero-dep MCP server | Pass `--with-mcp` to safely merge into `claude_desktop_config.json` / `mcp.json` |
| **Codex Desktop / Claude Code / WorkBuddy / CodeBuddy** | Standard stdio MCP server (renders inline where supported; falls back cleanly to local Web Monitor in TUI) | Pass `--with-mcp` to safely merge into `config.toml` / `.claude.json` / `mcp.json` |
| **ChatGPT (Streamable HTTP Connector)** | `monitor.mjs` exposes standard Streamable HTTP MCP endpoint at `http://127.0.0.1:47821/mcp` | Available automatically whenever `dispatch.mjs ui` is running |
| **Herdr / Sheprd** | Auto-starts singleton local server (`127.0.0.1:47821`) and opens in a split tab via `sheprd browser open --beside --no-focus` | No plugin needed (pure Skill) |
| **Any Terminal / Other Desktop Clients** | Auto-starts singleton local HTTP+SSE Web Monitor and reuses a single browser tab (auto-exits when idle) | No plugin needed (pure Skill) |

Key capabilities & CLI commands:
- **Unified structured event stream (`events.jsonl`)**: `dispatch.mjs run` / `run-batch` captures full untruncated thinking/reasoning (with automatic delta coalescing), paired tool inputs/outputs, file edits, and timings while keeping `stderr` live lines and `stdout` JSON 100% backwards-compatible.
- **Monitor, MCP & control CLI commands**:
  ```bash
  # Manually start/open the local Web Monitor (also serves Streamable HTTP MCP at /mcp; add --no-open for headless)
  node skills/agent-dispatch/scripts/dispatch.mjs ui

  # Start the universal stdio MCP App server directly (for any desktop MCP client)
  node skills/agent-dispatch/scripts/dispatch.mjs mcp

  # Inspect structured events for a run
  node skills/agent-dispatch/scripts/dispatch.mjs events --run-id <runId>

  # Cleanly abort an active single run or parallel batch
  node skills/agent-dispatch/scripts/dispatch.mjs abort --run-id <runId>
  node skills/agent-dispatch/scripts/dispatch.mjs abort --batch-id <batchId>

  # Control UI behavior per run (--no-open-ui starts server without opening browser; --no-ui disables it)
  node skills/agent-dispatch/scripts/dispatch.mjs run --agent codex --cwd . --prompt-file brief.md --no-open-ui
  ```
- **Execution trace**: Every step is recorded in `artifacts.progressLog` and `artifacts.eventsLog`, and returned in `activityLog` for auditable final summaries.

## Configuration & Model Profiles

Define reusable model presets (`profiles`) and custom CLIs (`customAgents`) in global `~/.agents/agent-dispatch.json` or project-level `<workspace>/.agents/agent-dispatch.json`. All configured entries appear flat alongside built-in agents in the selector. Run artifacts default to `<tmpdir>/agent-dispatch/runs` (override via `AGENT_DISPATCH_RUN_DIR`). See [config-schema.md](skills/agent-dispatch/references/config-schema.md) for the full reference.

Example (`~/.agents/agent-dispatch.json`):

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

## Optional: Always-On Trigger Rule (`--with-rule`)

By default, `agent-dispatch` activates on demand (e.g., when you ask to "plan and delegate implementation" or invoke `agent-dispatch`). To make non-trivial coding tasks follow this workflow automatically, pass `--with-rule`:

```bash
npx -y --allow-git=all github:bytemvp/agent-dispatch --with-rule
```

- Hosts with standalone rule directories (Antigravity `rules/agent-dispatch.md`, Cursor `.cursor/rules/agent-dispatch.mdc`) get dedicated rule files.
- Shared instruction files (`AGENTS.md`, `CLAUDE.md`, `copilot-instructions.md`, `QWEN.md`) receive an idempotent fenced block (`<!-- agent-dispatch:start -->` ... `<!-- agent-dispatch:end -->`). Running `--remove-rule` removes only that block without altering any of your existing instructions.

## Repository & Ecosystem Plugin Layout

`agent-dispatch` keeps its single source of truth inside `skills/agent-dispatch/` (core dispatcher, modular CLI adapters, local Web Monitor, and universal SEP-1865 MCP App server) and provides ecosystem-standard plugin wrappers under `plugins/`:

```text
skills/agent-dispatch/        # Core Skill + dispatcher + local Web Monitor + universal MCP App server
plugins/
├── antigravity/              # Antigravity plugin (plugin.json + mcp_config.json + logo)
├── claude-code/              # Claude Code plugin (.claude-plugin/plugin.json + .mcp.json)
├── cursor/                   # Cursor / Agent Plugins 1.0 (.cursor-plugin/plugin.json + mcp.json)
└── herdr/                    # Herdr / Sheprd native Luau mod (mod.toml + icon.svg + main.luau)
```

> Use `node scripts/install.mjs --export-plugin claude-code ./dist-claude-plugin` (or `cursor` / `antigravity` / `herdr`) to materialize a 100% standalone plugin bundle (e.g. for `claude --plugin-dir` or Cursor local plugin loading).

## Tests

```bash
npm test
```

## License

MIT — see [LICENSE](./LICENSE).
