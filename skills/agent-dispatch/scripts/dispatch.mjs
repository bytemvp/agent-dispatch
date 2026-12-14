#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

export const DEFAULT_CONFIG = {
  defaults: {
    maxAutoFixRounds: 2,
    permissionMode: 'workspace-write',
    isolation: 'workspace',
    parallelIsolation: 'worktree',
    maxConcurrency: 3,
    timeoutSeconds: 900,
    hideBuiltins: []
  },
  profiles: {},
  customAgents: []
};

export const BUILTIN_ADAPTERS = [
  {
    id: 'pi',
    label: 'pi',
    command: 'pi',
    description: 'pi coding assistant (headless JSON mode with deterministic session resume)',
    supportsResume: true
  },
  {
    id: 'codex',
    label: 'codex',
    command: 'codex',
    description: 'OpenAI Codex CLI (codex exec with workspace-write sandbox and thread resume)',
    supportsResume: true
  },
  {
    id: 'claude',
    label: 'claude',
    command: 'claude',
    description: 'Claude Code CLI (-p headless mode with session resume)',
    supportsResume: true
  },
  {
    id: 'opencode',
    label: 'opencode',
    command: 'opencode',
    description: 'OpenCode CLI (opencode run with file attachment and session resume)',
    supportsResume: true
  },
  {
    id: 'agy',
    label: 'agy',
    command: 'agy',
    description: 'Antigravity CLI (-p headless JSON mode with conversation resume)',
    supportsResume: true
  }
];

function isFileExecutable(filePath, platform = process.platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform === 'win32') return true;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveCommand(commandName, {
  envPath = process.env.PATH || process.env.Path || '',
  platform = process.platform
} = {}) {
  if (!commandName) return null;

  const hasSep = commandName.includes('/') || commandName.includes('\\');
  const winExts = ['.exe', '.com', '.cmd', '.bat', '.ps1'];

  if (hasSep) {
    const abs = path.resolve(commandName);
    if (isFileExecutable(abs, platform)) return abs;
    if (platform === 'win32' && !path.extname(abs)) {
      for (const ext of winExts) {
        if (isFileExecutable(`${abs}${ext}`, platform)) return `${abs}${ext}`;
      }
    }
    return null;
  }

  const dirs = envPath.split(path.delimiter).filter(Boolean);
  const ext = path.extname(commandName).toLowerCase();

  for (const dir of dirs) {
    if (platform === 'win32') {
      const candidates = ext
        ? [path.join(dir, commandName)]
        : winExts.map((suffix) => path.join(dir, `${commandName}${suffix}`));
      for (const candidate of candidates) {
        if (isFileExecutable(candidate, platform)) return candidate;
      }
    } else {
      const candidate = path.join(dir, commandName);
      if (isFileExecutable(candidate, platform)) return candidate;
    }
  }

  return null;
}

function readJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in config file ${filePath}: ${err.message}`);
  }
}

function mergeCustomAgents(baseList = [], overrideList = []) {
  const byId = new Map();
  for (const item of baseList) {
    if (item && item.id) byId.set(item.id, item);
  }
  for (const item of overrideList) {
    if (item && item.id) byId.set(item.id, item);
  }
  return Array.from(byId.values());
}

export function mergeConfigs(...configs) {
  const merged = {
    defaults: { ...DEFAULT_CONFIG.defaults, hideBuiltins: [...DEFAULT_CONFIG.defaults.hideBuiltins] },
    profiles: {},
    customAgents: []
  };

  for (const cfg of configs) {
    if (!cfg || typeof cfg !== 'object') continue;
    if (cfg.defaults && typeof cfg.defaults === 'object') {
      merged.defaults = {
        ...merged.defaults,
        ...cfg.defaults,
        hideBuiltins: Array.isArray(cfg.defaults.hideBuiltins)
          ? [...cfg.defaults.hideBuiltins]
          : merged.defaults.hideBuiltins
      };
    }
    if (cfg.profiles && typeof cfg.profiles === 'object') {
      for (const [id, profile] of Object.entries(cfg.profiles)) {
        if (profile === null) {
          delete merged.profiles[id];
        } else if (profile && typeof profile === 'object') {
          merged.profiles[id] = { ...(merged.profiles[id] || {}), ...profile };
        }
      }
    }
    if (Array.isArray(cfg.customAgents)) {
      merged.customAgents = mergeCustomAgents(merged.customAgents, cfg.customAgents);
    }
  }

  return merged;
}

export function loadConfig({
  cwd = process.cwd(),
  configPath = null,
  homeDir = os.homedir()
} = {}) {
  const globalPath = path.join(homeDir, '.agents', 'agent-dispatch.json');
  const workspacePath = cwd ? path.join(path.resolve(cwd), '.agents', 'agent-dispatch.json') : null;
  const explicitPath = configPath ? path.resolve(configPath) : null;

  const globalCfg = readJsonIfExists(globalPath);
  const workspaceCfg = readJsonIfExists(workspacePath);
  const explicitCfg = explicitPath ? readJsonIfExists(explicitPath) : null;

  return {
    config: mergeConfigs(DEFAULT_CONFIG, globalCfg, workspaceCfg, explicitCfg),
    sources: {
      global: globalCfg ? globalPath : null,
      workspace: workspaceCfg ? workspacePath : null,
      explicit: explicitCfg ? explicitPath : null
    }
  };
}

export function getRunsBaseDir() {
  if (process.env.AGENT_DISPATCH_RUN_DIR) {
    return path.resolve(process.env.AGENT_DISPATCH_RUN_DIR);
  }
  return path.join(os.tmpdir(), 'agent-dispatch', 'runs');
}

function runGit(args, cwd) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 20 * 1024 * 1024
  });
}

export function checkIsGitRepo(cwd) {
  const res = runGit(['rev-parse', '--is-inside-work-tree'], cwd);
  return res.status === 0 && res.stdout.trim() === 'true';
}

export function detectAgents({
  cwd = process.cwd(),
  configPath = null,
  homeDir = os.homedir(),
  envPath = process.env.PATH || process.env.Path || '',
  platform = process.platform
} = {}) {
  const resolvedCwd = path.resolve(cwd);
  const { config, sources } = loadConfig({ cwd: resolvedCwd, configPath, homeDir });
  const hidden = new Set(config.defaults.hideBuiltins || []);

  const builtinResolution = new Map();
  for (const builtin of BUILTIN_ADAPTERS) {
    builtinResolution.set(builtin.id, resolveCommand(builtin.command, { envPath, platform }));
  }

  const agents = [];
  const unavailable = [];

  for (const builtin of BUILTIN_ADAPTERS) {
    const resolved = builtinResolution.get(builtin.id);
    if (hidden.has(builtin.id)) continue;
    if (resolved) {
      agents.push({
        id: builtin.id,
        label: builtin.label,
        kind: 'builtin',
        adapter: builtin.id,
        command: builtin.command,
        resolvedPath: resolved,
        supportsResume: builtin.supportsResume,
        description: builtin.description
      });
    } else {
      unavailable.push({
        id: builtin.id,
        kind: 'builtin',
        command: builtin.command,
        reason: 'Command not found on PATH'
      });
    }
  }

  for (const [profileId, profile] of Object.entries(config.profiles || {})) {
    const adapterId = profile.adapter;
    const baseBuiltin = BUILTIN_ADAPTERS.find((b) => b.id === adapterId);
    if (!baseBuiltin) {
      unavailable.push({
        id: profileId,
        kind: 'profile',
        adapter: adapterId,
        reason: `Unknown adapter "${adapterId}"`
      });
      continue;
    }
    const resolved = builtinResolution.get(adapterId);
    if (resolved) {
      agents.push({
        id: profileId,
        label: profile.label || profileId,
        kind: 'profile',
        adapter: adapterId,
        command: baseBuiltin.command,
        resolvedPath: resolved,
        supportsResume: baseBuiltin.supportsResume,
        description: profile.description || `Profile for ${adapterId}`,
        profile
      });
    } else {
      unavailable.push({
        id: profileId,
        kind: 'profile',
        adapter: adapterId,
        command: baseBuiltin.command,
        reason: `Base command "${baseBuiltin.command}" not found on PATH`
      });
    }
  }

  for (const custom of config.customAgents || []) {
    if (!custom || !custom.id || !custom.command) continue;
    const resolved = resolveCommand(custom.command, { envPath, platform });
    if (resolved) {
      agents.push({
        id: custom.id,
        label: custom.label || custom.id,
        kind: 'custom',
        adapter: 'custom',
        command: custom.command,
        resolvedPath: resolved,
        supportsResume: Boolean(custom.resumeArgs && custom.resumeArgs.length > 0),
        description: custom.description || `Custom agent (${custom.command})`,
        custom
      });
    } else {
      unavailable.push({
        id: custom.id,
        kind: 'custom',
        command: custom.command,
        reason: 'Custom command not found on PATH'
      });
    }
  }

  return {
    cwd: resolvedCwd,
    platform,
    isGitRepo: fs.existsSync(resolvedCwd) ? checkIsGitRepo(resolvedCwd) : false,
    defaults: config.defaults,
    configSources: sources,
    agents,
    unavailable
  };
}

function substituteTemplate(str, vars) {
  return String(str).replace(/\{(promptFile|prompt|sessionId|cwd|lastMessageFile)\}/g, (_, key) => vars[key] ?? '');
}

export function buildInvocation({
  agentEntry,
  promptText,
  promptFile,
  lastMessageFile,
  cwd,
  permissionMode = 'workspace-write',
  isResume = false,
  sessionId = null
}) {
  const adapter = agentEntry.adapter;
  const profile = agentEntry.profile || {};
  const model = profile.model || null;
  const provider = profile.provider || null;
  const thinking = profile.thinking || null;
  const effort = profile.effort || null;
  const agent = profile.agent || null;
  const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];
  const effectivePerm = profile.permissionMode || permissionMode || 'workspace-write';

  const shortInstruction = isResume
    ? 'Address all review findings in the attached feedback file and re-verify your changes.'
    : 'Execute all instructions in the attached prompt file and verify your changes.';

  if (adapter === 'pi') {
    const activeSessionId = sessionId || crypto.randomUUID();
    const args = [
      '-p',
      '--mode',
      'json',
      '--session-id',
      activeSessionId,
      '--approve',
      '--exclude-tools',
      'ask_question'
    ];
    if (provider) args.push('--provider', provider);
    if (model) args.push('--model', model);
    if (thinking) args.push('--thinking', thinking);
    if (extraArgs.length) args.push(...extraArgs);
    args.push('--', `@${promptFile}`, shortInstruction);
    return {
      args,
      stdinText: null,
      sessionId: activeSessionId,
      usesLastMessageFile: false
    };
  }

  if (adapter === 'codex') {
    if (isResume && sessionId) {
      const args = ['exec', 'resume'];
      if (effectivePerm === 'danger-full-access') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      }
      args.push('--json', '-o', lastMessageFile, '--skip-git-repo-check');
      if (model) args.push('-m', model);
      if (extraArgs.length) args.push(...extraArgs);
      args.push(sessionId, '-');
      return {
        args,
        stdinText: promptText,
        sessionId,
        usesLastMessageFile: true
      };
    }

    const args = ['exec'];
    if (effectivePerm === 'danger-full-access') {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    } else {
      args.push('-s', 'workspace-write');
    }
    args.push('--json', '-o', lastMessageFile, '--skip-git-repo-check');
    if (model) args.push('-m', model);
    if (extraArgs.length) args.push(...extraArgs);
    args.push('-');
    return {
      args,
      stdinText: promptText,
      sessionId: null,
      usesLastMessageFile: true
    };
  }

  if (adapter === 'claude') {
    const permFlags = effectivePerm === 'danger-full-access'
      ? ['--dangerously-skip-permissions']
      : ['--permission-mode', 'acceptEdits'];
    const args = ['-p'];
    if (isResume && sessionId) {
      args.push('--resume', sessionId);
    }
    args.push('--output-format', 'stream-json', '--verbose', ...permFlags);
    if (model) args.push('--model', model);
    if (extraArgs.length) args.push(...extraArgs);
    return {
      args,
      stdinText: promptText,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  }

  if (adapter === 'opencode') {
    const args = ['run'];
    if (isResume && sessionId) {
      args.push('--session', sessionId);
    }
    args.push('--format', 'json');
    if (model) args.push('--model', model);
    args.push('-f', promptFile);
    if (extraArgs.length) args.push(...extraArgs);
    args.push(shortInstruction);
    return {
      args,
      stdinText: null,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  }

  if (adapter === 'agy') {
    const permFlags = effectivePerm === 'danger-full-access'
      ? ['--dangerously-skip-permissions']
      : ['--mode', 'auto'];
    const args = ['--output-format', 'stream-json', '--disable-slash-commands', ...permFlags];
    if (isResume && sessionId) {
      args.push('--resume', sessionId);
    }
    if (model) args.push('--model', model);
    const agyEffort = effort || thinking;
    if (agyEffort) args.push('--effort', agyEffort);
    if (agent) args.push('--agent', agent);
    if (extraArgs.length) args.push(...extraArgs);
    const agyPrompt = promptText.length <= 16000
      ? promptText
      : `Read and execute all instructions in "${promptFile}" and verify your changes.`;
    args.push('-p', agyPrompt);
    return {
      args,
      stdinText: null,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  }

  if (adapter === 'custom') {
    const custom = agentEntry.custom || {};
    const vars = {
      promptFile,
      prompt: promptText,
      sessionId: sessionId || '',
      cwd,
      lastMessageFile
    };
    const template = isResume && sessionId && Array.isArray(custom.resumeArgs) && custom.resumeArgs.length
      ? custom.resumeArgs
      : (Array.isArray(custom.args) ? custom.args : []);
    const args = template.map((arg) => substituteTemplate(arg, vars));
    const transport = custom.promptTransport || 'stdin';
    return {
      args,
      stdinText: transport === 'stdin' ? promptText : null,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  }

  throw new Error(`Unsupported adapter: ${adapter}`);
}

function extractTextContent(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(extractTextContent).filter(Boolean).join('\n');
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    if (Array.isArray(value.content)) return extractTextContent(value.content);
    if (value.message) return extractTextContent(value.message);
  }
  return '';
}

function parseJsonLines(raw) {
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Ignore non-JSON lines emitted by CLIs
    }
  }
  return events;
}

export function parseAdapterOutput({
  adapter,
  stdout,
  lastMessageFile,
  initialSessionId = null,
  customConfig = null
}) {
  const raw = (stdout || '').trim();
  let sessionId = initialSessionId || null;
  let lastMessage = '';

  if (lastMessageFile && fs.existsSync(lastMessageFile)) {
    lastMessage = fs.readFileSync(lastMessageFile, 'utf8').trim();
  }

  if (adapter === 'pi') {
    const events = parseJsonLines(raw);
    for (const ev of events) {
      if (ev.sessionId || ev.session_id) {
        sessionId = ev.sessionId || ev.session_id;
      }
      if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
        const text = extractTextContent(ev.message);
        if (text) lastMessage = text;
      } else if (ev.type === 'agent_end' && Array.isArray(ev.messages)) {
        for (let i = ev.messages.length - 1; i >= 0; i -= 1) {
          if (ev.messages[i]?.role === 'assistant') {
            const text = extractTextContent(ev.messages[i]);
            if (text) {
              lastMessage = text;
              break;
            }
          }
        }
      } else if (typeof ev.result === 'string' && ev.result.trim()) {
        lastMessage = ev.result.trim();
      }
    }
  } else if (adapter === 'codex') {
    const events = parseJsonLines(raw);
    for (const ev of events) {
      if (ev.thread_id || ev.session_id) {
        sessionId = ev.thread_id || ev.session_id;
      }
      if (!lastMessage && ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
        const text = extractTextContent(ev.item.text || ev.item);
        if (text) lastMessage = text;
      }
    }
  } else if (adapter === 'claude' || adapter === 'agy') {
    let events = [];
    try {
      const single = JSON.parse(raw);
      if (single && typeof single === 'object') {
        events = Array.isArray(single) ? single : [single];
      }
    } catch {
      events = parseJsonLines(raw);
    }
    const agyTextChunks = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      sessionId =
        ev.session_id ||
        ev.sessionId ||
        ev.conversation_id ||
        ev.conversationId ||
        ev.result?.conversation_id ||
        ev.step_update?.conversation_id ||
        sessionId;
      if (typeof ev.result === 'string' && ev.result.trim()) {
        lastMessage = ev.result.trim();
      } else if (ev.result && typeof ev.result === 'object' && typeof ev.result.response === 'string' && ev.result.response.trim()) {
        lastMessage = ev.result.response.trim();
      } else if (typeof ev.response === 'string' && ev.response.trim()) {
        lastMessage = ev.response.trim();
      } else if (ev.event === 'step_update' && ev.step_update?.step_type === 'agent_response' && typeof ev.step_update.text_delta === 'string') {
        agyTextChunks.push(ev.step_update.text_delta);
      } else if (ev.type === 'assistant' && ev.message) {
        const text = extractTextContent(ev.message).trim();
        if (text) lastMessage = text;
      } else if (!ev.type && !ev.event) {
        const text = extractTextContent(ev).trim();
        if (text) lastMessage = text;
      }
    }
    if (!lastMessage && agyTextChunks.length) {
      lastMessage = agyTextChunks.join('').trim();
    }
  } else if (adapter === 'opencode') {
    const events = parseJsonLines(raw);
    const chunks = [];
    for (const ev of events) {
      if (ev.sessionID || ev.session_id || ev.sessionId) {
        sessionId = ev.sessionID || ev.session_id || ev.sessionId;
      }
      if (ev.type === 'text' && ev.part?.text) {
        chunks.push(ev.part.text);
      } else if (ev.message?.role === 'assistant') {
        const text = extractTextContent(ev.message);
        if (text) chunks.push(text);
      }
    }
    if (chunks.length) lastMessage = chunks.join('\n').trim();
  } else if (adapter === 'custom') {
    const pattern = customConfig?.sessionIdRegex;
    if (pattern) {
      const match = raw.match(new RegExp(pattern));
      if (match && match[1]) sessionId = match[1];
    } else {
      const events = parseJsonLines(raw);
      for (const ev of events) {
        if (ev.sessionId || ev.session_id || ev.thread_id) {
          sessionId = ev.sessionId || ev.session_id || ev.thread_id;
        }
        const text = ev.result || ev.response || extractTextContent(ev);
        if (text) lastMessage = text;
      }
    }
  }

  if (!lastMessage) {
    lastMessage = raw;
  }

  return { sessionId, lastMessage };
}

export function formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function summarizeInline(text, maxLen = 140) {
  if (!text) return '';
  const cleaned = String(text).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function summarizeToolInput(input) {
  if (input === null || input === undefined) return '';
  if (typeof input === 'string') return summarizeInline(input, 110);
  if (typeof input !== 'object') return summarizeInline(String(input), 110);

  const priorityKeys = [
    'command',
    'cmd',
    'CommandLine',
    'file_path',
    'filePath',
    'path',
    'Path',
    'target',
    'pattern',
    'query',
    'url',
    'description'
  ];
  for (const key of priorityKeys) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return summarizeInline(input[key], 110);
    }
  }
  try {
    return summarizeInline(JSON.stringify(input), 110);
  } catch {
    return '';
  }
}

export function extractLiveEvents(adapter, rawLine) {
  const trimmed = (rawLine || '').trim();
  if (!trimmed) return [];

  let ev = null;
  if (trimmed.startsWith('{')) {
    try {
      ev = JSON.parse(trimmed);
    } catch {
      ev = null;
    }
  }

  if (!ev || typeof ev !== 'object') {
    if (adapter === 'custom') {
      return [{ kind: 'info', icon: '📝', text: summarizeInline(trimmed, 140) }];
    }
    return [];
  }

  const out = [];

  if (adapter === 'codex') {
    if (ev.type === 'thread.started') {
      out.push({ kind: 'start', icon: '🚀', text: `会话已启动${ev.thread_id ? ` (${ev.thread_id})` : ''}` });
    } else if (ev.type === 'item.started' && ev.item) {
      const item = ev.item;
      if (item.type === 'command_execution' && item.command) {
        out.push({ kind: 'command', icon: '🔧', text: `执行命令: ${summarizeInline(item.command, 120)}` });
      } else if ((item.type === 'mcp_tool_call' || item.type === 'tool_call') && (item.name || item.tool)) {
        const hint = summarizeToolInput(item.arguments || item.input);
        out.push({ kind: 'tool', icon: '🔧', text: `调用工具 ${item.name || item.tool}${hint ? `: ${hint}` : ''}` });
      }
    } else if (ev.type === 'item.completed' && ev.item) {
      const item = ev.item;
      if (item.type === 'reasoning') {
        const text = summarizeInline(item.text || extractTextContent(item), 140);
        if (text) out.push({ kind: 'thinking', icon: '💭', text });
      } else if (item.type === 'command_execution' && item.command) {
        const code = typeof item.exit_code === 'number' ? item.exit_code : 0;
        out.push({
          kind: code === 0 ? 'command' : 'error',
          icon: code === 0 ? '✅' : '❌',
          text: `命令${code === 0 ? '完成' : '失败'} (exit ${code}): ${summarizeInline(item.command, 100)}`
        });
      } else if (item.type === 'file_change') {
        const changes = Array.isArray(item.changes)
          ? item.changes.map((c) => `${c.kind ? `${c.kind} ` : ''}${c.path || ''}`.trim()).filter(Boolean)
          : (item.path ? [item.path] : []);
        out.push({
          kind: 'file',
          icon: '✏️',
          text: `文件变更: ${summarizeInline(changes.join(', ') || '已更新文件', 120)}`
        });
      } else if (item.type === 'agent_message') {
        const text = summarizeInline(item.text || extractTextContent(item), 140);
        if (text) out.push({ kind: 'message', icon: '💬', text });
      }
    } else if (ev.type === 'turn.failed' || ev.type === 'error') {
      const msg = summarizeInline(ev.message || ev.error?.message || JSON.stringify(ev), 140);
      if (msg) out.push({ kind: 'error', icon: '❌', text: msg });
    }
    return out;
  }

  if (adapter === 'pi') {
    if (ev.type === 'agent_start') {
      out.push({ kind: 'start', icon: '🚀', text: '开始执行任务' });
    } else if (ev.type === 'tool_execution_start') {
      const name = ev.toolName || ev.name || 'tool';
      const hint = summarizeToolInput(ev.args || ev.input);
      out.push({ kind: 'tool', icon: '🔧', text: `工具 ${name}${hint ? `: ${hint}` : ''}` });
    } else if (ev.type === 'tool_execution_end' && ev.isError) {
      const name = ev.toolName || ev.name || 'tool';
      const msg = summarizeInline(extractTextContent(ev.result || ev.error), 110);
      out.push({ kind: 'error', icon: '❌', text: `工具失败 ${name}${msg ? `: ${msg}` : ''}` });
    } else if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
      const content = ev.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'thinking') {
            const t = summarizeInline(block.thinking || block.text, 140);
            if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
          } else if (block?.type === 'text') {
            const t = summarizeInline(block.text, 140);
            if (t) out.push({ kind: 'message', icon: '💬', text: t });
          }
        }
      } else {
        const t = summarizeInline(extractTextContent(ev.message), 140);
        if (t) out.push({ kind: 'message', icon: '💬', text: t });
      }
    }
    return out;
  }

  if (adapter === 'claude' || adapter === 'agy') {
    if (ev.event === 'init') {
      const sid = ev.conversation_id || ev.session_id || '';
      out.push({ kind: 'start', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
      return out;
    }
    if (ev.event === 'step_update' && ev.step_update && typeof ev.step_update === 'object') {
      const step = ev.step_update;
      const stype = step.step_type || '';
      const state = String(step.state || '').toUpperCase();
      if (stype === 'user_input' || stype === 'system_message' || stype === 'agent_response') {
        return out;
      }
      if (stype === 'thinking' || stype === 'reasoning') {
        const t = summarizeInline(step.text || step.thinking || step.summary, 140);
        if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
        return out;
      }
      const label = step.tool_name || step.name || stype || 'step';
      const hint = summarizeToolInput(step.tool_input || step.input || step.args || step.command || step.path || step.summary);
      if (state === 'ERROR' || state === 'FAILED') {
        const errText = summarizeInline(step.error || step.message || hint, 120);
        out.push({ kind: 'error', icon: '❌', text: `步骤失败 ${label}${errText ? `: ${errText}` : ''}` });
      } else if (state === 'ACTIVE' || state === 'RUNNING' || state === 'STARTED' || !state) {
        out.push({ kind: 'tool', icon: '🔧', text: `工具 ${label}${hint ? `: ${hint}` : ''}` });
      }
      return out;
    }
    if (ev.event === 'result' && ev.result && typeof ev.result === 'object') {
      const status = ev.result.status || 'SUCCESS';
      const resp = summarizeInline(ev.result.response || '', 140);
      if (status !== 'SUCCESS') {
        out.push({ kind: 'error', icon: '❌', text: `执行失败 (${status})${resp ? `: ${resp}` : ''}` });
      } else if (resp) {
        out.push({ kind: 'message', icon: '💬', text: resp });
      }
      return out;
    }

    if (ev.type === 'system' && ev.subtype === 'init') {
      const sid = ev.session_id || ev.sessionId || ev.conversation_id || ev.conversationId || '';
      out.push({ kind: 'start', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
    } else if (ev.type === 'assistant' && ev.message) {
      const content = ev.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'thinking') {
            const t = summarizeInline(block.thinking || block.text, 140);
            if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
          } else if (block?.type === 'tool_use') {
            const hint = summarizeToolInput(block.input || block.args);
            out.push({ kind: 'tool', icon: '🔧', text: `工具 ${block.name || 'tool'}${hint ? `: ${hint}` : ''}` });
          } else if (block?.type === 'text') {
            const t = summarizeInline(block.text, 140);
            if (t) out.push({ kind: 'message', icon: '💬', text: t });
          }
        }
      } else {
        const t = summarizeInline(extractTextContent(ev.message), 140);
        if (t) out.push({ kind: 'message', icon: '💬', text: t });
      }
    } else if (ev.type === 'tool_use' || ev.type === 'tool_call' || ev.type === 'tool_execution_start') {
      const name = ev.name || ev.tool_name || ev.toolName || 'tool';
      const hint = summarizeToolInput(ev.input || ev.args || ev.arguments);
      out.push({ kind: 'tool', icon: '🔧', text: `工具 ${name}${hint ? `: ${hint}` : ''}` });
    } else if (ev.type === 'tool_result' && (ev.is_error || ev.isError)) {
      const msg = summarizeInline(extractTextContent(ev.content || ev.error || ev.result), 120);
      out.push({ kind: 'error', icon: '❌', text: `工具报错${msg ? `: ${msg}` : ''}` });
    } else if (ev.type === 'thinking' || ev.type === 'reasoning') {
      const t = summarizeInline(ev.thinking || ev.text || ev.content, 140);
      if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
    } else if (ev.type === 'result') {
      const summary = summarizeInline(ev.result || ev.response || extractTextContent(ev), 140);
      if (ev.is_error || ev.isError) {
        out.push({ kind: 'error', icon: '❌', text: `执行失败${summary ? `: ${summary}` : ''}` });
      } else if (summary) {
        out.push({ kind: 'message', icon: '💬', text: summary });
      }
    }
    return out;
  }

  if (adapter === 'opencode') {
    if (ev.type === 'step_start') {
      out.push({ kind: 'start', icon: '🚀', text: '开始新步骤' });
    } else if (ev.type === 'tool_use') {
      const name = ev.part?.tool || ev.tool || ev.name || 'tool';
      const hint = summarizeToolInput(ev.part?.state?.input || ev.part?.input || ev.input);
      out.push({ kind: 'tool', icon: '🔧', text: `工具 ${name}${hint ? `: ${hint}` : ''}` });
    } else if (ev.type === 'reasoning') {
      const t = summarizeInline(ev.part?.text || ev.text, 140);
      if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
    } else if (ev.type === 'text') {
      const t = summarizeInline(ev.part?.text || ev.text, 140);
      if (t) out.push({ kind: 'message', icon: '💬', text: t });
    }
    return out;
  }

  // Generic JSON fallback (custom adapters)
  const genericText = summarizeInline(ev.message || ev.result || ev.response || extractTextContent(ev), 140);
  if (genericText) {
    out.push({ kind: 'info', icon: '📝', text: genericText });
  }
  return out;
}

export function formatProgressLine({ agentId, round, elapsedMs, icon, text, taskId = null }) {
  const actor = taskId ? `${taskId}/${agentId}` : agentId;
  return `[${actor} #${round} ${formatElapsed(elapsedMs)}] ${icon} ${text}`;
}

