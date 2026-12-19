import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function getRunsBaseDir() {
  if (process.env.AGENT_DISPATCH_RUN_DIR) {
    return path.resolve(process.env.AGENT_DISPATCH_RUN_DIR);
  }
  return path.join(os.tmpdir(), 'agent-dispatch', 'runs');
}

export function getRunDir(runId, baseDir = getRunsBaseDir()) {
  return path.join(baseDir, runId);
}

export function getBatchDir(batchId, baseDir = getRunsBaseDir()) {
  return path.join(baseDir, 'batches', batchId);
}

export function getEventsFilePath(runDir) {
  return path.join(runDir, 'events.jsonl');
}

export function getControlFilePath(runDir) {
  return path.join(runDir, 'control.json');
}

export function getMonitorInfoPath(baseDir = getRunsBaseDir()) {
  return path.join(baseDir, 'monitor.json');
}

export function safeWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const body = JSON.stringify(data, null, 2);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, body, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      fs.writeFileSync(filePath, body, 'utf8');
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}

export function safeReadJson(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function getLastEventSeq(runDir) {
  const eventsPath = getEventsFilePath(runDir);
  if (!fs.existsSync(eventsPath)) return 0;
  try {
    const raw = fs.readFileSync(eventsPath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const parsed = JSON.parse(line);
      if (typeof parsed.seq === 'number') return parsed.seq;
    }
  } catch {
    // ignore parse failure
  }
  return 0;
}

export function appendStructuredEvent(runDir, event) {
  const eventsPath = getEventsFilePath(runDir);
  fs.mkdirSync(runDir, { recursive: true });
  const payload = {
    ts: new Date().toISOString(),
    ...event
  };
  try {
    fs.appendFileSync(eventsPath, `${JSON.stringify(payload)}\n`, 'utf8');
  } catch {
    // ignore append failure
  }
  return payload;
}

export function compactStructuredEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const out = [];
  for (const ev of events) {
    if (ev.kind === 'thinking' && ev.phase === 'delta') {
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'thinking' && prev.phase === 'delta' && (prev.callId || null) === (ev.callId || null)) {
        prev.fullText = `${prev.fullText || prev.text || ''}${ev.fullText || ev.text || ''}`;
        prev.text = prev.fullText.replace(/\s+/g, ' ').trim().slice(0, 140);
        prev.seq = ev.seq;
        prev.elapsedMs = ev.elapsedMs;
        continue;
      }
      out.push({ ...ev });
      continue;
    }
    if (ev.kind === 'thinking' && ev.phase === 'end') {
      const prev = out[out.length - 1];
      if (prev && prev.kind === 'thinking' && prev.phase === 'delta' && (prev.callId || null) === (ev.callId || null)) {
        out[out.length - 1] = {
          ...ev,
          fullText: ev.fullText || prev.fullText || ev.text
        };
        continue;
      }
    }
    out.push(ev);
  }
  return out;
}

export function readStructuredEvents(runDir, { afterSeq = 0, limit = 1000, compact = false } = {}) {
  const eventsPath = getEventsFilePath(runDir);
  if (!fs.existsSync(eventsPath)) {
    return { events: [], lastSeq: afterSeq, total: 0, hasMore: false };
  }
  let raw = '';
  try {
    raw = fs.readFileSync(eventsPath, 'utf8');
  } catch {
    return { events: [], lastSeq: afterSeq, total: 0, hasMore: false };
  }

  const events = [];
  let lastSeq = afterSeq;
  let total = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const ev = JSON.parse(trimmed);
      total += 1;
      const seq = typeof ev.seq === 'number' ? ev.seq : total;
      if (seq > lastSeq) lastSeq = seq;
      if (seq > afterSeq) {
        events.push({ ...ev, seq });
      }
    } catch {
      // ignore partial trailing line during concurrent append
    }
  }

  const processed = compact ? compactStructuredEvents(events) : events;
  const capped = limit > 0 && processed.length > limit ? processed.slice(0, limit) : processed;
  const effectiveLastSeq = capped.length > 0 ? capped[capped.length - 1].seq : lastSeq;
  return {
    events: capped,
    lastSeq: effectiveLastSeq,
    total,
    hasMore: capped.length < processed.length
  };
}

