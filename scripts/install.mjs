#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
export const SKILL_NAME = 'agent-dispatch';
const SOURCE_SKILL_DIR = path.join(REPO_ROOT, 'skills', SKILL_NAME);
export const SOURCE_ANTIGRAVITY_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'antigravity');
export const SOURCE_CLAUDE_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'claude-code');
export const SOURCE_CURSOR_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'cursor');
export const SOURCE_HERDR_MOD_DIR = path.join(REPO_ROOT, 'plugins', 'herdr');

export function getAntigravityPluginDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'plugins', SKILL_NAME);
}

export function getHerdrModDir(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const base = platform === 'darwin'
    ? ((samePath(path.resolve(homeDir), path.resolve(os.homedir())) ? env.XDG_CONFIG_HOME : (env !== process.env ? env.XDG_CONFIG_HOME : null)) || path.join(homeDir, '.config'))
    : getAppDataDir(homeDir, platform, env);
  return path.join(base, 'herdr', 'gpui-mods', SKILL_NAME);
}

export function detectHerdrInstalled(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const herdrConfigRoot = path.dirname(path.dirname(getHerdrModDir(homeDir, platform, env)));
  const isDefaultHome = samePath(path.resolve(homeDir), path.resolve(os.homedir()));
  const inHerdrEnv = (isDefaultHome || env !== process.env) && (env.HERDR_ENV === '1' || Boolean(env.HC_TERMINAL_ID));
  return fs.existsSync(herdrConfigRoot) || inHerdrEnv;
}

export const RULE_START_MARKER = '<!-- agent-dispatch:start -->';
export const RULE_END_MARKER = '<!-- agent-dispatch:end -->';

export const GENERIC_RULE_TEXT =
  'For non-trivial code implementation tasks in a workspace (excluding pure Q&A, single-line quick fixes, or when the user explicitly asks you to edit directly), load and follow the `agent-dispatch` skill: design the implementation plan first, detect local coding agents, prompt the user to select an executor, dispatch implementation, and independently review & verify the result.';

export const MANAGED_RULE_BLOCK = `${RULE_START_MARKER}
## agent-dispatch
${GENERIC_RULE_TEXT}
${RULE_END_MARKER}`;

export const ANTIGRAVITY_RULE_CONTENT = `---
trigger: always_on
---
${GENERIC_RULE_TEXT}
`;

export const CURSOR_RULE_CONTENT = `---
description: Plan, dispatch implementation to a user-selected local coding agent, and independently review & verify the result.
alwaysApply: true
---
${GENERIC_RULE_TEXT}
`;

export const AGENT_TARGETS = [
  {
    id: 'agents',
    label: 'Cross-Agent Standard (~/.agents)',
    alwaysInclude: true,
    detect: () => true,
    globalSkillDir: (homeDir) => path.join(homeDir, '.agents', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.agents', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.agents', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'claude',
    label: 'Claude Code (~/.claude)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.claude')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.claude', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.claude', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.claude', 'CLAUDE.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'CLAUDE.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'codex',
    label: 'Codex CLI (~/.codex)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.codex')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.codex', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.agents', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.codex', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'antigravity',
    label: 'Antigravity (~/.gemini/config)',
    alwaysInclude: false,
    detect: (homeDir) =>
      fs.existsSync(path.join(homeDir, '.gemini', 'config')) ||
      fs.existsSync(path.join(homeDir, '.gemini', 'antigravity')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.gemini', 'config', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.agents', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'file',
      path: path.join(homeDir, '.gemini', 'config', 'rules', `${SKILL_NAME}.md`),
      content: ANTIGRAVITY_RULE_CONTENT
    }),
    projectRule: (wsDir) => ({
      kind: 'file',
      path: path.join(wsDir, '.agents', 'rules', `${SKILL_NAME}.md`),
      content: ANTIGRAVITY_RULE_CONTENT
    })
  },
  {
    id: 'opencode',
    label: 'OpenCode (~/.config/opencode)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.config', 'opencode')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.config', 'opencode', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.opencode', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.config', 'opencode', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'pi',
    label: 'pi (~/.pi/agent)',
    alwaysInclude: false,
    sharesGlobalAgentsDir: true,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.pi')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.pi', 'agent', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.pi', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.pi', 'agent', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'omp',
    label: 'omp (~/.omp/agent)',
    alwaysInclude: false,
    sharesGlobalAgentsDir: true,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.omp')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.omp', 'agent', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.omp', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.omp', 'agent', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI (~/.copilot)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.copilot')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.copilot', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.github', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.copilot', 'copilot-instructions.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, '.github', 'copilot-instructions.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'qwen',
    label: 'Qwen Code (~/.qwen)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.qwen')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.qwen', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.qwen', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.qwen', 'QWEN.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'QWEN.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'cursor',
    label: 'Cursor (~/.cursor)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.cursor')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.cursor', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.cursor', 'skills', SKILL_NAME),
    globalRule: () => ({
      kind: 'unsupported',
      reason: 'Cursor global rules are managed in Cursor Settings UI; use --project --agent cursor for .cursor/rules/agent-dispatch.mdc'
    }),
    projectRule: (wsDir) => ({
      kind: 'file',
      path: path.join(wsDir, '.cursor', 'rules', `${SKILL_NAME}.mdc`),
      content: CURSOR_RULE_CONTENT
    })
  },
  {
    id: 'workbuddy',
    label: 'WorkBuddy (~/.workbuddy-ai)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.workbuddy-ai')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.workbuddy-ai', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.workbuddy', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.workbuddy-ai', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy (~/.codebuddy)',
    alwaysInclude: false,
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.codebuddy')),
    globalSkillDir: (homeDir) => path.join(homeDir, '.codebuddy', 'skills', SKILL_NAME),
    projectSkillDir: (wsDir) => path.join(wsDir, '.codebuddy', 'skills', SKILL_NAME),
    globalRule: (homeDir) => ({
      kind: 'block',
      path: path.join(homeDir, '.codebuddy', 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    }),
    projectRule: (wsDir) => ({
      kind: 'block',
      path: path.join(wsDir, 'AGENTS.md'),
      content: MANAGED_RULE_BLOCK
    })
  }
];

