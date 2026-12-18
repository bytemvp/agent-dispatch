#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILTIN_ADAPTERS,
  buildInvocation,
  parseAdapterOutput,
  extractLiveEvents
} from './adapters/index.mjs';
import { summarizeInline } from './adapters/shared.mjs';
import {
  appendStructuredEvent,
  getBatchDir,
  getEventsFilePath,
  getLastEventSeq,
  getRunDir,
  getRunsBaseDir,
  readControlState,
  readStructuredEvents,
  requestAbortBatch,
  requestAbortRun,
  safeWriteJson
} from './event-store.mjs';
import {
  DEFAULT_IDLE_TIMEOUT_SEC,
  DEFAULT_UI_PORT,
  ensureMonitorDaemon
} from './monitor.mjs';
import { startStdioServer } from './mcp-server.mjs';

export {
  BUILTIN_ADAPTERS,
  buildInvocation,
  parseAdapterOutput,
  extractLiveEvents,
  getRunsBaseDir,
  requestAbortRun,
  requestAbortBatch,
  readStructuredEvents,
  ensureMonitorDaemon
};

const __filename = fileURLToPath(import.meta.url);

export const DEFAULT_CONFIG = {
  defaults: {
    maxAutoFixRounds: 2,
    permissionMode: 'workspace-write',
    isolation: 'workspace',
    parallelIsolation: 'worktree',
    maxConcurrency: 3,
    timeoutSeconds: 900,
    hideBuiltins: [],
    ui: {
      enabled: true,
      autoOpen: true,
      port: DEFAULT_UI_PORT,
      idleTimeoutSeconds: DEFAULT_IDLE_TIMEOUT_SEC
    }
  },
  profiles: {},
  customAgents: []
};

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
    defaults: {
      ...DEFAULT_CONFIG.defaults,
      hideBuiltins: [...DEFAULT_CONFIG.defaults.hideBuiltins],
      ui: { ...DEFAULT_CONFIG.defaults.ui }
    },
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
          : merged.defaults.hideBuiltins,
        ui: {
          ...merged.defaults.ui,
          ...(cfg.defaults.ui && typeof cfg.defaults.ui === 'object' ? cfg.defaults.ui : {})
        }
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