export function quoteCmdArg(arg) {
  const str = String(arg);
  if (str.length === 0) return '""';
  // Escape double quotes and percent signs for cmd.exe
  const escaped = str.replace(/"/g, '\\"').replace(/%/g, '%%');
  if (/[\s"&|<>^()!%]/.test(str)) {
    return `"${escaped}"`;
  }
  return escaped;
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  } else {
    try {
      child.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 1500).unref();
  }
}

export function spawnWorkerProcess({
  resolvedPath,
  args,
  cwd,
  stdinText = null,
  timeoutMs = 900_000,
  env = process.env,
  onStdoutLine = null,
  onStderrLine = null,
  heartbeatMs = 0,
  onHeartbeat = null
}) {
  return new Promise((resolve) => {
    const ext = path.extname(resolvedPath).toLowerCase();
    let child;

    if (process.platform === 'win32' && ext === '.ps1') {
      const psExe = resolveCommand('pwsh', { envPath: env.PATH || env.Path || '', platform: 'win32' }) || 'powershell.exe';
      child = spawn(
        psExe,
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolvedPath, ...args],
        {
          cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true
        }
      );
    } else if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
      const cmdLine = [quoteCmdArg(resolvedPath), ...args.map(quoteCmdArg)].join(' ');
      child = spawn(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `"${cmdLine}"`],
        {
          cwd,
          env,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          windowsVerbatimArguments: true
        }
      );
    } else {
      child = spawn(resolvedPath, args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true
      });
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutLineBuf = '';
    let stderrLineBuf = '';
    let timedOut = false;
    let lastActivityAt = Date.now();

    const flushLines = (buf, cb) => {
      if (!cb) return '';
      const parts = buf.split(/\r?\n/);
      const remainder = parts.pop();
      for (const line of parts) {
        cb(line);
      }
      return remainder;
    };

    child.stdout.on('data', (chunk) => {
      stdoutChunks.push(chunk);
      lastActivityAt = Date.now();
      if (onStdoutLine) {
        stdoutLineBuf += chunk.toString('utf8');
        stdoutLineBuf = flushLines(stdoutLineBuf, onStdoutLine);
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrChunks.push(chunk);
      lastActivityAt = Date.now();
      if (onStderrLine) {
        stderrLineBuf += chunk.toString('utf8');
        stderrLineBuf = flushLines(stderrLineBuf, onStderrLine);
      }
    });

    let heartbeatTimer = null;
    if (heartbeatMs > 0 && onHeartbeat) {
      heartbeatTimer = setInterval(() => {
        if (Date.now() - lastActivityAt >= heartbeatMs) {
          onHeartbeat();
          lastActivityAt = Date.now();
        }
      }, Math.min(heartbeatMs, 5000));
      heartbeatTimer.unref();
    }

    const clearTimers = () => {
      clearTimeout(timer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimers();
      resolve({
        exitCode: 1,
        timedOut: false,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${err.message}`.trim()
      });
    });

    child.on('close', (code) => {
      clearTimers();
      if (onStdoutLine && stdoutLineBuf.trim()) {
        onStdoutLine(stdoutLineBuf);
      }
      if (onStderrLine && stderrLineBuf.trim()) {
        onStderrLine(stderrLineBuf);
      }
      resolve({
        exitCode: typeof code === 'number' ? code : (timedOut ? 124 : 1),
        timedOut,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8')
      });
    });

    if (stdinText !== null && stdinText !== undefined) {
      child.stdin.write(stdinText, 'utf8');
    }
    child.stdin.end();
  });
}

function parseGitPorcelain(cwd) {
  const res = runGit(['status', '--porcelain=v1', '-uall', '-z'], cwd);
  const entries = new Map();
  if (res.status !== 0 || !res.stdout) return entries;

  const tokens = res.stdout.split('\0').filter((t) => t.length > 0);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    const status = token.slice(0, 2);
    const filePath = token.slice(3);
    entries.set(filePath, status);
    if (status.startsWith('R') || status.startsWith('C')) {
      i += 1; // skip original path token
    }
  }
  return entries;
}

function hashFileOrDiff(cwd, relPath, status) {
  if (status === '??') {
    const full = path.join(cwd, relPath);
    if (!fs.existsSync(full)) return 'missing';
    try {
      const stat = fs.statSync(full);
      if (stat.isDirectory()) return 'dir';
      return crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
    } catch {
      return 'unreadable';
    }
  }
  const diffRes = runGit(['diff', 'HEAD', '--', relPath], cwd);
  return crypto.createHash('sha256').update(diffRes.stdout || '').digest('hex');
}

export function captureGitBaseline(cwd) {
  if (!checkIsGitRepo(cwd)) {
    return { isGitRepo: false, entries: {} };
  }
  const statusMap = parseGitPorcelain(cwd);
  const entries = {};
  for (const [relPath, status] of statusMap.entries()) {
    entries[relPath] = {
      status,
      hash: hashFileOrDiff(cwd, relPath, status)
    };
  }
  return { isGitRepo: true, entries };
}

export function collectGitChanges(cwd, baseline, diffPatchPath = null) {
  if (!checkIsGitRepo(cwd)) {
    return {
      isGitRepo: false,
      changedFiles: [],
      newUntrackedFiles: [],
      preExistingDirtyFiles: [],
      diffStat: '',
      diffFile: null
    };
  }

  const currentMap = parseGitPorcelain(cwd);
  const baselineEntries = baseline?.entries || {};
  const changedFiles = [];
  const newUntrackedFiles = [];
  const preExistingDirtyFiles = [];

  for (const [relPath, status] of currentMap.entries()) {
    const prev = baselineEntries[relPath];
    const currentHash = hashFileOrDiff(cwd, relPath, status);
    if (!prev) {
      if (status === '??') {
        newUntrackedFiles.push(relPath);
      } else {
        changedFiles.push(relPath);
      }
    } else if (prev.status !== status || prev.hash !== currentHash) {
      changedFiles.push(relPath);
    } else {
      preExistingDirtyFiles.push(relPath);
    }
  }

  for (const prevPath of Object.keys(baselineEntries)) {
    if (!currentMap.has(prevPath)) {
      changedFiles.push(prevPath);
    }
  }

  const trackedChanged = changedFiles.filter((f) => currentMap.get(f) !== '??');
  const statRes = trackedChanged.length > 0
    ? runGit(['diff', 'HEAD', '--stat', '--', ...trackedChanged], cwd)
    : { stdout: '' };
  const diffRes = trackedChanged.length > 0
    ? runGit(['diff', 'HEAD', '--', ...trackedChanged], cwd)
    : { stdout: '' };
  let patchBody = diffRes.stdout || '';

  const untrackedToInclude = [
    ...newUntrackedFiles,
    ...changedFiles.filter((f) => currentMap.get(f) === '??')
  ];
  for (const untracked of untrackedToInclude) {
    const full = path.join(cwd, untracked);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const content = fs.readFileSync(full, 'utf8');
      patchBody += `\n--- /dev/null\n+++ b/${untracked}\n${content
        .split(/\r?\n/)
        .map((line) => `+${line}`)
        .join('\n')}\n`;
    }
  }

  if (diffPatchPath) {
    fs.writeFileSync(diffPatchPath, patchBody, 'utf8');
  }

  return {
    isGitRepo: true,
    changedFiles: Array.from(new Set(changedFiles)).sort(),
    newUntrackedFiles: Array.from(new Set(newUntrackedFiles)).sort(),
    preExistingDirtyFiles: Array.from(new Set(preExistingDirtyFiles)).sort(),
    diffStat: (statRes.stdout || '').trim(),
    diffFile: diffPatchPath
  };
}

function seedWorktreeFromWorkspace(mainCwd, worktreeDir) {
  const dirtyMap = parseGitPorcelain(mainCwd);
  const seededFiles = [];
  for (const [relPath, status] of dirtyMap.entries()) {
    const src = path.join(mainCwd, relPath);
    const dest = path.join(worktreeDir, relPath);
    if (status.includes('D') || !fs.existsSync(src)) {
      if (fs.existsSync(dest)) {
        fs.rmSync(dest, { force: true });
      }
      seededFiles.push(relPath);
      continue;
    }
    try {
      const stat = fs.lstatSync(src);
      if (stat.isFile()) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        seededFiles.push(relPath);
      }
    } catch {
      // ignore unreadable or special entries
    }
  }
  return seededFiles.sort();
}

function readState(runId) {
  const runDir = path.join(getRunsBaseDir(), runId);
  const statePath = path.join(runDir, 'state.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`Run state not found for runId "${runId}" at ${statePath}`);
  }
  return { runDir, statePath, state: JSON.parse(fs.readFileSync(statePath, 'utf8')) };
}

function readBatchState(batchId) {
  const batchDir = path.join(getRunsBaseDir(), 'batches', batchId);
  const statePath = path.join(batchDir, 'batch-state.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`Batch state not found for batchId "${batchId}" at ${statePath}`);
  }
  return { batchDir, statePath, state: JSON.parse(fs.readFileSync(statePath, 'utf8')) };
}

function truncateText(text, maxChars = 4000) {
  if (!text || text.length <= maxChars) return text || '';
  return `${text.slice(0, maxChars)}\n... [truncated, ${text.length} total chars]`;
}

export async function runWorker({
  agentId,
  cwd,
  promptText,
  taskId = null,
  resumeRunId = null,
  isolation = null,
  permissionMode = null,
  timeoutSeconds = null,
  configPath = null,
  homeDir = os.homedir(),
  envPath = process.env.PATH || process.env.Path || '',
  platform = process.platform,
  streamProgress = false,
  onProgress = null,
  heartbeatMs = 15000
}) {
  const resolvedCwd = path.resolve(cwd);
  if (!fs.existsSync(resolvedCwd)) {
    throw new Error(`Workspace directory does not exist: ${resolvedCwd}`);
  }

  let runId = resumeRunId;
  let state;
  let runDir;
  let statePath;
  let round;
  let isResume = false;

  if (resumeRunId) {
    const loaded = readState(resumeRunId);
    runDir = loaded.runDir;
    statePath = loaded.statePath;
    state = loaded.state;
    round = state.round + 1;
    isResume = true;
    if (!agentId) agentId = state.agentId;
  } else {
    runId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    runDir = path.join(getRunsBaseDir(), runId);
    statePath = path.join(runDir, 'state.json');
    fs.mkdirSync(runDir, { recursive: true });
    round = 1;
  }

  const detection = detectAgents({
    cwd: resolvedCwd,
    configPath,
    homeDir,
    envPath,
    platform
  });

  const agentEntry = detection.agents.find((a) => a.id === agentId);
  if (!agentEntry) {
    const unavailableMatch = detection.unavailable.find((u) => u.id === agentId);
    const reason = unavailableMatch ? unavailableMatch.reason : 'Not defined in built-in adapters, profiles, or customAgents';
    throw new Error(`Agent "${agentId}" is unavailable: ${reason}`);
  }

  const effectiveIsolation = isResume
    ? state.isolation
    : (isolation || detection.defaults.isolation || 'workspace');
  const effectivePermission = permissionMode || detection.defaults.permissionMode || 'workspace-write';
  const effectiveTimeoutSec = Number(timeoutSeconds || detection.defaults.timeoutSeconds || 900);

  let execCwd = isResume ? state.execCwd : resolvedCwd;
  let worktreeDir = isResume ? state.worktreeDir : null;
  let mainBaselineAtStart = isResume ? (state.mainBaselineAtStart || null) : null;
  let seededDirtyFiles = isResume ? (state.seededDirtyFiles || []) : [];

  if (!isResume && effectiveIsolation === 'worktree') {
    if (!detection.isGitRepo) {
      throw new Error('Worktree isolation requires a Git repository.');
    }
    mainBaselineAtStart = captureGitBaseline(resolvedCwd);
    worktreeDir = path.join(runDir, 'worktree');
    const wtRes = runGit(['worktree', 'add', '--detach', worktreeDir, 'HEAD'], resolvedCwd);
    if (wtRes.status !== 0) {
      throw new Error(`Failed to create git worktree: ${wtRes.stderr || wtRes.stdout}`);
    }
    seededDirtyFiles = seedWorktreeFromWorkspace(resolvedCwd, worktreeDir);
    execCwd = worktreeDir;
  }

  const promptFile = path.join(runDir, `round-${round}-prompt.md`);
  const lastMessageFile = path.join(runDir, `round-${round}-last-message.txt`);
  const stdoutLogPath = path.join(runDir, `round-${round}-stdout.log`);
  const stderrLogPath = path.join(runDir, `round-${round}-stderr.log`);
  const progressLogPath = path.join(runDir, `round-${round}-progress.log`);
  const diffPatchPath = path.join(runDir, `round-${round}-diff.patch`);

  fs.writeFileSync(promptFile, promptText, 'utf8');
  fs.writeFileSync(progressLogPath, '', 'utf8');

  const baseline = captureGitBaseline(execCwd);
  const initialBaseline = isResume ? (state.initialBaseline || baseline) : baseline;
  const effectiveTaskId = taskId || (isResume ? state.taskId || null : null);
  const invocation = buildInvocation({
    agentEntry,
    promptText,
    promptFile,
    lastMessageFile,
    cwd: execCwd,
    permissionMode: effectivePermission,
    isResume,
    sessionId: isResume ? state.sessionId : null
  });

  const startMs = Date.now();
  const activityLog = [];
  const emitProgress = (kind, icon, text, { record = true } = {}) => {
    const elapsedMs = Date.now() - startMs;
    const line = formatProgressLine({
      agentId: agentEntry.id,
      round,
      elapsedMs,
      icon,
      text,
      taskId: effectiveTaskId
    });
    if (record) {
      activityLog.push({
        elapsedMs,
        elapsed: formatElapsed(elapsedMs),
        kind,
        text
      });
    }
    try {
      fs.appendFileSync(progressLogPath, `${line}\n`, 'utf8');
    } catch {
      // ignore log append failure
    }
    if (streamProgress) {
      process.stderr.write(`${line}\n`);
    }
    if (typeof onProgress === 'function') {
      onProgress({ elapsedMs, kind, icon, text, line, taskId: effectiveTaskId, agentId: agentEntry.id });
    }
  };

  emitProgress('start', '▶️', `启动 ${agentEntry.id} (${execCwd})${isResume ? ' [resume]' : ''}`);

  const proc = await spawnWorkerProcess({
    resolvedPath: agentEntry.resolvedPath,
    args: invocation.args,
    cwd: execCwd,
    stdinText: invocation.stdinText,
    timeoutMs: effectiveTimeoutSec * 1000,
    onStdoutLine: (line) => {
      const events = extractLiveEvents(agentEntry.adapter, line);
      for (const item of events) {
        emitProgress(item.kind, item.icon, item.text);
      }
    },
    onStderrLine: (line) => {
      const summary = summarizeInline(line, 160);
      if (summary) {
        emitProgress('stderr', '⚠️', summary);
      }
    },
    heartbeatMs: (streamProgress || onProgress) ? heartbeatMs : 0,
    onHeartbeat: () => {
      emitProgress('heartbeat', '⏳', '正在思考/执行中...', { record: false });
    }
  });
  const durationMs = Date.now() - startMs;

  fs.writeFileSync(stdoutLogPath, proc.stdout, 'utf8');
  fs.writeFileSync(stderrLogPath, proc.stderr, 'utf8');

  const parsed = parseAdapterOutput({
    adapter: agentEntry.adapter,
    stdout: proc.stdout,
    lastMessageFile: invocation.usesLastMessageFile ? lastMessageFile : null,
    initialSessionId: invocation.sessionId || (isResume ? state.sessionId : null),
    customConfig: agentEntry.custom || null
  });

  if (parsed.lastMessage && !fs.existsSync(lastMessageFile)) {
    fs.writeFileSync(lastMessageFile, parsed.lastMessage, 'utf8');
  }

  const gitChanges = collectGitChanges(execCwd, baseline, diffPatchPath);

  emitProgress(
    proc.exitCode === 0 && !proc.timedOut ? 'done' : 'error',
    proc.exitCode === 0 && !proc.timedOut ? '🏁' : '❌',
    proc.timedOut
      ? `执行超时 (${effectiveTimeoutSec}s)`
      : `执行结束 (exit ${proc.exitCode}, 修改 ${gitChanges.changedFiles.length} 个文件, 新增 ${gitChanges.newUntrackedFiles.length} 个文件)`
  );

  const nextState = {
    runId,
    taskId: effectiveTaskId,
    agentId: agentEntry.id,
    adapter: agentEntry.adapter,
    sessionId: parsed.sessionId || null,
    cwd: resolvedCwd,
    execCwd,
    worktreeDir,
    isolation: effectiveIsolation,
    permissionMode: effectivePermission,
    round,
    initialBaseline,
    mainBaselineAtStart,
    seededDirtyFiles,
    worktreeCleaned: isResume ? Boolean(state.worktreeCleaned) : false,
    history: [
      ...(isResume && Array.isArray(state.history) ? state.history : []),
      {
        round,
        exitCode: proc.exitCode,
        timedOut: proc.timedOut,
        durationMs,
        sessionId: parsed.sessionId || null,
        changedFiles: gitChanges.changedFiles,
        newUntrackedFiles: gitChanges.newUntrackedFiles
      }
    ]
  };
  fs.writeFileSync(statePath, JSON.stringify(nextState, null, 2), 'utf8');

  return {
    ok: proc.exitCode === 0 && !proc.timedOut,
    runId,
    ...(effectiveTaskId ? { taskId: effectiveTaskId } : {}),
    round,
    agentId: agentEntry.id,
    adapter: agentEntry.adapter,
    sessionId: parsed.sessionId || null,
    isolation: effectiveIsolation,
    cwd: resolvedCwd,
    execCwd,
    exitCode: proc.exitCode,
    timedOut: proc.timedOut,
    durationMs,
    lastMessage: truncateText(parsed.lastMessage, 4000),
    stderrPreview: truncateText(proc.stderr.trim(), 1500),
    changedFiles: gitChanges.changedFiles,
    newUntrackedFiles: gitChanges.newUntrackedFiles,
    preExistingDirtyFiles: gitChanges.preExistingDirtyFiles,
    seededDirtyFiles,
    diffStat: gitChanges.diffStat,
    activityTotalSteps: activityLog.length,
    activityLog: activityLog.slice(-50),
    artifacts: {
      runDir,
      promptFile,
      lastMessageFile,
      stdoutLog: stdoutLogPath,
      stderrLog: stderrLogPath,
      progressLog: progressLogPath,
      diffFile: gitChanges.diffFile
    }
  };
}

export function getWorktreeNetChanges(runId) {
  const { runDir, state } = readState(runId);
  if (state.isolation !== 'worktree' || !state.worktreeDir) {
    throw new Error(`Run "${runId}" did not use worktree isolation.`);
  }
  if (!fs.existsSync(state.worktreeDir)) {
    throw new Error(`Worktree directory does not exist: ${state.worktreeDir}`);
  }

  const currentMap = parseGitPorcelain(state.worktreeDir);
  const initialEntries = state.initialBaseline?.entries || {};
  const addedOrModified = [];
  const deleted = [];

  for (const [relPath, status] of currentMap.entries()) {
    const prev = initialEntries[relPath];
    const currentHash = hashFileOrDiff(state.worktreeDir, relPath, status);
    const changedSinceSeed = !prev || prev.status !== status || prev.hash !== currentHash;
    if (!changedSinceSeed) continue;

    const src = path.join(state.worktreeDir, relPath);
    if (status.includes('D') || !fs.existsSync(src)) {
      deleted.push(relPath);
    } else {
      addedOrModified.push(relPath);
    }
  }

  // Handle files that were dirty at seed time and then deleted or reverted by the worker
  for (const prevPath of Object.keys(initialEntries)) {
    if (currentMap.has(prevPath)) continue;
    const src = path.join(state.worktreeDir, prevPath);
    if (fs.existsSync(src)) {
      addedOrModified.push(prevPath);
    } else {
      deleted.push(prevPath);
    }
  }

  return {
    runId,
    runDir,
    state,
    addedOrModified: Array.from(new Set(addedOrModified)).sort(),
    deleted: Array.from(new Set(deleted)).sort(),
    allTouched: Array.from(new Set([...addedOrModified, ...deleted])).sort()
  };
}

function findMainWorkspaceConflicts(mainCwd, touchedPaths, mainBaselineAtStart) {
  if (!checkIsGitRepo(mainCwd) || touchedPaths.length === 0) return [];
  const mainNow = captureGitBaseline(mainCwd);
  const baseEntries = mainBaselineAtStart?.entries || {};
  const conflicts = [];

  for (const relPath of touchedPaths) {
    const nowEntry = mainNow.entries[relPath];
    if (!nowEntry) continue;
    const startEntry = baseEntries[relPath];
    if (!startEntry || startEntry.status !== nowEntry.status || startEntry.hash !== nowEntry.hash) {
      conflicts.push(relPath);
    }
  }
  return conflicts.sort();
}

export function applyWorktree({ runId, force = false }) {
  const { runDir, state, addedOrModified, deleted, allTouched } = getWorktreeNetChanges(runId);
  if (allTouched.length === 0) {
    return { ok: true, runId, appliedFiles: [], deletedFiles: [], message: 'No changes in worktree.' };
  }

  if (!force) {
    const conflicts = findMainWorkspaceConflicts(state.cwd, allTouched, state.mainBaselineAtStart);
    if (conflicts.length > 0) {
      throw new Error(`Main workspace has uncommitted changes on conflicting paths: ${conflicts.join(', ')}. Pass --force to overwrite.`);
    }
  }

  const appliedFiles = [];
  const deletedFiles = [];

  for (const relPath of deleted) {
    const dest = path.join(state.cwd, relPath);
    if (fs.existsSync(dest)) {
      fs.rmSync(dest, { force: true });
    }
    deletedFiles.push(relPath);
  }

  for (const relPath of addedOrModified) {
    const src = path.join(state.worktreeDir, relPath);
    const dest = path.join(state.cwd, relPath);
    if (!fs.existsSync(src)) {
      if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
      deletedFiles.push(relPath);
    } else {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
      appliedFiles.push(relPath);
    }
  }

  return {
    ok: true,
    runId,
    runDir,
    cwd: state.cwd,
    worktreeDir: state.worktreeDir,
    appliedFiles: Array.from(new Set(appliedFiles)).sort(),
    deletedFiles: Array.from(new Set(deletedFiles)).sort()
  };
}

export function cleanWorktree({ runId }) {
  const { statePath, state } = readState(runId);
  if (!state.worktreeDir) {
    return { ok: true, runId, cleaned: false, message: 'No worktree associated with this run.' };
  }

  if (fs.existsSync(state.worktreeDir)) {
    const res = runGit(['worktree', 'remove', '--force', state.worktreeDir], state.cwd);
    if (res.status !== 0) {
      fs.rmSync(state.worktreeDir, { recursive: true, force: true });
      runGit(['worktree', 'prune'], state.cwd);
    }
  } else {
    runGit(['worktree', 'prune'], state.cwd);
  }

  state.worktreeCleaned = true;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return { ok: true, runId, cleaned: true, worktreeDir: state.worktreeDir };
}

export async function runBatch({
  cwd,
  tasks,
  concurrency = null,
  isolation = null,
  permissionMode = null,
  timeoutSeconds = null,
  configPath = null,
  homeDir = os.homedir(),
  envPath = process.env.PATH || process.env.Path || '',
  platform = process.platform,
  streamProgress = false,
  onProgress = null,
  heartbeatMs = 15000
}) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error('Batch requires a non-empty tasks array.');
  }

  const resolvedCwd = path.resolve(cwd);
  if (!fs.existsSync(resolvedCwd)) {
    throw new Error(`Workspace directory does not exist: ${resolvedCwd}`);
  }

  const detection = detectAgents({
    cwd: resolvedCwd,
    configPath,
    homeDir,
    envPath,
    platform
  });

  const normalizedTasks = [];
  const seenIds = new Set();
  for (let idx = 0; idx < tasks.length; idx += 1) {
    const raw = tasks[idx];
    if (!raw || typeof raw !== 'object') {
      throw new Error(`Invalid task at index ${idx}`);
    }
    const taskId = String(raw.id || `task-${idx + 1}`).trim();
    if (!taskId) throw new Error(`Empty task id at index ${idx}`);
    if (seenIds.has(taskId)) {
      throw new Error(`Duplicate task id "${taskId}" in batch manifest`);
    }
    seenIds.add(taskId);

    const agentId = raw.agent || raw.agentId;
    if (!agentId) {
      throw new Error(`Task "${taskId}" is missing "agent"`);
    }

    let promptText = raw.prompt || null;
    if (raw.promptFile) {
      promptText = fs.readFileSync(path.resolve(raw.promptFile), 'utf8');
    }
    if (!promptText) {
      throw new Error(`Task "${taskId}" is missing "prompt" or "promptFile"`);
    }

    normalizedTasks.push({
      taskId,
      agentId,
      promptText,
      permissionMode: raw.permissionMode || permissionMode || null,
      timeoutSeconds: raw.timeoutSeconds || timeoutSeconds || null
    });
  }

  const requestedIsolation = isolation || detection.defaults.parallelIsolation || 'worktree';
  let effectiveIsolation = requestedIsolation;
  let isolationFallback = null;
  if (effectiveIsolation === 'worktree' && !detection.isGitRepo) {
    effectiveIsolation = 'workspace';
    isolationFallback = 'non-git-workspace';
  }

  const maxConcurrency = Math.max(
    1,
    Number(concurrency || detection.defaults.maxConcurrency || 3)
  );
  const actualConcurrency = Math.min(maxConcurrency, normalizedTasks.length);

  const batchId = `batch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const batchDir = path.join(getRunsBaseDir(), 'batches', batchId);
  const batchProgressPath = path.join(batchDir, 'batch-progress.log');
  const batchStatePath = path.join(batchDir, 'batch-state.json');
  fs.mkdirSync(batchDir, { recursive: true });
  fs.writeFileSync(batchProgressPath, '', 'utf8');

  const startMs = Date.now();
  const emitBatchLine = (icon, text) => {
    const elapsedMs = Date.now() - startMs;
    const line = `[batch ${formatElapsed(elapsedMs)}] ${icon} ${text}`;
    try {
      fs.appendFileSync(batchProgressPath, `${line}\n`, 'utf8');
    } catch {
      // ignore
    }
    if (streamProgress) {
      process.stderr.write(`${line}\n`);
    }
    if (typeof onProgress === 'function') {
      onProgress({ elapsedMs, kind: 'batch', icon, text, line });
    }
  };

  emitBatchLine(
    '▶️',
    `启动并行批次 ${batchId} (${normalizedTasks.length} 个子任务, 并发上限 ${actualConcurrency}, 隔离模式 ${effectiveIsolation})`
  );

  const results = new Array(normalizedTasks.length);
  const activeTaskIds = new Set();
  let completedCount = 0;
  let nextIndex = 0;

  async function workerLoop() {
    while (true) {
      const idx = nextIndex;
      if (idx >= normalizedTasks.length) return;
      nextIndex += 1;

      const task = normalizedTasks[idx];
      activeTaskIds.add(task.taskId);
      try {
        const res = await runWorker({
          agentId: task.agentId,
          taskId: task.taskId,
          cwd: resolvedCwd,
          promptText: task.promptText,
          isolation: effectiveIsolation,
          permissionMode: task.permissionMode,
          timeoutSeconds: task.timeoutSeconds,
          configPath,
          homeDir,
          envPath,
          platform,
          streamProgress,
          heartbeatMs,
          onProgress: (entry) => {
            try {
              fs.appendFileSync(batchProgressPath, `${entry.line}\n`, 'utf8');
            } catch {
              // ignore
            }
            if (typeof onProgress === 'function') {
              onProgress(entry);
            }
          }
        });
        results[idx] = { taskId: task.taskId, ...res };
      } catch (err) {
        results[idx] = {
          ok: false,
          taskId: task.taskId,
          agentId: task.agentId,
          runId: null,
          isolation: effectiveIsolation,
          error: err.message,
          changedFiles: [],
          newUntrackedFiles: [],
          preExistingDirtyFiles: []
        };
      } finally {
        activeTaskIds.delete(task.taskId);
        completedCount += 1;
        const r = results[idx];
        const remaining = Array.from(activeTaskIds);
        const statusIcon = r.ok ? '✅' : '❌';
        const suffix = remaining.length > 0 ? `，进行中: ${remaining.join(', ')}` : '';
        emitBatchLine(
          statusIcon,
          `${task.taskId}/${task.agentId} ${r.ok ? '完成' : '失败'} (${completedCount}/${normalizedTasks.length})${suffix}`
        );
      }
    }
  }

  const runners = Array.from({ length: actualConcurrency }, () => workerLoop());
  await Promise.all(runners);

  const durationMs = Date.now() - startMs;

  // Compute cross-task file overlaps
  const fileOwners = new Map();
  for (const r of results) {
    const touched = new Set([...(r.changedFiles || []), ...(r.newUntrackedFiles || [])]);
    for (const relPath of touched) {
      if (!fileOwners.has(relPath)) fileOwners.set(relPath, []);
      fileOwners.get(relPath).push(r.taskId);
    }
  }
  const overlappingFiles = [];
  for (const [relPath, owners] of fileOwners.entries()) {
    if (owners.length > 1) {
      overlappingFiles.push({ path: relPath, tasks: owners.sort() });
    }
  }
  overlappingFiles.sort((a, b) => a.path.localeCompare(b.path));

  const succeeded = results.filter((r) => r.ok).length;
  const failed = results.length - succeeded;

  const batchState = {
    batchId,
    cwd: resolvedCwd,
    isolation: effectiveIsolation,
    isolationFallback,
    concurrency: actualConcurrency,
    createdAt: new Date().toISOString(),
    cleaned: false,
    tasks: results.map((r) => ({
      taskId: r.taskId,
      agentId: r.agentId,
      runId: r.runId || null,
      ok: Boolean(r.ok),
      execCwd: r.execCwd || null
    }))
  };
  fs.writeFileSync(batchStatePath, JSON.stringify(batchState, null, 2), 'utf8');

  emitBatchLine(
    failed === 0 ? '🏁' : '⚠️',
    `批次 ${batchId} 结束 (${succeeded}/${results.length} 成功${overlappingFiles.length ? `, ${overlappingFiles.length} 个重叠文件` : ''})`
  );

  return {
    ok: failed === 0,
    batchId,
    cwd: resolvedCwd,
    isolation: effectiveIsolation,
    ...(isolationFallback ? { isolationFallback } : {}),
    concurrency: actualConcurrency,
    durationMs,
    summary: {
      total: results.length,
      succeeded,
      failed,
      overlappingFileCount: overlappingFiles.length
    },
    overlappingFiles,
    tasks: results,
    artifacts: {
      batchDir,
      batchStateFile: batchStatePath,
      progressLog: batchProgressPath
    }
  };
}

export function applyBatch({ batchId, taskIds = null, force = false }) {
  const { batchDir, state } = readBatchState(batchId);
  if (state.isolation !== 'worktree') {
    return {
      ok: true,
      applied: false,
      batchId,
      message: `Batch "${batchId}" ran in "${state.isolation}" mode; changes are already in the main workspace.`
    };
  }

  const filterSet = Array.isArray(taskIds) && taskIds.length > 0 ? new Set(taskIds) : null;
  const selected = [];
  const skippedTasks = [];

  for (const t of state.tasks) {
    if (filterSet && !filterSet.has(t.taskId)) continue;
    if (!t.runId) {
      skippedTasks.push({ taskId: t.taskId, runId: null, reason: 'task did not produce a runId' });
      continue;
    }
    const { state: runState } = readState(t.runId);
    const lastRound = Array.isArray(runState.history) && runState.history.length > 0
      ? runState.history[runState.history.length - 1]
      : null;
    const latestOk = lastRound ? (lastRound.exitCode === 0 && !lastRound.timedOut) : Boolean(t.ok);
    if (!filterSet && !force && !latestOk) {
      skippedTasks.push({ taskId: t.taskId, runId: t.runId, reason: 'latest round failed' });
      continue;
    }
    selected.push(t);
  }

  if (selected.length === 0) {
    return {
      ok: false,
      applied: false,
      batchId,
      batchDir,
      cwd: state.cwd,
      skippedTasks,
      message: `No eligible worktree tasks to apply in batch "${batchId}".`
    };
  }

  // Gather live net changes for each selected task (reflects any subsequent --resume-run rework!)
  const taskChanges = selected.map((t) => {
    const net = getWorktreeNetChanges(t.runId);
    return { taskId: t.taskId, agentId: t.agentId, ...net };
  });

  // 1. Cross-task file overlap preflight
  const fileOwners = new Map();
  for (const tc of taskChanges) {
    for (const relPath of tc.allTouched) {
      if (!fileOwners.has(relPath)) fileOwners.set(relPath, []);
      fileOwners.get(relPath).push({
        taskId: tc.taskId,
        agentId: tc.agentId,
        runId: tc.runId,
        worktreeDir: tc.state.worktreeDir,
        filePath: path.join(tc.state.worktreeDir, relPath)
      });
    }
  }

  const conflicts = [];
  for (const [relPath, owners] of fileOwners.entries()) {
    if (owners.length > 1) {
      conflicts.push({ path: relPath, kind: 'cross-task', tasks: owners });
    }
  }

  // 2. Main-workspace concurrent-edit preflight (unless --force)
  if (!force) {
    for (const tc of taskChanges) {
      const mainConflicts = findMainWorkspaceConflicts(
        tc.state.cwd,
        tc.allTouched,
        tc.state.mainBaselineAtStart
      );
      for (const relPath of mainConflicts) {
        conflicts.push({
          path: relPath,
          kind: 'main-workspace',
          tasks: [
            {
              taskId: tc.taskId,
              agentId: tc.agentId,
              runId: tc.runId,
              worktreeDir: tc.state.worktreeDir,
              filePath: path.join(tc.state.worktreeDir, relPath)
            }
          ]
        });
      }
    }
  }

  if (conflicts.length > 0) {
    conflicts.sort((a, b) => a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind));
    return {
      ok: false,
      applied: false,
      batchId,
      batchDir,
      cwd: state.cwd,
      conflicts,
      message: `Found ${conflicts.length} conflicting file(s). Main workspace was left untouched; inspect each worktree copy and merge manually (or apply non-conflicting tasks via --tasks).`
    };
  }

  // Zero conflicts -> apply every selected task cleanly
  const appliedTasks = [];
  const allAppliedFiles = new Set();
  const allDeletedFiles = new Set();

  for (const tc of taskChanges) {
    const res = applyWorktree({ runId: tc.runId, force: true });
    appliedTasks.push({
      taskId: tc.taskId,
      agentId: tc.agentId,
      runId: tc.runId,
      appliedFiles: res.appliedFiles,
      deletedFiles: res.deletedFiles
    });
    for (const f of res.appliedFiles) allAppliedFiles.add(f);
    for (const f of res.deletedFiles) allDeletedFiles.add(f);
  }

  return {
    ok: true,
    applied: true,
    batchId,
    batchDir,
    cwd: state.cwd,
    appliedTasks,
    ...(skippedTasks.length > 0 ? { skippedTasks } : {}),
    appliedFiles: Array.from(allAppliedFiles).sort(),
    deletedFiles: Array.from(allDeletedFiles).sort()
  };
}

export function cleanBatch({ batchId }) {
  const { statePath, state } = readBatchState(batchId);
  const cleanedTasks = [];
  for (const t of state.tasks) {
    if (!t.runId) {
      cleanedTasks.push({ taskId: t.taskId, runId: null, cleaned: false });
      continue;
    }
    const res = cleanWorktree({ runId: t.runId });
    cleanedTasks.push({ taskId: t.taskId, runId: t.runId, cleaned: res.cleaned });
  }
  state.cleaned = true;
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  return {
    ok: true,
    batchId,
    cleanedTasks
  };
}

function parseCliFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    if (key === 'force' || key === 'help' || key === 'quiet') {
      flags[key] = true;
    } else {
      if (i + 1 >= args.length) {
        throw new Error(`Missing value for --${key}`);
      }
      flags[key] = args[i + 1];
      i += 1;
    }
  }
  return flags;
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    console.log(
      [
        'Usage:',
        '  dispatch.mjs detect [--cwd <dir>] [--config <path>]',
        '  dispatch.mjs run --agent <id> --cwd <dir> (--prompt-file <path> | --prompt <text>) [--task-id <id>] [--resume-run <runId>] [--isolation workspace|worktree] [--permission workspace-write|danger-full-access] [--timeout <sec>] [--config <path>] [--quiet]',
        '  dispatch.mjs run-batch --manifest <path> [--cwd <dir>] [--concurrency <n>] [--isolation worktree|workspace] [--permission workspace-write|danger-full-access] [--timeout <sec>] [--config <path>] [--quiet]',
        '  dispatch.mjs diff --run-id <runId>',
        '  dispatch.mjs worktree-apply --run-id <runId> [--force]',
        '  dispatch.mjs worktree-clean --run-id <runId>',
        '  dispatch.mjs batch-apply --batch-id <batchId> [--tasks <id1,id2>] [--force]',
        '  dispatch.mjs batch-clean --batch-id <batchId>'
      ].join('\n')
    );
    return;
  }

  const flags = parseCliFlags(rest);

  if (subcommand === 'detect') {
    const result = detectAgents({
      cwd: flags.cwd || process.cwd(),
      configPath: flags.config || null
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (subcommand === 'run') {
    if (!flags.agent && !flags['resume-run']) {
      throw new Error('Missing --agent (or --resume-run)');
    }
    if (!flags.cwd) {
      throw new Error('Missing --cwd');
    }
    let promptText = flags.prompt || null;
    if (flags['prompt-file']) {
      promptText = fs.readFileSync(path.resolve(flags['prompt-file']), 'utf8');
    }
    if (!promptText) {
      throw new Error('Missing --prompt-file or --prompt');
    }

    const result = await runWorker({
      agentId: flags.agent || null,
      taskId: flags['task-id'] || null,
      cwd: flags.cwd,
      promptText,
      resumeRunId: flags['resume-run'] || null,
      isolation: flags.isolation || null,
      permissionMode: flags.permission || null,
      timeoutSeconds: flags.timeout ? Number(flags.timeout) : null,
      configPath: flags.config || null,
      streamProgress: !flags.quiet
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (subcommand === 'run-batch') {
    if (!flags.manifest) {
      throw new Error('Missing --manifest <path>');
    }
    const manifestPath = path.resolve(flags.manifest);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const batchCwd = flags.cwd || manifest.cwd;
    if (!batchCwd) {
      throw new Error('Missing --cwd (or "cwd" in manifest)');
    }
    const manifestDir = path.dirname(manifestPath);
    const resolvedTasks = (manifest.tasks || []).map((t) => ({
      ...t,
      promptFile: t.promptFile ? path.resolve(manifestDir, t.promptFile) : null
    }));

    const result = await runBatch({
      cwd: batchCwd,
      tasks: resolvedTasks,
      concurrency: flags.concurrency ? Number(flags.concurrency) : (manifest.concurrency || null),
      isolation: flags.isolation || manifest.isolation || null,
      permissionMode: flags.permission || manifest.permissionMode || null,
      timeoutSeconds: flags.timeout ? Number(flags.timeout) : (manifest.timeoutSeconds || null),
      configPath: flags.config || manifest.configPath || null,
      streamProgress: !flags.quiet
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (subcommand === 'batch-apply') {
    if (!flags['batch-id']) throw new Error('Missing --batch-id');
    const taskIds = flags.tasks
      ? flags.tasks.split(',').map((s) => s.trim()).filter(Boolean)
      : null;
    const result = applyBatch({
      batchId: flags['batch-id'],
      taskIds,
      force: Boolean(flags.force)
    });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (subcommand === 'batch-clean') {
    if (!flags['batch-id']) throw new Error('Missing --batch-id');
    const result = cleanBatch({ batchId: flags['batch-id'] });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (subcommand === 'diff') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    const { runDir, state } = readState(flags['run-id']);
    const patchPath = path.join(runDir, 'latest-diff.patch');
    const diffSummary = collectGitChanges(state.execCwd, { isGitRepo: true, entries: {} }, patchPath);
    console.log(JSON.stringify({ runId: state.runId, execCwd: state.execCwd, ...diffSummary }, null, 2));
    return;
  }

  if (subcommand === 'worktree-apply') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    const result = applyWorktree({ runId: flags['run-id'], force: Boolean(flags.force) });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (subcommand === 'worktree-clean') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    const result = cleanWorktree({ runId: flags['run-id'] });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  throw new Error(`Unknown subcommand: ${subcommand}`);
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  const eq = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  try {
    return eq(fs.realpathSync(process.argv[1]), fs.realpathSync(__filename));
  } catch {
    return eq(path.resolve(process.argv[1]), __filename);
  }
})();

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