function getAppDataDir(homeDir, platform = process.platform, env = process.env) {
  const isDefaultHome = samePath(path.resolve(homeDir), path.resolve(os.homedir()));
  const useEnv = isDefaultHome || env !== process.env;
  if (platform === 'win32') {
    return (useEnv && env.APPDATA) || path.join(homeDir, 'AppData', 'Roaming');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support');
  }
  return (useEnv && env.XDG_CONFIG_HOME) || path.join(homeDir, '.config');
}

export const MCP_TOML_START_MARKER = '# agent-dispatch:mcp:start';
export const MCP_TOML_END_MARKER = '# agent-dispatch:mcp:end';

export const MCP_CLIENT_TARGETS = [
  {
    id: 'claude-desktop',
    label: 'Claude Desktop (MCP Apps)',
    kind: 'json',
    containerKey: 'mcpServers',
    includeType: false,
    configPath: (homeDir, platform, env) =>
      path.join(getAppDataDir(homeDir, platform, env), 'Claude', 'claude_desktop_config.json'),
    detect: (homeDir, platform, env) =>
      fs.existsSync(path.join(getAppDataDir(homeDir, platform, env), 'Claude'))
  },
  {
    id: 'cursor',
    label: 'Cursor (~/.cursor/mcp.json)',
    kind: 'json',
    containerKey: 'mcpServers',
    includeType: false,
    configPath: (homeDir) => path.join(homeDir, '.cursor', 'mcp.json'),
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.cursor'))
  },
  {
    id: 'vscode',
    label: 'VS Code (User/mcp.json)',
    kind: 'json',
    containerKey: 'servers',
    includeType: true,
    configPath: (homeDir, platform, env) =>
      path.join(getAppDataDir(homeDir, platform, env), 'Code', 'User', 'mcp.json'),
    detect: (homeDir, platform, env) =>
      fs.existsSync(path.join(getAppDataDir(homeDir, platform, env), 'Code', 'User'))
  },
  {
    id: 'claude-code',
    label: 'Claude Code (~/.claude.json)',
    kind: 'json',
    containerKey: 'mcpServers',
    includeType: false,
    configPath: (homeDir) => path.join(homeDir, '.claude.json'),
    detect: (homeDir) =>
      fs.existsSync(path.join(homeDir, '.claude')) || fs.existsSync(path.join(homeDir, '.claude.json'))
  },
  {
    id: 'codex',
    label: 'Codex Desktop / CLI (~/.codex/config.toml)',
    kind: 'toml',
    configPath: (homeDir) => path.join(homeDir, '.codex', 'config.toml'),
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.codex'))
  },
  {
    id: 'workbuddy',
    label: 'WorkBuddy (~/.workbuddy-ai/mcp.json)',
    kind: 'json',
    containerKey: 'mcpServers',
    includeType: false,
    configPath: (homeDir) => path.join(homeDir, '.workbuddy-ai', 'mcp.json'),
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.workbuddy-ai'))
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy (~/.codebuddy/mcp.json)',
    kind: 'json',
    containerKey: 'mcpServers',
    includeType: false,
    configPath: (homeDir) => path.join(homeDir, '.codebuddy', 'mcp.json'),
    detect: (homeDir) => fs.existsSync(path.join(homeDir, '.codebuddy'))
  }
];

const MCP_CLIENT_MAP = new Map(MCP_CLIENT_TARGETS.map((c) => [c.id, c]));
export const VALID_MCP_CLIENT_IDS = MCP_CLIENT_TARGETS.map((c) => c.id);

