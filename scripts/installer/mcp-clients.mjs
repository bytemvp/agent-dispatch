import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  SKILL_NAME,
  getAppDataDir,
  removeFencedBlock,
  upsertFencedBlock
} from './fs-utils.mjs';

export const MCP_TOML_START_MARKER = '# agent-dispatch:mcp:start';
export const MCP_TOML_END_MARKER = '# agent-dispatch:mcp:end';
const MCP_TOML_BLOCK_RE = /# agent-dispatch:mcp:start[\s\S]*?# agent-dispatch:mcp:end/m;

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

export const MCP_CLIENT_MAP = new Map(MCP_CLIENT_TARGETS.map((c) => [c.id, c]));
export const VALID_MCP_CLIENT_IDS = MCP_CLIENT_TARGETS.map((c) => c.id);

export function detectMcpClients({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  return MCP_CLIENT_TARGETS.filter((c) => c.detect(homeDir, platform, env)).map((c) => c.id);
}

export function parseMcpClientList(rawList) {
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

export function isMcpClientConfigured(def, { homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const cfgPath = def.configPath(homeDir, platform, env);
  if (!fs.existsSync(cfgPath)) return false;
  try {
    const raw = fs.readFileSync(cfgPath, 'utf8');
    if (def.kind === 'toml') return MCP_TOML_BLOCK_RE.test(raw);
    const root = JSON.parse(raw);
    return Boolean(root?.[def.containerKey]?.[SKILL_NAME]);
  } catch {
    return false;
  }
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

  if (kind === 'toml') {
    const action = upsertFencedBlock(configPath, MCP_TOML_BLOCK_RE, formatCodexTomlMcpBlock(mcpServerPath));
    return { id, kind, action, configPath };
  }

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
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
    const res = removeFencedBlock(configPath, MCP_TOML_BLOCK_RE);
    return { id, kind, ...res, configPath };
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