export function formatElapsed(ms) {
  const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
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
  onHeartbeat = null,
  onSpawn = null,
  checkAbort = null,
  abortPollMs = 400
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
    let aborted = false;
    let lastActivityAt = Date.now();

    if (typeof onSpawn === 'function' && child.pid) {
      try {
        onSpawn(child.pid);
      } catch {
        // ignore callback error
      }
    }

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

    let abortTimer = null;
    if (typeof checkAbort === 'function' && abortPollMs > 0) {
      abortTimer = setInterval(() => {
        try {
          if (!aborted && checkAbort()) {
            aborted = true;
            killProcessTree(child);
          }
        } catch {
          // ignore abort check error
        }
      }, abortPollMs);
      abortTimer.unref();
    }

    const clearTimers = () => {
      clearTimeout(timer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (abortTimer) clearInterval(abortTimer);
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
        aborted,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: `${Buffer.concat(stderrChunks).toString('utf8')}\n${err.message}`.trim()
      });
    });

    child.on('close', (code) => {
      clearTimers();
      if (!aborted && typeof checkAbort === 'function') {
        try {
          if (checkAbort()) aborted = true;
        } catch {
          // ignore
        }
      }
      if (onStdoutLine && stdoutLineBuf.trim()) {
        onStdoutLine(stdoutLineBuf);
      }
      if (onStderrLine && stderrLineBuf.trim()) {
        onStderrLine(stderrLineBuf);
      }
      resolve({
        exitCode: aborted ? 130 : (typeof code === 'number' ? code : (timedOut ? 124 : 1)),
        timedOut,
        aborted,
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
  runId: requestedRunId = null,
  batchId = null,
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
  heartbeatMs = 15000,
  uiMode = 'off'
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
    runId = requestedRunId || `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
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
  const effectiveBatchId = batchId || (isResume ? state.batchId || null : null);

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
  const eventsLogPath = getEventsFilePath(runDir);
  const diffPatchPath = path.join(runDir, `round-${round}-diff.patch`);

  fs.writeFileSync(promptFile, promptText, 'utf8');
  fs.writeFileSync(progressLogPath, '', 'utf8');

  // Clear any prior abort flag on fresh resume round
  const controlPath = path.join(runDir, 'control.json');
  if (fs.existsSync(controlPath)) {
    try {
      fs.unlinkSync(controlPath);
    } catch {
      // ignore
    }
  }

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
  const startedAtIso = new Date(startMs).toISOString();
  const promptPreview = summarizeInline(promptText, 160);
  let eventSeq = isResume ? getLastEventSeq(runDir) : 0;
  let lastStateFlushMs = 0;

  const liveState = {
    runId,
    batchId: effectiveBatchId,
    taskId: effectiveTaskId,
    agentId: agentEntry.id,
    adapter: agentEntry.adapter,
    sessionId: isResume ? (state.sessionId || null) : null,
    cwd: resolvedCwd,
    execCwd,
    worktreeDir,
    isolation: effectiveIsolation,
    permissionMode: effectivePermission,
    round,
    status: 'running',
    runnerPid: process.pid,
    workerPid: null,
    startedAt: startedAtIso,
    finishedAt: null,
    updatedAt: startedAtIso,
    promptPreview,
    lastStepText: '',
    lastStepKind: '',
    eventCount: eventSeq,
    initialBaseline,
    mainBaselineAtStart,
    seededDirtyFiles,
    worktreeCleaned: isResume ? Boolean(state.worktreeCleaned) : false,
    history: isResume && Array.isArray(state.history) ? [...state.history] : []
  };
  safeWriteJson(statePath, liveState);

  let monitorUrl = null;
  const uiCfg = detection.defaults.ui || DEFAULT_CONFIG.defaults.ui;
  if (uiMode !== 'off' && uiCfg.enabled !== false) {
    try {
      const mon = await ensureMonitorDaemon({
        baseDir: getRunsBaseDir(),
        port: Number(uiCfg.port || DEFAULT_UI_PORT),
        idleTimeoutSeconds: Number(uiCfg.idleTimeoutSeconds || DEFAULT_IDLE_TIMEOUT_SEC),
        runId,
        autoOpen: uiMode === 'open' ? true : uiMode === 'headless' ? false : uiCfg.autoOpen !== false
      });
      if (mon && mon.ok) {
        monitorUrl = mon.url;
        if (streamProgress) {
          process.stderr.write(`[monitor] 🖥️ 实时进度面板: ${monitorUrl}\n`);
        }
      }
    } catch {
      // Never block worker execution if monitor fails to start
    }
  }

  const flushLiveState = (force = false) => {
    const now = Date.now();
    if (!force && now - lastStateFlushMs < 500) return;
    lastStateFlushMs = now;
    liveState.updatedAt = new Date(now).toISOString();
    liveState.eventCount = eventSeq;
    safeWriteJson(statePath, liveState);
  };

  const activityLog = [];
  let pendingDelta = null;
  let pendingDeltaTimer = null;

  const flushPendingDelta = () => {
    if (pendingDeltaTimer) {
      clearTimeout(pendingDeltaTimer);
      pendingDeltaTimer = null;
    }
    if (!pendingDelta) return;
    const item = pendingDelta;
    pendingDelta = null;
    eventSeq += 1;
    appendStructuredEvent(runDir, {
      seq: eventSeq,
      elapsedMs: item.elapsedMs,
      round,
      runId,
      batchId: effectiveBatchId,
      taskId: effectiveTaskId,
      agentId: agentEntry.id,
      kind: item.kind,
      phase: 'delta',
      ...(item.callId ? { callId: item.callId } : {}),
      icon: item.icon,
      text: summarizeInline(item.fullText, 140),
      fullText: item.fullText
    });
    liveState.lastStepText = summarizeInline(item.fullText, 140);
    liveState.lastStepKind = item.kind;
    flushLiveState(false);
  };

  const emitProgress = (kind, icon, text, options = {}) => {
    const {
      record = true,
      quietStderr = false,
      persistStructured = true,
      phase = 'instant',
      callId = null,
      fullText = null,
      toolName = null,
      toolInput = null,
      toolOutput = null,
      files = null,
      exitCode = null,
      isError = false
    } = options;
    const elapsedMs = Date.now() - startMs;

    // Coalesce high-frequency streaming deltas (e.g. token-by-token thinking_delta)
    if (persistStructured && phase === 'delta' && quietStderr && fullText) {
      if (pendingDelta && pendingDelta.kind === kind && pendingDelta.callId === callId) {
        pendingDelta.fullText += fullText;
        pendingDelta.elapsedMs = elapsedMs;
      } else {
        flushPendingDelta();
        pendingDelta = { kind, icon, callId, fullText, elapsedMs };
      }
      if (pendingDelta.fullText.length >= 480) {
        flushPendingDelta();
      } else if (!pendingDeltaTimer) {
        pendingDeltaTimer = setTimeout(flushPendingDelta, 120);
        pendingDeltaTimer.unref();
      }
      return;
    }

    if (persistStructured && kind !== 'heartbeat') {
      flushPendingDelta();
    }

    const line = formatProgressLine({
      agentId: agentEntry.id,
      round,
      elapsedMs,
      icon,
      text,
      taskId: effectiveTaskId
    });

    if (persistStructured && kind !== 'heartbeat') {
      eventSeq += 1;
      appendStructuredEvent(runDir, {
        seq: eventSeq,
        elapsedMs,
        round,
        runId,
        batchId: effectiveBatchId,
        taskId: effectiveTaskId,
        agentId: agentEntry.id,
        kind,
        phase,
        ...(callId ? { callId } : {}),
        icon,
        text,
        ...(fullText ? { fullText } : {}),
        ...(toolName ? { toolName } : {}),
        ...(toolInput ? { toolInput } : {}),
        ...(toolOutput ? { toolOutput } : {}),
        ...(Array.isArray(files) && files.length ? { files } : {}),
        ...(typeof exitCode === 'number' ? { exitCode } : {}),
        ...(isError ? { isError: true } : {})
      });
      liveState.lastStepText = text;
      liveState.lastStepKind = kind;
      flushLiveState(false);
    }

    if (quietStderr) return;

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
    onSpawn: (pid) => {
      liveState.workerPid = pid;
      flushLiveState(true);
    },
    checkAbort: () => {
      if (readControlState(runDir).abortRequested) return true;
      if (effectiveBatchId && readControlState(getBatchDir(effectiveBatchId)).abortRequested) return true;
      return false;
    },
    onStdoutLine: (line) => {
      const events = extractLiveEvents(agentEntry.adapter, line);
      for (const item of events) {
        emitProgress(item.kind, item.icon, item.text, item);
      }
    },
    onStderrLine: (line) => {
      const summary = summarizeInline(line, 160);
      if (!summary) return;
      // Suppress benign fresh-session notice emitted by pi/omp on round 1
      if (/No project session found with id ['"][^'"]+['"]; creating a new session with that id/i.test(summary)) {
        return;
      }
      emitProgress('stderr', '⚠️', summary, { fullText: line });
    },
    heartbeatMs: (streamProgress || onProgress) ? heartbeatMs : 0,
    onHeartbeat: () => {
      emitProgress('heartbeat', '⏳', '正在思考/执行中...', { record: false, persistStructured: false });
    }
  });
  flushPendingDelta();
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
  const runOk = proc.exitCode === 0 && !proc.timedOut && !proc.aborted;
  const finalStatus = proc.aborted ? 'aborted' : (runOk ? 'completed' : 'failed');

  emitProgress(
    proc.aborted ? 'abort' : (runOk ? 'done' : 'error'),
    proc.aborted ? '🛑' : (runOk ? '🏁' : '❌'),
    proc.aborted
      ? '任务已被用户中止'
      : proc.timedOut
        ? `执行超时 (${effectiveTimeoutSec}s)`
        : gitChanges.isGitRepo
          ? `执行结束 (exit ${proc.exitCode}, 修改 ${gitChanges.changedFiles.length} 个文件, 新增 ${gitChanges.newUntrackedFiles.length} 个文件)`
          : `执行结束 (exit ${proc.exitCode})`
  );

  const finishedAtIso = new Date().toISOString();
  const nextState = {
    ...liveState,
    sessionId: parsed.sessionId || null,
    status: finalStatus,
    ok: runOk,
    aborted: Boolean(proc.aborted),
    timedOut: Boolean(proc.timedOut),
    exitCode: proc.exitCode,
    durationMs,
    finishedAt: finishedAtIso,
    updatedAt: finishedAtIso,
    eventCount: eventSeq,
    latestChangedFiles: gitChanges.changedFiles,
    latestNewUntrackedFiles: gitChanges.newUntrackedFiles,
    diffStat: gitChanges.diffStat,
    history: [
      ...(isResume && Array.isArray(state.history) ? state.history : []),
      {
        round,
        exitCode: proc.exitCode,
        timedOut: proc.timedOut,
        aborted: Boolean(proc.aborted),
        durationMs,
        sessionId: parsed.sessionId || null,
        changedFiles: gitChanges.changedFiles,
        newUntrackedFiles: gitChanges.newUntrackedFiles
      }
    ]
  };
  safeWriteJson(statePath, nextState);

  return {
    ok: runOk,
    runId,
    ...(effectiveBatchId ? { batchId: effectiveBatchId } : {}),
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
    aborted: Boolean(proc.aborted),
    durationMs,
    ...(monitorUrl ? { monitorUrl } : {}),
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
      eventsLog: eventsLogPath,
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
  batchId: requestedBatchId = null,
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
  heartbeatMs = 15000,
  uiMode = 'off'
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

  const batchId = requestedBatchId || `batch-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const batchDir = path.join(getRunsBaseDir(), 'batches', batchId);
  const batchProgressPath = path.join(batchDir, 'batch-progress.log');
  const batchStatePath = path.join(batchDir, 'batch-state.json');
  fs.mkdirSync(batchDir, { recursive: true });
  fs.writeFileSync(batchProgressPath, '', 'utf8');

  const startMs = Date.now();
  const createdAtIso = new Date(startMs).toISOString();
  const liveBatchTasks = normalizedTasks.map((t) => ({
    taskId: t.taskId,
    agentId: t.agentId,
    runId: null,
    status: 'queued',
    ok: false,
    execCwd: null
  }));

  const flushBatchState = (extra = {}) => {
    safeWriteJson(batchStatePath, {
      batchId,
      cwd: resolvedCwd,
      isolation: effectiveIsolation,
      isolationFallback,
      concurrency: actualConcurrency,
      status: 'running',
      runnerPid: process.pid,
      createdAt: createdAtIso,
      updatedAt: new Date().toISOString(),
      cleaned: false,
      tasks: liveBatchTasks,
      ...extra
    });
  };
  flushBatchState();

  let monitorUrl = null;
  const uiCfg = detection.defaults.ui || DEFAULT_CONFIG.defaults.ui;
  if (uiMode !== 'off' && uiCfg.enabled !== false) {
    try {
      const mon = await ensureMonitorDaemon({
        baseDir: getRunsBaseDir(),
        port: Number(uiCfg.port || DEFAULT_UI_PORT),
        idleTimeoutSeconds: Number(uiCfg.idleTimeoutSeconds || DEFAULT_IDLE_TIMEOUT_SEC),
        batchId,
        autoOpen: uiMode === 'open' ? true : uiMode === 'headless' ? false : uiCfg.autoOpen !== false
      });
      if (mon && mon.ok) {
        monitorUrl = mon.url;
        if (streamProgress) {
          process.stderr.write(`[monitor] 🖥️ 实时进度面板: ${monitorUrl}\n`);
        }
      }
    } catch {
      // Never block batch execution if monitor fails to start
    }
  }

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
      if (readControlState(batchDir).abortRequested) {
        liveBatchTasks[idx].status = 'aborted';
        flushBatchState();
        results[idx] = {
          ok: false,
          aborted: true,
          taskId: task.taskId,
          agentId: task.agentId,
          runId: null,
          isolation: effectiveIsolation,
          error: 'Batch aborted before task started',
          changedFiles: [],
          newUntrackedFiles: [],
          preExistingDirtyFiles: []
        };
        completedCount += 1;
        continue;
      }

      const taskRunId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      liveBatchTasks[idx].runId = taskRunId;
      liveBatchTasks[idx].status = 'running';
      flushBatchState();

      activeTaskIds.add(task.taskId);
      try {
        const res = await runWorker({
          runId: taskRunId,
          batchId,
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
          uiMode: 'off',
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
        liveBatchTasks[idx] = {
          taskId: task.taskId,
          agentId: task.agentId,
          runId: res.runId || taskRunId,
          status: res.aborted ? 'aborted' : (res.ok ? 'completed' : 'failed'),
          ok: Boolean(res.ok),
          execCwd: res.execCwd || null
        };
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
        liveBatchTasks[idx] = {
          taskId: task.taskId,
          agentId: task.agentId,
          runId: null,
          status: 'failed',
          ok: false,
          execCwd: null
        };
      } finally {
        activeTaskIds.delete(task.taskId);
        completedCount += 1;
        flushBatchState();
        const r = results[idx];
        const remaining = Array.from(activeTaskIds);
        const statusIcon = r.ok ? '✅' : (r.aborted ? '🛑' : '❌');
        const suffix = remaining.length > 0 ? `，进行中: ${remaining.join(', ')}` : '';
        emitBatchLine(
          statusIcon,
          `${task.taskId}/${task.agentId} ${r.ok ? '完成' : (r.aborted ? '已中止' : '失败')} (${completedCount}/${normalizedTasks.length})${suffix}`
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
  const abortedCount = results.filter((r) => r.aborted).length;
  const batchStatus = abortedCount > 0 && succeeded === 0 ? 'aborted' : (failed === 0 ? 'completed' : 'failed');
  const finishedAtIso = new Date().toISOString();

  const batchState = {
    batchId,
    cwd: resolvedCwd,
    isolation: effectiveIsolation,
    isolationFallback,
    concurrency: actualConcurrency,
    status: batchStatus,
    runnerPid: process.pid,
    createdAt: createdAtIso,
    finishedAt: finishedAtIso,
    updatedAt: finishedAtIso,
    durationMs,
    cleaned: false,
    tasks: results.map((r) => ({
      taskId: r.taskId,
      agentId: r.agentId,
      runId: r.runId || null,
      status: r.aborted ? 'aborted' : (r.ok ? 'completed' : 'failed'),
      ok: Boolean(r.ok),
      execCwd: r.execCwd || null
    }))
  };
  safeWriteJson(batchStatePath, batchState);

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
    ...(monitorUrl ? { monitorUrl } : {}),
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
  const booleanFlags = new Set(['force', 'help', 'quiet', 'no-ui', 'no-open-ui', 'ui', 'open', 'no-open']);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    if (booleanFlags.has(key)) {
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

function resolveCliUiMode(flags) {
  if (flags['no-ui'] || process.env.AGENT_DISPATCH_NO_UI === '1' || process.env.CI === 'true') {
    return 'off';
  }
  if (flags['no-open-ui']) return 'headless';
  if (flags.ui) return 'open';
  return 'auto';
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    console.log(
      [
        'Usage:',
        '  dispatch.mjs detect [--cwd <dir>] [--config <path>]',
        '  dispatch.mjs run --agent <id> --cwd <dir> (--prompt-file <path> | --prompt <text>) [--run-id <id>] [--task-id <id>] [--resume-run <runId>] [--isolation workspace|worktree] [--permission workspace-write|danger-full-access] [--timeout <sec>] [--config <path>] [--quiet] [--ui|--no-ui|--no-open-ui]',
        '  dispatch.mjs run-batch --manifest <path> [--batch-id <id>] [--cwd <dir>] [--concurrency <n>] [--isolation worktree|workspace] [--permission workspace-write|danger-full-access] [--timeout <sec>] [--config <path>] [--quiet] [--ui|--no-ui|--no-open-ui]',
        '  dispatch.mjs ui [--port <n>] [--open|--no-open] [--run-id <id>] [--batch-id <id>] [--idle-timeout <sec>]',
        '  dispatch.mjs mcp',
        '  dispatch.mjs abort (--run-id <runId> | --batch-id <batchId>) [--reason <text>]',
        '  dispatch.mjs events --run-id <runId> [--after-seq <n>]',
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

  if (subcommand === 'mcp') {
    startStdioServer();
    return;
  }

  if (subcommand === 'ui') {
    const res = await ensureMonitorDaemon({
      baseDir: getRunsBaseDir(),
      port: flags.port ? Number(flags.port) : DEFAULT_UI_PORT,
      idleTimeoutSeconds: flags['idle-timeout'] ? Number(flags['idle-timeout']) : DEFAULT_IDLE_TIMEOUT_SEC,
      runId: flags['run-id'] || null,
      batchId: flags['batch-id'] || null,
      autoOpen: flags['no-open'] ? false : true
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (subcommand === 'abort') {
    if (flags['batch-id']) {
      const res = requestAbortBatch({
        batchId: flags['batch-id'],
        reason: flags.reason || 'Batch aborted via CLI'
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    if (flags['run-id']) {
      const res = requestAbortRun({
        runId: flags['run-id'],
        reason: flags.reason || 'Run aborted via CLI'
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    throw new Error('Missing --run-id or --batch-id');
  }

  if (subcommand === 'events') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    const data = readStructuredEvents(getRunDir(flags['run-id']), {
      afterSeq: flags['after-seq'] ? Number(flags['after-seq']) : 0
    });
    console.log(JSON.stringify({ runId: flags['run-id'], ...data }, null, 2));
    return;
  }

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
      runId: flags['run-id'] || null,
      agentId: flags.agent || null,
      taskId: flags['task-id'] || null,
      cwd: flags.cwd,
      promptText,
      resumeRunId: flags['resume-run'] || null,
      isolation: flags.isolation || null,
      permissionMode: flags.permission || null,
      timeoutSeconds: flags.timeout ? Number(flags.timeout) : null,
      configPath: flags.config || null,
      streamProgress: !flags.quiet,
      uiMode: resolveCliUiMode(flags)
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
      batchId: flags['batch-id'] || manifest.batchId || null,
      cwd: batchCwd,
      tasks: resolvedTasks,
      concurrency: flags.concurrency ? Number(flags.concurrency) : (manifest.concurrency || null),
      isolation: flags.isolation || manifest.isolation || null,
      permissionMode: flags.permission || manifest.permissionMode || null,
      timeoutSeconds: flags.timeout ? Number(flags.timeout) : (manifest.timeoutSeconds || null),
      configPath: flags.config || manifest.configPath || null,
      streamProgress: !flags.quiet,
      uiMode: resolveCliUiMode(flags)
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