export function detectMcpClients({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  return MCP_CLIENT_TARGETS.filter((c) => c.detect(homeDir, platform, env)).map((c) => c.id);
}

function parseMcpClientList(rawList) {
  const tokens = [];
  for (const item of rawList) {
    for (const part of String(item).split(',')) {
      const id = part.trim().toLowerCase();
      if (id) tokens.push(id);
    }
  }
  if (tokens.includes('all')) return [...VALID_MCP_CLIENT_IDS];
  const unique = [];
  for (const id of tokens) {
    if (!MCP_CLIENT_MAP.has(id)) {
      throw new Error(`Unknown MCP client target "${id}". Valid values: all, ${VALID_MCP_CLIENT_IDS.join(', ')}`);
    }
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}

const AGENT_TARGET_MAP = new Map(AGENT_TARGETS.map((t) => [t.id, t]));
export const VALID_AGENT_IDS = AGENT_TARGETS.map((t) => t.id);

export function getDefaultTargetDir(homeDir = os.homedir()) {
  return AGENT_TARGET_MAP.get('agents').globalSkillDir(homeDir);
}

export function getWorkspaceTargetDir(workspaceDir = process.cwd()) {
  return AGENT_TARGET_MAP.get('agents').projectSkillDir(path.resolve(workspaceDir));
}

export function isEphemeralSourceDir(sourceDir = SOURCE_SKILL_DIR) {
  const normalized = path.resolve(sourceDir).replace(/\\/g, '/').toLowerCase();
  return normalized.includes('/_npx/') || normalized.includes('/node_modules/');
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function pathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function pathExistsOrSymlink(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function hasRuleInstalled(ruleSpec) {
  if (!ruleSpec || ruleSpec.kind === 'unsupported' || !ruleSpec.path) return false;
  if (!fs.existsSync(ruleSpec.path)) return false;
  if (ruleSpec.kind === 'file') return true;
  try {
    const text = fs.readFileSync(ruleSpec.path, 'utf8');
    return text.includes(RULE_START_MARKER) && text.includes(RULE_END_MARKER);
  } catch {
    return false;
  }
}

export function detectHostAgents(homeDir = os.homedir()) {
  return AGENT_TARGETS.filter((t) => t.alwaysInclude || t.detect(homeDir)).map((t) => t.id);
}

function parseAgentList(rawList) {
  const tokens = [];
  for (const item of rawList) {
    for (const part of String(item).split(',')) {
      const id = part.trim().toLowerCase();
      if (id) tokens.push(id);
    }
  }
  if (tokens.includes('all')) {
    return [...VALID_AGENT_IDS];
  }
  const unique = [];
  for (const id of tokens) {
    if (!AGENT_TARGET_MAP.has(id)) {
      throw new Error(`Unknown agent target "${id}". Valid values: all, ${VALID_AGENT_IDS.join(', ')}`);
    }
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}

export function resolveInstallPlan(opts, { homeDir = os.homedir() } = {}) {
  if (opts.target) {
    return {
      scope: 'custom',
      selectedAgents: ['custom'],
      skillTargets: [{ id: 'custom', agents: ['custom'], targetDir: opts.target }],
      ruleTargets: [
        {
          id: 'custom',
          agents: ['custom'],
          kind: 'block',
          rulePath: path.join(homeDir, '.agents', 'AGENTS.md'),
          content: MANAGED_RULE_BLOCK
        }
      ]
    };
  }

  const scope = opts.workspace ? 'workspace' : 'global';

  // Auto-discovery during uninstall keeps skillTargets and ruleTargets independent so
  // shared rule files (e.g., workspace AGENTS.md) never pull in unrelated skill directories.
  if (opts.uninstall && opts.agents.length === 0) {
    const skillByPath = new Map();
    const ruleByPath = new Map();
    const selectedSet = new Set();

    for (const def of AGENT_TARGETS) {
      const skillDir = scope === 'workspace' ? def.projectSkillDir(opts.workspace) : def.globalSkillDir(homeDir);
      if (pathExistsOrSymlink(skillDir)) {
        selectedSet.add(def.id);
        const sKey = pathKey(skillDir);
        if (!skillByPath.has(sKey)) {
          skillByPath.set(sKey, { id: def.id, agents: [def.id], targetDir: skillDir });
        } else {
          skillByPath.get(sKey).agents.push(def.id);
        }
      }

      if (opts.withRule || opts.removeRule) {
        const ruleSpec = scope === 'workspace' ? def.projectRule(opts.workspace) : def.globalRule(homeDir);
        if (hasRuleInstalled(ruleSpec)) {
          selectedSet.add(def.id);
          const rKey = pathKey(ruleSpec.path);
          if (!ruleByPath.has(rKey)) {
            ruleByPath.set(rKey, {
              id: def.id,
              agents: [def.id],
              kind: ruleSpec.kind,
              rulePath: ruleSpec.path,
              content: ruleSpec.content
            });
          } else {
            ruleByPath.get(rKey).agents.push(def.id);
          }
        }
      }
    }

    const defaultDef = AGENT_TARGET_MAP.get('agents');
    if (skillByPath.size === 0) {
      const defaultSkillDir = scope === 'workspace' ? defaultDef.projectSkillDir(opts.workspace) : defaultDef.globalSkillDir(homeDir);
      skillByPath.set(pathKey(defaultSkillDir), { id: 'agents', agents: ['agents'], targetDir: defaultSkillDir });
    }
    if ((opts.withRule || opts.removeRule) && ruleByPath.size === 0) {
      const defaultRule = scope === 'workspace' ? defaultDef.projectRule(opts.workspace) : defaultDef.globalRule(homeDir);
      ruleByPath.set(pathKey(defaultRule.path), {
        id: 'agents',
        agents: ['agents'],
        kind: defaultRule.kind,
        rulePath: defaultRule.path,
        content: defaultRule.content
      });
    }

    return {
      scope,
      selectedAgents: selectedSet.size > 0 ? Array.from(selectedSet) : ['agents'],
      skillTargets: Array.from(skillByPath.values()),
      ruleTargets: Array.from(ruleByPath.values())
    };
  }

  let selectedIds;
  if (opts.agents.length > 0) {
    selectedIds = parseAgentList(opts.agents);
  } else if (scope === 'workspace') {
    selectedIds = ['agents'];
  } else {
    selectedIds = detectHostAgents(homeDir);
  }

  // Deduplicate skill directories (e.g., project-level codex/antigravity share .agents/skills/agent-dispatch)
  const skillByPath = new Map();
  const ruleByPath = new Map();
  const unsupportedRules = [];

  const includesGlobalAgents = scope === 'global' && selectedIds.includes('agents');
  const sharedGlobalAgentsSkillDir = AGENT_TARGET_MAP.get('agents').globalSkillDir(homeDir);

  for (const id of selectedIds) {
    const def = AGENT_TARGET_MAP.get(id);
    const skillDir = scope === 'workspace'
      ? def.projectSkillDir(opts.workspace)
      : (includesGlobalAgents && def.sharesGlobalAgentsDir ? sharedGlobalAgentsSkillDir : def.globalSkillDir(homeDir));
    const sKey = pathKey(skillDir);
    if (!skillByPath.has(sKey)) {
      skillByPath.set(sKey, { id, agents: [id], targetDir: skillDir });
    } else {
      skillByPath.get(sKey).agents.push(id);
    }

    const ruleSpec = scope === 'workspace' ? def.projectRule(opts.workspace) : def.globalRule(homeDir);
    if (ruleSpec.kind === 'unsupported') {
      unsupportedRules.push({ id, agents: [id], kind: 'unsupported', reason: ruleSpec.reason });
    } else {
      const rKey = pathKey(ruleSpec.path);
      if (!ruleByPath.has(rKey)) {
        ruleByPath.set(rKey, {
          id,
          agents: [id],
          kind: ruleSpec.kind,
          rulePath: ruleSpec.path,
          content: ruleSpec.content
        });
      } else {
        ruleByPath.get(rKey).agents.push(id);
      }
    }
  }

  return {
    scope,
    selectedAgents: selectedIds,
    skillTargets: Array.from(skillByPath.values()),
    ruleTargets: [...Array.from(ruleByPath.values()), ...unsupportedRules]
  };
}

export function parseArgs(argv, { homeDir = os.homedir(), cwd = process.cwd(), platform = process.platform, env = process.env } = {}) {
  const opts = {
    target: null,
    workspace: null,
    agents: [],
    mcpClients: [],
    uninstall: false,
    copy: undefined,
    link: false,
    force: false,
    withRule: false,
    removeRule: false,
    withMcp: false,
    removeMcp: false,
    exportPlugin: null,
    plugin: true,
    detect: true,
    listAgents: false,
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--uninstall') {
      opts.uninstall = true;
    } else if (arg === '--copy') {
      opts.copy = true;
    } else if (arg === '--link') {
      opts.link = true;
      opts.copy = false;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--with-rule') {
      opts.withRule = true;
    } else if (arg === '--remove-rule') {
      opts.removeRule = true;
    } else if (arg === '--with-mcp') {
      opts.withMcp = true;
    } else if (arg === '--remove-mcp') {
      opts.removeMcp = true;
    } else if (arg === '--mcp-client' || arg === '--mcp-clients') {
      if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts.mcpClients.push(argv[i + 1]);
      i += 1;
    } else if (arg === '--no-plugin') {
      opts.plugin = false;
    } else if (arg === '--export-plugin') {
      const ecosystem = argv[i + 1];
      const outDir = argv[i + 2];
      if (!ecosystem || ecosystem.startsWith('-') || !outDir || outDir.startsWith('-')) {
        throw new Error('Usage: --export-plugin <antigravity|claude-code|cursor|herdr> <target-dir>');
      }
      opts.exportPlugin = { ecosystem: ecosystem.toLowerCase(), targetDir: path.resolve(cwd, outDir) };
      i += 2;
    } else if (arg === '--no-detect') {
      opts.detect = false;
    } else if (arg === '--list-agents') {
      opts.listAgents = true;
    } else if (arg === '--agent' || arg === '--agents') {
      if (!argv[i + 1] || argv[i + 1].startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts.agents.push(argv[i + 1]);
      i += 1;
    } else if (arg === '--workspace' || arg === '--project') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        opts.workspace = path.resolve(cwd, next);
        i += 1;
      } else {
        opts.workspace = path.resolve(cwd);
      }
    } else if (arg === '--target') {
      if (!argv[i + 1]) {
        throw new Error('Missing value for --target');
      }
      opts.target = path.resolve(cwd, argv[i + 1]);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.target && opts.workspace) {
    throw new Error('Cannot specify both --target and --workspace');
  }
  if (opts.target && opts.agents.length > 0) {
    throw new Error('Cannot specify both --target and --agent');
  }

  const plan = resolveInstallPlan(opts, { homeDir });
  const shouldManageAgPlugin =
    plan.scope === 'global' &&
    opts.plugin !== false &&
    (plan.selectedAgents.includes('antigravity') ||
      (opts.uninstall && opts.agents.length === 0 && pathExistsOrSymlink(getAntigravityPluginDir(homeDir))));
  const pluginTargets = [];
  if (shouldManageAgPlugin) {
    pluginTargets.push({ id: 'antigravity', targetDir: getAntigravityPluginDir(homeDir) });
  }
  const shouldManageHerdrMod =
    plan.scope === 'global' &&
    opts.plugin !== false &&
    opts.agents.length === 0 &&
    (detectHerdrInstalled(homeDir, platform, env) ||
      (opts.uninstall && pathExistsOrSymlink(getHerdrModDir(homeDir, platform, env))));
  if (shouldManageHerdrMod) {
    pluginTargets.push({ id: 'herdr', targetDir: getHerdrModDir(homeDir, platform, env) });
  }

  if (opts.mcpClients.length > 0 && !opts.removeMcp && !opts.uninstall) {
    opts.withMcp = true;
  }
  const selectedMcpClients = (opts.withMcp || opts.removeMcp)
    ? (opts.mcpClients.length > 0
        ? parseMcpClientList(opts.mcpClients)
        : detectMcpClients({ homeDir, platform, env }))
    : [];
  const mcpTargets = selectedMcpClients.map((id) => {
    const def = MCP_CLIENT_MAP.get(id);
    return {
      id: def.id,
      label: def.label,
      kind: def.kind,
      containerKey: def.containerKey || null,
      includeType: Boolean(def.includeType),
      configPath: def.configPath(homeDir, platform, env)
    };
  });

  return {
    ...opts,
    scope: plan.scope,
    selectedAgents: plan.selectedAgents,
    skillTargets: plan.skillTargets,
    ruleTargets: plan.ruleTargets,
    pluginTargets,
    selectedMcpClients,
    mcpTargets,
    target: plan.skillTargets[0]?.targetDir || null,
    detectCwd: opts.workspace || path.resolve(cwd)
  };
}

function isLinkToSource(targetPath, sourcePath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (!stat.isSymbolicLink()) return false;
    const resolvedTarget = fs.realpathSync(targetPath);
    const resolvedSource = fs.realpathSync(sourcePath);
    return samePath(resolvedTarget, resolvedSource);
  } catch {
    return false;
  }
}

function isManagedSkillTarget(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return true;
    return fs.existsSync(path.join(targetPath, 'SKILL.md'));
  } catch {
    return false;
  }
}

function removeExisting(targetPath) {
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    if (process.platform === 'win32') {
      fs.rmSync(targetPath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(targetPath);
    }
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

export function installSkill({
  sourceDir = SOURCE_SKILL_DIR,
  targetDir = getDefaultTargetDir(),
  copy,
  force = false,
  autoUpdate
} = {}) {
  if (!fs.existsSync(path.join(sourceDir, 'SKILL.md'))) {
    throw new Error(`Source skill not found at ${sourceDir}`);
  }

  const ephemeral = isEphemeralSourceDir(sourceDir);
  const useCopy = copy !== undefined ? copy : true;
  const allowAutoUpdate = autoUpdate !== undefined ? autoUpdate : useCopy;

  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  let existed = false;
  if (pathExistsOrSymlink(targetDir)) {
    existed = true;
    if (!useCopy && isLinkToSource(targetDir, sourceDir)) {
      return {
        action: 'already-linked',
        mode: process.platform === 'win32' ? 'junction' : 'symlink',
        sourceDir,
        targetDir,
        skillFile: path.join(targetDir, 'SKILL.md')
      };
    }
    const canReplace = force || (allowAutoUpdate && isManagedSkillTarget(targetDir));
    if (!canReplace) {
      throw new Error(`Target already exists at ${targetDir}. Re-run with --force or --uninstall first.`);
    }
    removeExisting(targetDir);
  }

  const action = existed ? 'updated' : 'installed';

  if (useCopy) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return {
      action,
      mode: ephemeral && copy === undefined ? 'copy-auto' : 'copy',
      sourceDir,
      targetDir,
      skillFile: path.join(targetDir, 'SKILL.md')
    };
  }

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    fs.symlinkSync(sourceDir, targetDir, linkType);
    return {
      action,
      mode: linkType,
      sourceDir,
      targetDir,
      skillFile: path.join(targetDir, 'SKILL.md')
    };
  } catch (err) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return {
      action,
      mode: 'copy-fallback',
      reason: err.message,
      sourceDir,
      targetDir,
      skillFile: path.join(targetDir, 'SKILL.md')
    };
  }
}

export function uninstallSkill({ targetDir = getDefaultTargetDir() } = {}) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

function isManagedPluginTarget(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return true;
    return fs.existsSync(path.join(targetPath, 'plugin.json'));
  } catch {
    return false;
  }
}

