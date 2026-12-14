# `agent-dispatch` Configuration Schema

`dispatch.mjs` loads and merges configuration in the following order (later sources override earlier ones):

1. Built-in defaults
2. Global config: `~/.agents/agent-dispatch.json`
3. Workspace config: `<workspace>/.agents/agent-dispatch.json`
4. Explicit CLI override: `--config <path>`

## Full Schema

```json
{
  "defaults": {
    "maxAutoFixRounds": 2,
    "permissionMode": "workspace-write",
    "isolation": "workspace",
    "parallelIsolation": "worktree",
    "maxConcurrency": 3,
    "timeoutSeconds": 900,
    "hideBuiltins": []
  },
  "profiles": {
    "codex-high": {
      "adapter": "codex",
      "label": "codex (o3 / high)",
      "description": "Codex with explicit model and high reasoning effort",
      "model": "gpt-5.4",
      "extraArgs": ["-c", "model_reasoning_effort=\"high\""]
    },
    "pi-sonnet": {
      "adapter": "pi",
      "label": "pi (sonnet:high)",
      "description": "pi with sonnet model and high thinking",
      "model": "sonnet",
      "thinking": "high"
    },
    "agy-high": {
      "adapter": "agy",
      "label": "agy (high effort)",
      "description": "Antigravity CLI with high reasoning effort",
      "effort": "high"
    }
  },
  "customAgents": [
    {
      "id": "my-cli",
      "label": "My Custom Agent",
      "description": "Custom headless coding agent",
      "command": "my-agent",
      "promptTransport": "stdin",
      "args": ["exec", "--cwd", "{cwd}"],
      "resumeArgs": ["resume", "{sessionId}", "--cwd", "{cwd}"],
      "sessionIdRegex": "session_id=([A-Za-z0-9_-]+)"
    }
  ]
}
```

## Field Reference

### `defaults`
- `maxAutoFixRounds` (`number`, default `2`): Maximum automatic review-and-rework rounds before asking the user how to proceed.
- `permissionMode` (`"workspace-write" | "danger-full-access"`, default `"workspace-write"`): Headless execution sandbox/approval mode.
- `isolation` (`"workspace" | "worktree"`, default `"workspace"`): Isolation mode for single-task `run`.
- `parallelIsolation` (`"worktree" | "workspace"`, default `"worktree"`): Isolation mode for parallel `run-batch` (automatically falls back to `"workspace"` outside Git repositories). Newly created worktrees automatically mirror uncommitted changes from the main workspace so multi-wave tasks can build on previous waves without temporary commits.
- `maxConcurrency` (`number`, default `3`): Maximum number of worker CLIs executed concurrently during `run-batch` (overridable via `--concurrency` or manifest `concurrency`).
- `timeoutSeconds` (`number`, default `900`): Hard timeout per worker invocation.
- `hideBuiltins` (`string[]`, default `[]`): Built-in agent IDs (`"pi"`, `"codex"`, `"claude"`, `"opencode"`, `"agy"`) to omit from the selector list.

### `profiles`
Map of `<profileId>` -> preset object. Each preset appears flat in the single-step executor selector whenever its base `adapter` command is installed on `PATH`. Set a profile value to `null` in a workspace config to remove a global profile.
- `adapter` (`"pi" | "codex" | "claude" | "opencode" | "agy"`, required)
- `label` (`string`, optional): Display label in the selector.
- `description` (`string`, optional): Helper description.
- `provider` (`string`, optional, `pi` only): Passed as `--provider`.
- `model` (`string`, optional): Passed via the adapter's model flag.
- `thinking` (`string`, optional, `pi` / `agy`): Passed as `--thinking` for `pi` (and falls back to `--effort` for `agy`).
- `effort` (`string`, optional, `agy` only): Passed as `--effort` (`none|low|medium|high|xhigh|max`).
- `agent` (`string`, optional, `agy` only): Passed as `--agent`.
- `permissionMode` (`string`, optional): Per-profile permission override.
- `extraArgs` (`string[]`, optional): Additional CLI flags appended cleanly.

### `customAgents`
Array of custom CLI definitions merged by `id`.
- `id` (`string`, required)
- `command` (`string`, required): Binary/script name on `PATH` or absolute path.
- `label`, `description` (`string`, optional)
- `promptTransport` (`"stdin" | "arg" | "file"`, default `"stdin"`): Controls whether the prompt text is piped via `stdin` (`"stdin"`) or passed only via template placeholders (`"arg"` / `"file"`).
- `args` (`string[]`, required): Initial run args; supports placeholders `{promptFile}`, `{prompt}`, `{sessionId}`, `{cwd}`, `{lastMessageFile}`.
- `resumeArgs` (`string[]`, optional): Args used when `--resume-run` is active and a `sessionId` was captured.
- `sessionIdRegex` (`string`, optional): Regex with 1 capture group to extract `sessionId` from raw stdout.

## `run-batch` Manifest Schema

Pass a JSON manifest to `dispatch.mjs run-batch --manifest <path>`:

```json
{
  "cwd": "/path/to/workspace",
  "concurrency": 3,
  "isolation": "worktree",
  "permissionMode": "workspace-write",
  "timeoutSeconds": 900,
  "tasks": [
    {
      "id": "backend",
      "agent": "codex",
      "promptFile": "./backend-brief.md"
    },
    {
      "id": "frontend",
      "agent": "claude",
      "promptFile": "./frontend-brief.md"
    },
    {
      "id": "tests",
      "agent": "codex",
      "promptFile": "./tests-brief.md",
      "timeoutSeconds": 600
    }
  ]
}
```

- `tasks[].id` (`string`, optional, defaults to `task-<n>`): Unique subtask identifier used in live progress prefixes (`[<id>/<agent> #1 mm:ss]`) and `batch-apply --tasks`.
- `tasks[].agent` (`string`, required): Built-in adapter ID, configured profile ID, or custom agent ID. Multiple tasks may share the same `agent` to fan out in parallel.
- `tasks[].promptFile` / `tasks[].prompt` (one required): Relative `promptFile` paths resolve against the manifest directory.
- `tasks[].permissionMode` / `tasks[].timeoutSeconds` (optional): Per-subtask overrides.