export function readControlState(runDir) {
  return safeReadJson(getControlFilePath(runDir)) || { abortRequested: false };
}

export function isProcessAlive(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

export function killPidTree(pid) {
  if (!pid || typeof pid !== 'number' || pid <= 0) return false;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    return res.status === 0;
  }
  try {
    process.kill(pid, 'SIGTERM');
    return true;
  } catch {
    return false;
  }
}

export function requestAbortRun({ runId, reason = 'Aborted by user', baseDir = getRunsBaseDir() }) {
  const runDir = getRunDir(runId, baseDir);
  const statePath = path.join(runDir, 'state.json');
  const state = safeReadJson(statePath);
  if (!state) {
    return { ok: false, runId, error: `Run "${runId}" not found` };
  }

  const nowIso = new Date().toISOString();
  const control = {
    abortRequested: true,
    requestedAt: nowIso,
    reason
  };
  safeWriteJson(getControlFilePath(runDir), control);

  let killedWorker = false;
  if (state.workerPid && isProcessAlive(state.workerPid)) {
    killedWorker = killPidTree(state.workerPid);
  }

  // If runner itself is already dead while state stayed "running", reconcile state immediately
  const runnerAlive = state.runnerPid ? isProcessAlive(state.runnerPid) : false;
  if (state.status === 'running' && !runnerAlive) {
    state.status = 'aborted';
    state.aborted = true;
    state.finishedAt = nowIso;
    state.updatedAt = nowIso;
    safeWriteJson(statePath, state);
    appendStructuredEvent(runDir, {
      seq: getLastEventSeq(runDir) + 1,
      elapsedMs: state.startedAt ? Math.max(0, Date.now() - Date.parse(state.startedAt)) : 0,
      round: state.round || 1,
      runId,
      batchId: state.batchId || null,
      taskId: state.taskId || null,
      agentId: state.agentId,
      kind: 'abort',
      phase: 'instant',
      icon: '🛑',
      text: reason
    });
  }

  return {
    ok: true,
    runId,
    abortRequested: true,
    killedWorker,
    runnerAlive,
    status: state.status
  };
}

export function requestAbortBatch({ batchId, reason = 'Batch aborted by user', baseDir = getRunsBaseDir() }) {
  const batchDir = getBatchDir(batchId, baseDir);
  const batchStatePath = path.join(batchDir, 'batch-state.json');
  const batchState = safeReadJson(batchStatePath);
  if (!batchState) {
    return { ok: false, batchId, error: `Batch "${batchId}" not found` };
  }

  safeWriteJson(getControlFilePath(batchDir), {
    abortRequested: true,
    requestedAt: new Date().toISOString(),
    reason
  });

  const results = [];
  for (const task of batchState.tasks || []) {
    if (task.runId && (task.status === 'running' || !task.status)) {
      results.push(requestAbortRun({ runId: task.runId, reason, baseDir }));
    }
  }
  return { ok: true, batchId, abortedTasks: results };
}