export function installAntigravityPlugin({
  sourcePluginDir = SOURCE_ANTIGRAVITY_PLUGIN_DIR,
  sourceSkillDir = SOURCE_SKILL_DIR,
  targetDir = getAntigravityPluginDir(),
  force = false
} = {}) {
  if (!fs.existsSync(path.join(sourcePluginDir, 'plugin.json'))) {
    throw new Error(`Source Antigravity plugin not found at ${sourcePluginDir}`);
  }
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  let existed = false;
  if (pathExistsOrSymlink(targetDir)) {
    existed = true;
    const isSymlink = fs.lstatSync(targetDir).isSymbolicLink();
    if (!force && !isManagedPluginTarget(targetDir)) {
      throw new Error(`Plugin target already exists at ${targetDir}. Re-run with --force or --uninstall first.`);
    }
    if (isSymlink) {
      removeExisting(targetDir);
    }
  }

  fs.cpSync(sourcePluginDir, targetDir, { recursive: true, force: true });

  // Copy shared MCP server, event store, and UI HTML so the installed plugin is completely standalone
  const sharedDir = path.join(targetDir, 'server', 'shared');
  fs.mkdirSync(sharedDir, { recursive: true });
  const mcpServerSrc = path.join(sourceSkillDir, 'scripts', 'mcp-server.mjs');
  const eventStoreSrc = path.join(sourceSkillDir, 'scripts', 'event-store.mjs');
  const uiHtmlSrc = path.join(sourceSkillDir, 'scripts', 'ui', 'app.html');
  if (fs.existsSync(mcpServerSrc)) {
    fs.copyFileSync(mcpServerSrc, path.join(sharedDir, 'mcp-server.mjs'));
  }
  if (fs.existsSync(eventStoreSrc)) {
    fs.copyFileSync(eventStoreSrc, path.join(sharedDir, 'event-store.mjs'));
  }
  if (fs.existsSync(uiHtmlSrc)) {
    fs.copyFileSync(uiHtmlSrc, path.join(sharedDir, 'app.html'));
  }

  return {
    action: existed ? 'updated' : 'installed',
    mode: 'copy',
    sourceDir: sourcePluginDir,
    targetDir,
    pluginFile: path.join(targetDir, 'plugin.json')
  };
}

