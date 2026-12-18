# Live Monitor & MCP App

Dispatched workers never run as a black box. Every host shares the same zero-dependency monitor UI — streaming full untruncated thinking blocks (with automatic delta coalescing), merged tool call cards, Markdown replies, Master-Detail ↔ Parallel Swimlanes toggle, live code diffs, and 1-click Abort.

## Monitor Surfaces by Host

| Host Environment | Monitor Surface | Setup |
| :--- | :--- | :--- |
| **Antigravity** | Frameless inline stream (`watch_dispatch`) + Side Pane & Global Sidebar (`open_dispatch_monitor`) | Auto-installed to `~/.gemini/config/plugins/agent-dispatch` (opt out via `--no-plugin`) |
| **Claude Desktop / Cursor / VS Code** | Native inline **MCP Apps (SEP-1865)** card via the same zero-dep stdio MCP server | `npx @bytemvp/agent-dispatch install --mcp` |
| **Codex Desktop / Claude Code / WorkBuddy / CodeBuddy** | Standard stdio MCP server (renders inline where supported; falls back cleanly to local Web Monitor in TUI) | `npx @bytemvp/agent-dispatch install --mcp` |
| **ChatGPT (Streamable HTTP Connector)** | Standard Streamable HTTP MCP endpoint at `http://127.0.0.1:47821/mcp` | Served automatically whenever `ui` daemon is running |
| **Herdr / Sheprd** | Auto-starts singleton local server (`127.0.0.1:47821`) and opens in a split tab via `sheprd browser open --beside --no-focus`, plus optional native Luau panel mod | Auto-installed when Herdr is detected |
| **Any Terminal / Other Clients** | Auto-starts singleton local HTTP+SSE Web Monitor and reuses one browser tab (auto-exits when idle) | Built into the standalone Skill |

## CLI Commands

```bash
# Start or open the local Web Monitor (also exposes Streamable HTTP /mcp)
npx @bytemvp/agent-dispatch ui
npx @bytemvp/agent-dispatch ui --no-open --port 47821

# Run the universal stdio MCP App server directly
npx @bytemvp/agent-dispatch mcp

# Inspect structured events for a run
npx @bytemvp/agent-dispatch events --run-id <runId>

# Cleanly abort an active single run or parallel batch
npx @bytemvp/agent-dispatch abort --run-id <runId>
npx @bytemvp/agent-dispatch abort --batch-id <batchId>
```

Per-run UI controls when calling `dispatch.mjs run` / `run-batch`:
- `--no-open-ui`: start background monitor server without opening a browser tab (used when an inline MCP App card is rendered instead).
- `--no-ui` (or `AGENT_DISPATCH_NO_UI=1` / `CI=true`): disable monitor startup completely.

## Storage & Architecture

- **Run artifacts** default to `<tmpdir>/agent-dispatch/runs` (override via `AGENT_DISPATCH_RUN_DIR`).
- Each run writes `state.json`, `events.jsonl` (structured event stream), `round-N-progress.log`, `round-N-diff.patch`, and `control.json` (cooperative abort signal).
- The UI source lives cleanly split under `skills/agent-dispatch/scripts/ui/` (`shell.html`, `styles.css`, `app.js`) and is assembled in memory at runtime by `ui/render.mjs` with zero build step — serving both HTTP `/` and MCP App `ui://agent-dispatch/*.html` resources from the exact same output.