function summarizeRunState(state, runDir) {
  if (!state || !state.runId) return null;
  let status = state.status;
  if (!status) {
    const last = Array.isArray(state.history) && state.history.length > 0
      ? state.history[state.history.length - 1]
      : null;
    if (last) {
      status = last.exitCode === 0 && !last.timedOut ? 'completed' : 'failed';
    } else {
      status = 'completed';
    }
  }
  // Detect stale running process whose runner crashed without writing final state
  if (status === 'running' && state.runnerPid && !isProcessAlive(state.runnerPid)) {
    status = state.aborted ? 'aborted' : 'interrupted';
  }

  const lastRound = Array.isArray(state.history) && state.history.length > 0
    ? state.history[state.history.length - 1]
    : null;

  const changedFiles = state.latestChangedFiles || lastRound?.changedFiles || [];
  const newUntrackedFiles = state.latestNewUntrackedFiles || lastRound?.newUntrackedFiles || [];
  const startedAt = state.startedAt || null;
  const finishedAt = state.finishedAt || null;
  const updatedAt = state.updatedAt || finishedAt || startedAt || null;
  const durationMs = typeof state.durationMs === 'number'
    ? state.durationMs
    : (lastRound?.durationMs ?? (startedAt && status === 'running' ? Math.max(0, Date.now() - Date.parse(startedAt)) : 0));

  return {
    runId: state.runId,
    batchId: state.batchId || null,
    taskId: state.taskId || null,
    agentId: state.agentId,
    adapter: state.adapter,
    sessionId: state.sessionId || null,
    cwd: state.cwd,
    execCwd: state.execCwd,
    isolation: state.isolation,
    permissionMode: state.permissionMode,
    round: state.round || 1,
    status,
    ok: status === 'completed',
    aborted: Boolean(state.aborted || status === 'aborted'),
    timedOut: Boolean(state.timedOut || lastRound?.timedOut),
    exitCode: typeof state.exitCode === 'number' ? state.exitCode : (lastRound?.exitCode ?? null),
    startedAt,
    finishedAt,
    updatedAt,
    durationMs,
    promptPreview: state.promptPreview || '',
    changedFiles,
    newUntrackedFiles,
    diffStat: state.diffStat || '',
    lastStepText: state.lastStepText || '',
    lastStepKind: state.lastStepKind || '',
    eventCount: typeof state.eventCount === 'number' ? state.eventCount : 0,
    runDir
  };
}

export function listRunsAndBatches({ baseDir = getRunsBaseDir(), limit = 50 } = {}) {
  const runs = [];
  const batches = [];

  if (!fs.existsSync(baseDir)) {
    return { runs, batches };
  }

  let entries = [];
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return { runs, batches };
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'batches') continue;
    const runDir = path.join(baseDir, entry.name);
    const statePath = path.join(runDir, 'state.json');
    const state = safeReadJson(statePath);
    if (!state) continue;
    const summary = summarizeRunState(state, runDir);
    if (summary) {
      if (!summary.updatedAt) {
        try {
          summary.updatedAt = fs.statSync(statePath).mtime.toISOString();
        } catch {
          // ignore
        }
      }
      runs.push(summary);
    }
  }

  const batchesDir = path.join(baseDir, 'batches');
  if (fs.existsSync(batchesDir)) {
    let batchEntries = [];
    try {
      batchEntries = fs.readdirSync(batchesDir, { withFileTypes: true });
    } catch {
      batchEntries = [];
    }
    const runsById = new Map(runs.map((r) => [r.runId, r]));
    for (const entry of batchEntries) {
      if (!entry.isDirectory()) continue;
      const batchDir = path.join(batchesDir, entry.name);
      const batchStatePath = path.join(batchDir, 'batch-state.json');
      const batchState = safeReadJson(batchStatePath);
      if (!batchState || !batchState.batchId) continue;
      const enrichedTasks = (batchState.tasks || []).map((t) => {
        const liveRun = t.runId ? runsById.get(t.runId) : null;
        return {
          ...t,
          status: liveRun?.status || t.status || (t.ok ? 'completed' : 'failed'),
          durationMs: liveRun?.durationMs ?? t.durationMs ?? 0,
          changedFiles: liveRun?.changedFiles || [],
          newUntrackedFiles: liveRun?.newUntrackedFiles || [],
          lastStepText: liveRun?.lastStepText || '',
          lastStepKind: liveRun?.lastStepKind || '',
          eventCount: liveRun?.eventCount || 0
        };
      });
      let status = batchState.status;
      if (!status) {
        const anyFailed = enrichedTasks.some((t) => t.status === 'failed' || t.status === 'aborted');
        status = anyFailed ? 'failed' : 'completed';
      }
      if (status === 'running' && batchState.runnerPid && !isProcessAlive(batchState.runnerPid)) {
        const allDone = enrichedTasks.length > 0 && enrichedTasks.every((t) => t.status !== 'running' && t.status !== 'queued');
        status = allDone
          ? (enrichedTasks.every((t) => t.status === 'completed') ? 'completed' : 'failed')
          : 'interrupted';
      }
      let updatedAt = batchState.updatedAt || batchState.finishedAt || batchState.createdAt || null;
      if (!updatedAt) {
        try {
          updatedAt = fs.statSync(batchStatePath).mtime.toISOString();
        } catch {
          // ignore
        }
      }
      batches.push({
        batchId: batchState.batchId,
        cwd: batchState.cwd,
        isolation: batchState.isolation,
        concurrency: batchState.concurrency,
        status,
        createdAt: batchState.createdAt || null,
        finishedAt: batchState.finishedAt || null,
        updatedAt,
        durationMs: batchState.durationMs ?? (batchState.createdAt && status === 'running'
          ? Math.max(0, Date.now() - Date.parse(batchState.createdAt))
          : 0),
        tasks: enrichedTasks,
        batchDir
      });
    }
  }

  const sortTime = (item) => {
    const t = Date.parse(item.updatedAt || item.startedAt || item.createdAt || 0);
    return Number.isNaN(t) ? 0 : t;
  };
  runs.sort((a, b) => sortTime(b) - sortTime(a));
  batches.sort((a, b) => sortTime(b) - sortTime(a));

  return {
    runs: limit > 0 ? runs.slice(0, limit) : runs,
    batches: limit > 0 ? batches.slice(0, limit) : batches
  };
}