export function uninstallAntigravityPlugin({ targetDir = getAntigravityPluginDir() } = {}) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

export function installHerdrMod({
  sourceDir = SOURCE_HERDR_MOD_DIR,
  targetDir = getHerdrModDir(),
  force = false
} = {}) {
  if (!fs.existsSync(path.join(sourceDir, 'mod.toml'))) {
    throw new Error(`Source Herdr mod not found at ${sourceDir}`);
  }
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  let existed = false;
  if (pathExistsOrSymlink(targetDir)) {
    existed = true;
    const isManaged = fs.lstatSync(targetDir).isSymbolicLink() || fs.existsSync(path.join(targetDir, 'mod.toml'));
    if (!force && !isManaged) {
      throw new Error(`Herdr mod target already exists at ${targetDir}. Re-run with --force or --uninstall first.`);
    }
    if (fs.lstatSync(targetDir).isSymbolicLink()) {
      removeExisting(targetDir);
    }
  }
  fs.cpSync(sourceDir, targetDir, { recursive: true, force: true });
  return {
    action: existed ? 'updated' : 'installed',
    mode: 'copy',
    sourceDir,
    targetDir,
    modFile: path.join(targetDir, 'mod.toml')
  };
}

export function uninstallHerdrMod({ targetDir = getHerdrModDir() } = {}) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

