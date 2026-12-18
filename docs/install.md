# Installation & CLI Reference

## Install Methods

### 1. Unified CLI (Recommended)

```bash
npx @bytemvp/agent-dispatch
```

Running with no arguments executes `install`:
- Copies `skills/agent-dispatch` into `~/.agents/skills/agent-dispatch` and every detected host agent skill directory (deduplicating `pi` and `omp` onto `~/.agents/skills` to avoid duplicate-skill collisions).
- Installs native plugins when their host is detected locally (Antigravity plugin and Herdr Luau mod).
- Runs worker CLI detection and prints a structured JSON summary.
- Re-running updates existing installations cleanly in place.

### 2. Alternative Sources

```bash
# Skill-only via Agent Skills CLI
npx skills add bytemvp/agent-dispatch

# Directly from GitHub (without npm registry)
npx -y --allow-git=all github:bytemvp/agent-dispatch

# From a local clone (development)
node scripts/cli.mjs install
```

You can also ask any coding agent in chat:

```text
Install agent-dispatch by running `npx @bytemvp/agent-dispatch`, then summarize which host directories were configured and which worker CLIs were detected.
```

---

## CLI Commands

```text
npx @bytemvp/agent-dispatch [command] [options]
```

### Setup Commands

| Command | Description |
| :--- | :--- |
| `install` *(default)* | Install skill + detected native plugins |
| `uninstall` | Remove installed skill + native plugins |
| `doctor` | Inspect installed hosts, plugins, MCP configs, rules, and available worker CLIs |
| `export <eco> <dir>` | Export a 100% standalone plugin bundle (`antigravity`, `claude-code`, `cursor`, `herdr`) |

### Runtime Pass-Through Commands

| Command | Description |
| :--- | :--- |
| `ui [--port <n>] [--no-open]` | Start/open the singleton local Web Monitor (also serves `/mcp`) |
| `mcp` | Run the universal stdio SEP-1865 MCP App server |
| `detect [--cwd <dir>]` | Output detected local worker CLIs and config defaults as JSON |
| `abort --run-id <id> \| --batch-id <id>` | Cleanly terminate an active worker or parallel batch |

### Install / Uninstall Options

| Option | Description |
| :--- | :--- |
| `--project [dir]` | Scope install/uninstall to a project directory (`.agents/skills/agent-dispatch`) |
| `--agent <list\|all>` | Target specific host agent(s), comma-separated (e.g. `--agent claude,codex`) |
| `--mcp [clients]` | Safely merge (or remove on `uninstall`) the stdio MCP server in desktop clients; optional client list (`claude-desktop`, `cursor`, `vscode`, `claude-code`, `codex`, `workbuddy`, `codebuddy`, `all`) |
| `--rule` | Add (or cleanly remove on `uninstall`) the always-on trigger rule |
| `--no-plugin` | Skip native plugins (Antigravity plugin / Herdr mod) |
| `--link` | Use symlink/junction instead of copying files (useful for local development) |
| `--force` | Overwrite an existing unmanaged target directory |
| `--target <dir>` | Install into a custom directory (cannot combine with `--project` or `--agent`) |
| `--no-detect` | Skip post-install worker CLI detection |

---

## Supported Host Targets (`--agent`)

| Target ID | Global Skill Dir | Project Skill Dir (`--project`) | `--rule` Behavior |
| :--- | :--- | :--- | :--- |
| `agents` *(always)* | `~/.agents/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | Managed block in `~/.agents/AGENTS.md` / `<ws>/AGENTS.md` |
| `claude` | `~/.claude/skills/agent-dispatch` | `<ws>/.claude/skills/agent-dispatch` | Managed block in `~/.claude/CLAUDE.md` / `<ws>/CLAUDE.md` |
| `codex` | `~/.codex/skills/agent-dispatch` | `<ws>/.agents/skills/agent-dispatch` | Managed block in `~/.codex/AGENTS.md` / `<ws>/AGENTS.md` |
| `antigravity` | `~/.gemini/config/skills/agent-dispatch` *(+ plugin `~/.gemini/config/plugins/agent-dispatch`)* | `<ws>/.agents/skills/agent-dispatch` | Standalone `~/.gemini/config/rules/agent-dispatch.md` / `<ws>/.agents/rules/agent-dispatch.md` |
| `opencode` | `~/.config/opencode/skills/agent-dispatch` | `<ws>/.opencode/skills/agent-dispatch` | Managed block in `~/.config/opencode/AGENTS.md` / `<ws>/AGENTS.md` |
| `pi` | Shared `~/.agents/skills/agent-dispatch` *(or `~/.pi/agent/skills/agent-dispatch` when targeted alone)* | `<ws>/.pi/skills/agent-dispatch` | Managed block in `~/.pi/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `omp` | Shared `~/.agents/skills/agent-dispatch` *(or `~/.omp/agent/skills/agent-dispatch` when targeted alone)* | `<ws>/.omp/skills/agent-dispatch` | Managed block in `~/.omp/agent/AGENTS.md` / `<ws>/AGENTS.md` |
| `copilot` | `~/.copilot/skills/agent-dispatch` | `<ws>/.github/skills/agent-dispatch` | Managed block in `~/.copilot/copilot-instructions.md` / `<ws>/.github/copilot-instructions.md` |
| `qwen` | `~/.qwen/skills/agent-dispatch` | `<ws>/.qwen/skills/agent-dispatch` | Managed block in `~/.qwen/QWEN.md` / `<ws>/QWEN.md` |
| `cursor` | `~/.cursor/skills/agent-dispatch` | `<ws>/.cursor/skills/agent-dispatch` | Project standalone `<ws>/.cursor/rules/agent-dispatch.mdc` |
| `workbuddy` | `~/.workbuddy-ai/skills/agent-dispatch` | `<ws>/.workbuddy/skills/agent-dispatch` | Managed block in `~/.workbuddy-ai/AGENTS.md` / `<ws>/AGENTS.md` |
| `codebuddy` | `~/.codebuddy/skills/agent-dispatch` | `<ws>/.codebuddy/skills/agent-dispatch` | Managed block in `~/.codebuddy/AGENTS.md` / `<ws>/AGENTS.md` |

Shared instruction files use idempotent fenced blocks (`<!-- agent-dispatch:start -->` ... `<!-- agent-dispatch:end -->`). Uninstalling with `--rule` strips only the managed block without touching user content.

---

## Ecosystem Plugin Bundles (`export`)

`skills/agent-dispatch/` is the single source of truth. Thin ecosystem manifests live under `plugins/`:

```text
plugins/
├── antigravity/   # Antigravity native plugin (plugin.json + mcp_config.json + logo)
├── claude-code/   # Claude Code plugin (.claude-plugin/plugin.json + .mcp.json)
├── cursor/        # Cursor / Agent Plugins 1.0 (.cursor-plugin/plugin.json + mcp.json)
└── herdr/         # Herdr / Sheprd native Luau mod (mod.toml + icon.svg + main.luau)
```

Export a self-contained bundle (e.g. for `claude --plugin-dir` or Cursor local plugin loading):

```bash
npx @bytemvp/agent-dispatch export claude-code ./dist-claude-plugin
npx @bytemvp/agent-dispatch export cursor ./dist-cursor-plugin
npx @bytemvp/agent-dispatch export antigravity ./dist-antigravity-plugin
npx @bytemvp/agent-dispatch export herdr ./dist-herdr-mod
```