export function getRunDetail(runId, { baseDir = getRunsBaseDir() } = {}) {
  const runDir = getRunDir(runId, baseDir);
  const state = safeReadJson(path.join(runDir, 'state.json'));
  if (!state) return null;
  const summary = summarizeRunState(state, runDir);
  return {
    ...summary,
    history: state.history || [],
    seededDirtyFiles: state.seededDirtyFiles || [],
    worktreeDir: state.worktreeDir || null
  };
}

function runGitReadOnly(args, cwd) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 5000,
    maxBuffer: 20 * 1024 * 1024
  });
}

function hashLiveEntry(cwd, relPath, status) {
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
  const diffRes = runGitReadOnly(['diff', 'HEAD', '--', relPath], cwd);
  return crypto.createHash('sha256').update(diffRes.stdout || '').digest('hex');
}

function computeLiveGitDiff(cwd, baseline) {
  if (!cwd || !fs.existsSync(cwd)) return null;
  if (baseline && baseline.isGitRepo === false) return null;

  const inside = runGitReadOnly(['rev-parse', '--is-inside-work-tree'], cwd);
  if (inside.status !== 0 || (inside.stdout || '').trim() !== 'true') return null;

  const statusRes = runGitReadOnly(['status', '--porcelain=v1', '-uall', '-z'], cwd);
  if (statusRes.status !== 0) return null;

  const currentMap = new Map();
  if (statusRes.stdout) {
    const tokens = statusRes.stdout.split('\0').filter((t) => t.length > 0);
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      const status = token.slice(0, 2);
      const filePath = token.slice(3);
      currentMap.set(filePath, status);
      if (status.startsWith('R') || status.startsWith('C')) {
        i += 1;
      }
    }
  }

  const baselineEntries = baseline?.entries || {};
  const changedFiles = [];
  const newUntrackedFiles = [];

  for (const [relPath, status] of currentMap.entries()) {
    const prev = baselineEntries[relPath];
    const currentHash = hashLiveEntry(cwd, relPath, status);
    if (!prev) {
      if (status === '??') newUntrackedFiles.push(relPath);
      else changedFiles.push(relPath);
    } else if (prev.status !== status || prev.hash !== currentHash) {
      changedFiles.push(relPath);
    }
  }

  for (const prevPath of Object.keys(baselineEntries)) {
    if (!currentMap.has(prevPath)) {
      changedFiles.push(prevPath);
    }
  }

  const trackedChanged = changedFiles.filter((f) => currentMap.get(f) !== '??');
  const diffRes = trackedChanged.length > 0
    ? runGitReadOnly(['diff', 'HEAD', '--', ...trackedChanged], cwd)
    : { stdout: '' };
  let patchBody = diffRes.stdout || '';

  const untrackedToInclude = [
    ...newUntrackedFiles,
    ...changedFiles.filter((f) => currentMap.get(f) === '??')
  ].slice(0, 40);
  for (const untracked of untrackedToInclude) {
    const full = path.join(cwd, untracked);
    try {
      if (!fs.existsSync(full)) continue;
      const stat = fs.statSync(full);
      if (!stat.isFile()) continue;
      if (stat.size > 512 * 1024) {
        patchBody += `\n--- /dev/null\n+++ b/${untracked}\n+[file too large to preview (${stat.size} bytes)]\n`;
        continue;
      }
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) {
        patchBody += `\n--- /dev/null\n+++ b/${untracked}\n+[binary file omitted]\n`;
        continue;
      }
      const content = buf.toString('utf8');
      patchBody += `\n--- /dev/null\n+++ b/${untracked}\n${content
        .split(/\r?\n/)
        .map((line) => `+${line}`)
        .join('\n')}\n`;
    } catch {
      // ignore unreadable untracked file
    }
  }

  return {
    diff: patchBody,
    changedFiles: Array.from(new Set(changedFiles)).sort(),
    newUntrackedFiles: Array.from(new Set(newUntrackedFiles)).sort()
  };
}