export function installEcosystemPlugin({
  ecosystem,
  targetDir,
  sourceSkillDir = SOURCE_SKILL_DIR,
  force = false
}) {
  if (ecosystem === 'antigravity') {
    return installAntigravityPlugin({ targetDir: targetDir || getAntigravityPluginDir(), sourceSkillDir, force });
  }
  if (ecosystem === 'herdr') {
    return installHerdrMod({ targetDir: targetDir || getHerdrModDir(), force });
  }
  const sourceMap = {
    'claude-code': { dir: SOURCE_CLAUDE_PLUGIN_DIR, manifest: path.join('.claude-plugin', 'plugin.json') },
    cursor: { dir: SOURCE_CURSOR_PLUGIN_DIR, manifest: path.join('.cursor-plugin', 'plugin.json') }
  };
  const spec = sourceMap[ecosystem];
  if (!spec) {
    throw new Error(`Unknown plugin ecosystem "${ecosystem}". Valid values: antigravity, claude-code, cursor, herdr`);
  }
  if (!targetDir) {
    throw new Error(`Missing targetDir for "${ecosystem}" plugin export`);
  }
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  let existed = false;
  if (pathExistsOrSymlink(targetDir)) {
    existed = true;
    const isManaged = fs.lstatSync(targetDir).isSymbolicLink() || fs.existsSync(path.join(targetDir, spec.manifest));
    if (!force && !isManaged) {
      throw new Error(`Plugin target already exists at ${targetDir}. Re-run with --force first.`);
    }
    if (fs.lstatSync(targetDir).isSymbolicLink()) {
      removeExisting(targetDir);
    }
  }
  fs.cpSync(spec.dir, targetDir, { recursive: true, force: true });

  // Copy shared MCP server, event store, UI HTML, and skill so the exported bundle is 100% standalone
  const sharedDir = path.join(targetDir, 'server', 'shared');
  fs.mkdirSync(sharedDir, { recursive: true });
  for (const [src, dest] of [
    [path.join(sourceSkillDir, 'scripts', 'mcp-server.mjs'), path.join(sharedDir, 'mcp-server.mjs')],
    [path.join(sourceSkillDir, 'scripts', 'event-store.mjs'), path.join(sharedDir, 'event-store.mjs')],
    [path.join(sourceSkillDir, 'scripts', 'ui', 'app.html'), path.join(sharedDir, 'app.html')]
  ]) {
    if (fs.existsSync(src)) fs.copyFileSync(src, dest);
  }
  fs.cpSync(sourceSkillDir, path.join(targetDir, 'skills', SKILL_NAME), { recursive: true, force: true });

  return {
    ecosystem,
    action: existed ? 'updated' : 'installed',
    mode: 'copy',
    sourceDir: spec.dir,
    targetDir,
    manifestFile: path.join(targetDir, spec.manifest)
  };
}

const MCP_TOML_BLOCK_RE = /# agent-dispatch:mcp:start[\s\S]*?# agent-dispatch:mcp:end/m;

function formatCodexTomlMcpBlock(mcpServerPath) {
  const escaped = String(mcpServerPath).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return [
    MCP_TOML_START_MARKER,
    `[mcp_servers.${SKILL_NAME}]`,
    'command = "node"',
    `args = ["${escaped}"]`,
    MCP_TOML_END_MARKER
  ].join('\n');
}

export function installMcpClientConfig({
  id,
  configPath,
  kind = 'json',
  containerKey = 'mcpServers',
  includeType = false,
  mcpServerPath
}) {
  if (!configPath) throw new Error('Missing MCP configPath');
  if (!mcpServerPath) throw new Error('Missing mcpServerPath');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });

  if (kind === 'toml') {
    const block = formatCodexTomlMcpBlock(mcpServerPath);
    if (!fs.existsSync(configPath)) {
      fs.writeFileSync(configPath, `${block}\n`, 'utf8');
      return { id, kind, action: 'installed', configPath };
    }
    const current = fs.readFileSync(configPath, 'utf8');
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const normalizedBlock = block.replace(/\r?\n/g, eol);
    const match = MCP_TOML_BLOCK_RE.exec(current);
    if (match) {
      if (match[0] === normalizedBlock) {
        return { id, kind, action: 'already-configured', configPath };
      }
      const updated = current.slice(0, match.index) + normalizedBlock + current.slice(match.index + match[0].length);
      fs.writeFileSync(configPath, updated, 'utf8');
      return { id, kind, action: 'updated', configPath };
    }
    const trimmed = current.trim();
    if (!trimmed) {
      fs.writeFileSync(configPath, `${normalizedBlock}${eol}`, 'utf8');
      return { id, kind, action: 'installed', configPath };
    }
    const sep = current.endsWith(`${eol}${eol}`) ? '' : current.endsWith(eol) ? eol : `${eol}${eol}`;
    fs.writeFileSync(configPath, `${current}${sep}${normalizedBlock}${eol}`, 'utf8');
    return { id, kind, action: 'installed', configPath };
  }

  // JSON MCP config safe merge
  let root = {};
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8').trim();
    if (raw) {
      try {
        root = JSON.parse(raw);
      } catch (err) {
        throw new Error(`Invalid JSON in ${configPath}: ${err.message}`);
      }
    }
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error(`Expected JSON object in ${configPath}`);
  }
  if (!root[containerKey] || typeof root[containerKey] !== 'object' || Array.isArray(root[containerKey])) {
    root[containerKey] = {};
  }

  const desired = {
    ...(includeType ? { type: 'stdio' } : {}),
    command: 'node',
    args: [mcpServerPath]
  };
  const existing = root[containerKey][SKILL_NAME];
  if (existing && JSON.stringify(existing) === JSON.stringify(desired)) {
    return { id, kind, action: 'already-configured', configPath };
  }

  const action = existing ? 'updated' : 'installed';
  root[containerKey][SKILL_NAME] = desired;
  fs.writeFileSync(configPath, `${JSON.stringify(root, null, 2)}\n`, 'utf8');
  return { id, kind, action, configPath };
}

