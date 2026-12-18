# agent-dispatch

English | [简体中文](./README.zh-CN.md)

**Plan and review with your current AI coding agent; dispatch implementation to any local coding CLI.**

Works as a zero-dependency Agent Skill across **Claude Code, Codex, Antigravity, Cursor, OpenCode, pi, omp, Copilot CLI, Qwen Code, Herdr**, and more — with parallel Git worktrees, bounded auto-rework, a local Web Monitor, and a universal **MCP App** server.

## How It Works

```text
Request ─▶ [1] Host Agent researches codebase & writes plan
        ─▶ [2] Pick local worker CLI(s) (single task or parallel subtasks)
        ─▶ [3] Dispatch headless run(s) with live progress monitor & optional worktree
        ─▶ [4] Host Agent independently reviews diff & runs tests
               └─ Issues found? Auto-rework via --resume-run (up to 2 rounds)
```

## Quick Start

Requires **Node.js >= 20** and at least one local coding CLI.

```bash
npx @bytemvp/agent-dispatch
```

That single command installs the skill into `~/.agents/skills/agent-dispatch`, syncs to your detected host agents, and installs native plugins when detected (Antigravity / Herdr). Re-run anytime to update.

### Everyday Commands

```bash
npx @bytemvp/agent-dispatch doctor            # Check installed hosts, plugins, MCP & worker CLIs
npx @bytemvp/agent-dispatch install --mcp     # Also register MCP App monitor in desktop clients
npx @bytemvp/agent-dispatch install --rule    # Also enable always-on workflow trigger rule
npx @bytemvp/agent-dispatch ui                # Open the local Web Monitor (127.0.0.1:47821)
npx @bytemvp/agent-dispatch uninstall         # Cleanly remove skill & plugins (add --mcp / --rule)
```

> Prefer skill-only install via the Agent Skills CLI? Run `npx skills add bytemvp/agent-dispatch`.

## Key Features

- **Single or Parallel Multi-Agent Dispatch**: Delegate a focused task to one CLI, or fan out subtasks across mixed CLIs (or multiple instances of the same CLI) in isolated Git worktrees with conflict preflight and multi-wave seeding.
- **Independent Verification & Bounded Rework**: Your host agent never trusts worker self-reports — it inspects diffs, runs tests, and automatically resumes only failing subtasks with structured review feedback.
- **Zero-Black-Box Live Monitor**: Streams full thinking blocks, merged tool cards, live diffs, and 1-click Abort across Antigravity inline/side-pane, SEP-1865 MCP Apps (Claude Desktop / Cursor / VS Code), Streamable HTTP `/mcp`, Herdr split tabs, and a zero-dep local Web Monitor.
- **8 Built-in Workers + Custom Profiles**: `pi`, `omp`, `codex`, `claude`, `opencode`, `agy`, `copilot`, `qwen`, plus custom model presets and arbitrary CLIs.

## Configuration (Optional)

Add reusable model presets (`profiles`) or custom CLIs (`customAgents`) in `~/.agents/agent-dispatch.json` or `<workspace>/.agents/agent-dispatch.json`:

```json
{
  "defaults": { "maxAutoFixRounds": 2, "maxConcurrency": 3 },
  "profiles": {
    "codex-high": { "adapter": "codex", "label": "codex (high)", "extraArgs": ["-c", "model_reasoning_effort=\"high\""] },
    "pi-sonnet": { "adapter": "pi", "label": "pi (sonnet:high)", "model": "sonnet", "thinking": "high" }
  }
}
```

## Documentation

| Guide | Contents |
| :--- | :--- |
| [Installation & CLI](./docs/install.md) | All install options, 12 host targets, `--mcp`, `--rule`, `doctor`, and plugin `export` |
| [Live Monitor & MCP App](./docs/monitor.md) | Host monitor surfaces, Streamable HTTP `/mcp`, `events.jsonl`, and control commands |
| [Worker Adapters](./skills/agent-dispatch/references/adapters.md) | Built-in CLI flags, permissions, resume modes, and Windows shim notes |
| [Configuration Schema](./skills/agent-dispatch/references/config-schema.md) | Full `defaults`, `profiles`, `customAgents`, and `run-batch` manifest reference |

## Development

```bash
npm test
npm run doctor
```

## License

MIT — see [LICENSE](./LICENSE).