function readStoredPatch(runDir, round) {
  const candidates = [
    path.join(runDir, 'latest-diff.patch'),
    path.join(runDir, `round-${round}-diff.patch`)
  ];
  for (let r = round - 1; r >= 1; r -= 1) {
    candidates.push(path.join(runDir, `round-${r}-diff.patch`));
  }

  let fallbackPath = null;
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    if (!fallbackPath) fallbackPath = p;
    try {
      const text = fs.readFileSync(p, 'utf8');
      if (text.trim()) {
        return { diffPath: p, diffText: text };
      }
    } catch {
      // try next candidate
    }
  }
  return { diffPath: fallbackPath, diffText: '' };
}

export function getRunDiff(runId, { baseDir = getRunsBaseDir(), maxChars = 120_000 } = {}) {
  const runDir = getRunDir(runId, baseDir);
  const state = safeReadJson(path.join(runDir, 'state.json'));
  if (!state) return null;
  const round = state.round || 1;
  const summary = summarizeRunState(state, runDir);
  const isRunning = summary?.status === 'running';

  let diffText = '';
  let diffPath = null;
  let live = false;
  let changedFiles = summary?.changedFiles || [];
  let newUntrackedFiles = summary?.newUntrackedFiles || [];

  if (isRunning) {
    const liveDiff = computeLiveGitDiff(state.execCwd, state.initialBaseline);
    if (liveDiff && (liveDiff.diff.trim() || liveDiff.changedFiles.length > 0 || liveDiff.newUntrackedFiles.length > 0)) {
      diffText = liveDiff.diff;
      live = true;
      changedFiles = liveDiff.changedFiles;
      newUntrackedFiles = liveDiff.newUntrackedFiles;
    } else {
      const stored = readStoredPatch(runDir, round);
      diffPath = stored.diffPath;
      diffText = stored.diffText;
    }
  } else {
    const stored = readStoredPatch(runDir, round);
    diffPath = stored.diffPath;
    diffText = stored.diffText;
    if (!diffText.trim()) {
      const liveDiff = computeLiveGitDiff(state.execCwd, state.initialBaseline);
      if (liveDiff && liveDiff.diff.trim()) {
        diffText = liveDiff.diff;
        diffPath = null;
        live = true;
        if (changedFiles.length === 0) changedFiles = liveDiff.changedFiles;
        if (newUntrackedFiles.length === 0) newUntrackedFiles = liveDiff.newUntrackedFiles;
      }
    }
  }

  const truncated = diffText.length > maxChars;
  if (truncated) {
    diffText = `${diffText.slice(0, maxChars)}\n... [diff truncated, ${diffText.length} total chars]`;
  }
  return {
    runId,
    round,
    diffPath,
    diff: diffText,
    live,
    truncated,
    changedFiles,
    newUntrackedFiles,
    execCwd: state.execCwd
  };
}

export function getBatchDetail(batchId, { baseDir = getRunsBaseDir() } = {}) {
  const { batches } = listRunsAndBatches({ baseDir, limit: 200 });
  return batches.find((b) => b.batchId === batchId) || null;
}