export function uninstallMcpClientConfig({
  id,
  configPath,
  kind = 'json',
  containerKey = 'mcpServers'
}) {
  if (!configPath || !fs.existsSync(configPath)) {
    return { id, kind, action: 'not-installed', configPath };
  }

  if (kind === 'toml') {
    const current = fs.readFileSync(configPath, 'utf8');
    const match = MCP_TOML_BLOCK_RE.exec(current);
    if (!match) {
      return { id, kind, action: 'not-installed', configPath };
    }
    const eol = current.includes('\r\n') ? '\r\n' : '\n';
    const before = current.slice(0, match.index).replace(/[ \t]*(\r?\n)+$/, '');
    const after = current.slice(match.index + match[0].length).replace(/^(\r?\n)+/, '');
    if (!before && !after) {
      fs.rmSync(configPath, { force: true });
      return { id, kind, action: 'uninstalled', configPath, fileRemoved: true };
    }
    const next = before && after ? `${before}${eol}${eol}${after}` : (before ? `${before}${eol}` : after);
    fs.writeFileSync(configPath, next, 'utf8');
    return { id, kind, action: 'uninstalled', configPath, fileRemoved: false };
  }

  const raw = fs.readFileSync(configPath, 'utf8').trim();
  if (!raw) return { id, kind, action: 'not-installed', configPath };
  let root;
  try {
    root = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${err.message}`);
  }
  if (!root || !root[containerKey] || !(SKILL_NAME in root[containerKey])) {
    return { id, kind, action: 'not-installed', configPath };
  }
  delete root[containerKey][SKILL_NAME];
  fs.writeFileSync(configPath, `${JSON.stringify(root, null, 2)}\n`, 'utf8');
  return { id, kind, action: 'uninstalled', configPath, fileRemoved: false };
}

const MANAGED_BLOCK_RE = /<!-- agent-dispatch:start -->[\s\S]*?<!-- agent-dispatch:end -->/m;

export function installRule({
  rulePath,
  kind = 'block',
  content = kind === 'file' ? ANTIGRAVITY_RULE_CONTENT : MANAGED_RULE_BLOCK,
  reason = null
} = {}) {
  if (kind === 'unsupported') {
    return { action: 'skipped', kind, reason };
  }
  if (!rulePath) {
    throw new Error('Missing rulePath');
  }

  fs.mkdirSync(path.dirname(rulePath), { recursive: true });

  if (kind === 'file') {
    const existed = fs.existsSync(rulePath);
    if (existed) {
      const current = fs.readFileSync(rulePath, 'utf8');
      if (current === content) {
        return { action: 'already-configured', kind, rulePath };
      }
    }
    fs.writeFileSync(rulePath, content, 'utf8');
    return { action: existed ? 'updated' : 'installed', kind, rulePath };
  }

  // Shared file mode: idempotently manage fenced block without clobbering user instructions
  const existed = fs.existsSync(rulePath);
  if (!existed) {
    fs.writeFileSync(rulePath, `${content}\n`, 'utf8');
    return { action: 'installed', kind, rulePath };
  }

  const current = fs.readFileSync(rulePath, 'utf8');
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const normalizedBlock = content.replace(/\r?\n/g, eol);
  const match = MANAGED_BLOCK_RE.exec(current);

  if (match) {
    if (match[0] === normalizedBlock) {
      return { action: 'already-configured', kind, rulePath };
    }
    const updated =
      current.slice(0, match.index) +
      normalizedBlock +
      current.slice(match.index + match[0].length);
    fs.writeFileSync(rulePath, updated, 'utf8');
    return { action: 'updated', kind, rulePath };
  }

  const trimmed = current.trim();
  if (!trimmed) {
    fs.writeFileSync(rulePath, `${normalizedBlock}${eol}`, 'utf8');
    return { action: 'installed', kind, rulePath };
  }

  const sep = current.endsWith(`${eol}${eol}`) ? '' : current.endsWith(eol) ? eol : `${eol}${eol}`;
  fs.writeFileSync(rulePath, `${current}${sep}${normalizedBlock}${eol}`, 'utf8');
  return { action: 'installed', kind, rulePath };
}

export function uninstallRule({ rulePath, kind = 'block', reason = null } = {}) {
  if (kind === 'unsupported') {
    return { action: 'skipped', kind, reason };
  }
  if (!rulePath || !pathExistsOrSymlink(rulePath)) {
    return { action: 'not-installed', kind, rulePath };
  }

  if (kind === 'file') {
    fs.rmSync(rulePath, { force: true });
    return { action: 'uninstalled', kind, rulePath, fileRemoved: true };
  }

  const current = fs.readFileSync(rulePath, 'utf8');
  const match = MANAGED_BLOCK_RE.exec(current);
  if (!match) {
    return { action: 'not-installed', kind, rulePath };
  }

  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const before = current.slice(0, match.index).replace(/[ \t]*(\r?\n)+$/, '');
  const after = current.slice(match.index + match[0].length).replace(/^(\r?\n)+/, '');

  if (!before && !after) {
    fs.rmSync(rulePath, { force: true });
    return { action: 'uninstalled', kind, rulePath, fileRemoved: true };
  }

  let next;
  if (before && after) {
    next = `${before}${eol}${eol}${after}`;
  } else if (before) {
    next = `${before}${eol}`;
  } else {
    next = after;
  }

  fs.writeFileSync(rulePath, next, 'utf8');
  return { action: 'uninstalled', kind, rulePath, fileRemoved: false };
}

async function runPostInstallDetect({ targetDir, cwd }) {
  const runnerPath = path.join(targetDir, 'scripts', 'dispatch.mjs');
  const mod = await import(pathToFileURL(runnerPath).href);
  const detected = mod.detectAgents({ cwd });
  return {
    available: detected.agents.map((a) => ({
      id: a.id,
      label: a.label,
      kind: a.kind || null,
      adapter: a.adapter || null,
      resolvedPath: a.resolvedPath || null
    })),
    unavailable: detected.unavailable.map((u) => u.id),
    isGitRepo: detected.isGitRepo
  };
}

function printHelp() {
  console.log(`Usage:
  npx -y --allow-git=all github:bytemvp/agent-dispatch [options]
  npx skills add bytemvp/agent-dispatch
  node scripts/install.mjs [options]

Options:
  --agent <list|all> Target specific host agent(s), comma-separated or repeated:
                     ${VALID_AGENT_IDS.join(', ')}, or all
                     (default in global mode: agents + auto-detected installed agents)
  --list-agents      List supported host agent targets and whether they are detected locally
  --project [dir]    Install into project directory (default: <cwd>/.agents/skills/agent-dispatch; alias: --workspace)
  --target <dir>     Install into a custom directory (cannot combine with --project or --agent)
  --with-rule        Also configure always-on trigger rule (standalone rule file or managed block in AGENTS.md / CLAUDE.md)
  --remove-rule      Remove the configured always-on trigger rule without touching user content
  --with-mcp         Register universal MCP App monitor server in detected desktop clients (Claude Desktop, Cursor, VS Code, Claude Code, Codex, WorkBuddy, CodeBuddy)
  --remove-mcp       Cleanly remove the agent-dispatch MCP server entry from desktop client configs
  --mcp-client <id>  Target specific MCP client(s), comma-separated or all: ${VALID_MCP_CLIENT_IDS.join(', ')}
  --copy             Copy skill files into target directory (default; best cross-platform compatibility)
  --link             Use symlink/junction mode instead of copying
  --force            Overwrite existing non-skill target directory
  --no-plugin        Skip installing/uninstalling native plugins (Antigravity plugin / Herdr mod)
  --export-plugin <eco> <dir>
                     Export a standalone plugin bundle for antigravity, claude-code, cursor, or herdr
  --no-detect        Skip post-install local worker CLI detection
  --uninstall        Uninstall the skill (combine with --with-rule/--remove-rule to also remove rules)
  -h, --help         Show this help message`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.exportPlugin) {
    const exported = installEcosystemPlugin({
      ecosystem: opts.exportPlugin.ecosystem,
      targetDir: opts.exportPlugin.targetDir,
      force: opts.force
    });
    console.log(JSON.stringify({ ok: true, exported }, null, 2));
    return;
  }

  if (opts.listAgents) {
    const homeDir = os.homedir();
    const list = AGENT_TARGETS.map((t) => ({
      id: t.id,
      label: t.label,
      detected: t.alwaysInclude || t.detect(homeDir),
      globalSkillDir: t.globalSkillDir(homeDir),
      globalRule: t.globalRule(homeDir).path || null
    }));
    const mcpClients = MCP_CLIENT_TARGETS.map((c) => ({
      id: c.id,
      label: c.label,
      kind: c.kind,
      detected: c.detect(homeDir, process.platform, process.env),
      configPath: c.configPath(homeDir, process.platform, process.env)
    }));
    console.log(JSON.stringify({ ok: true, agents: list, mcpClients }, null, 2));
    return;
  }

  if (opts.uninstall) {
    const targets = opts.skillTargets.map((entry) => ({
      agents: entry.agents,
      ...uninstallSkill({ targetDir: entry.targetDir })
    }));
    const plugins = opts.pluginTargets.length > 0
      ? opts.pluginTargets.map((p) => ({
          id: p.id,
          ...(p.id === 'herdr'
            ? uninstallHerdrMod({ targetDir: p.targetDir })
            : uninstallAntigravityPlugin({ targetDir: p.targetDir }))
        }))
      : null;
    let rules = null;
    if (opts.withRule || opts.removeRule) {
      rules = opts.ruleTargets.map((r) => ({
        agents: r.agents,
        ...uninstallRule({ rulePath: r.rulePath, kind: r.kind, reason: r.reason })
      }));
    }
    let mcp = null;
    if (opts.withMcp || opts.removeMcp) {
      mcp = opts.mcpTargets.map((m) =>
        uninstallMcpClientConfig({ id: m.id, configPath: m.configPath, kind: m.kind, containerKey: m.containerKey })
      );
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          scope: opts.scope,
          selectedAgents: opts.selectedAgents,
          targets,
          ...(plugins ? { plugins } : {}),
          ...(mcp ? { mcp } : {}),
          ...(rules ? { rules } : {})
        },
        null,
        2
      )
    );
    return;
  }

  const targets = opts.skillTargets.map((entry) => ({
    agents: entry.agents,
    ...installSkill({
      sourceDir: SOURCE_SKILL_DIR,
      targetDir: entry.targetDir,
      copy: opts.copy,
      force: opts.force
    })
  }));

  const plugins = opts.pluginTargets.length > 0
    ? opts.pluginTargets.map((p) => ({
        id: p.id,
        ...(p.id === 'herdr'
          ? installHerdrMod({ sourceDir: SOURCE_HERDR_MOD_DIR, targetDir: p.targetDir, force: opts.force })
          : installAntigravityPlugin({
              sourcePluginDir: SOURCE_ANTIGRAVITY_PLUGIN_DIR,
              sourceSkillDir: SOURCE_SKILL_DIR,
              targetDir: p.targetDir,
              force: opts.force
            }))
      }))
    : null;

  let mcp = null;
  if (opts.withMcp) {
    const mcpServerPath = path.join(targets[0]?.targetDir || getDefaultTargetDir(), 'scripts', 'mcp-server.mjs');
    mcp = opts.mcpTargets.map((m) =>
      installMcpClientConfig({
        id: m.id,
        configPath: m.configPath,
        kind: m.kind,
        containerKey: m.containerKey,
        includeType: m.includeType,
        mcpServerPath
      })
    );
  } else if (opts.removeMcp) {
    mcp = opts.mcpTargets.map((m) =>
      uninstallMcpClientConfig({ id: m.id, configPath: m.configPath, kind: m.kind, containerKey: m.containerKey })
    );
  }

  let rules = null;
  if (opts.withRule) {
    rules = opts.ruleTargets.map((r) => ({
      agents: r.agents,
      ...installRule({ rulePath: r.rulePath, kind: r.kind, content: r.content, reason: r.reason })
    }));
  } else if (opts.removeRule) {
    rules = opts.ruleTargets.map((r) => ({
      agents: r.agents,
      ...uninstallRule({ rulePath: r.rulePath, kind: r.kind, reason: r.reason })
    }));
  }

  let detected = null;
  if (opts.detect && targets.length > 0) {
    try {
      detected = await runPostInstallDetect({ targetDir: targets[0].targetDir, cwd: opts.detectCwd });
    } catch (err) {
      detected = { error: err.message };
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        scope: opts.scope,
        selectedAgents: opts.selectedAgents,
        targets,
        ...(plugins ? { plugins } : {}),
        ...(mcp ? { mcp } : {}),
        ...(rules ? { rules } : {}),
        ...(detected ? { detected } : {})
      },
      null,
      2
    )
  );
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return samePath(fs.realpathSync(process.argv[1]), fs.realpathSync(__filename));
  } catch {
    return samePath(path.resolve(process.argv[1]), __filename);
  }
})();

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
