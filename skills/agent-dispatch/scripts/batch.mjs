import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { DEFAULT_CONFIG, detectAgents } from './config.mjs';
import {
  getRunsBaseDir,
  readControlState,
  safeWriteJson
} from './event-store.mjs';
import {
  applyWorktree,
  cleanWorktree,
  findMainWorkspaceConflicts,
  getWorktreeNetChanges,
  readBatchState,
  readState
} from './git.mjs';
import {
  DEFAULT_IDLE_TIMEOUT_SEC,
  DEFAULT_UI_PORT,
  ensureMonitorDaemon
} from './monitor.mjs';
import { formatElapsed } from './process.mjs';
import { runWorker } from './worker.mjs';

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

  const taskChanges = selected.map((t) => {
    const net = getWorktreeNetChanges(t.runId);
    return { taskId: t.taskId, agentId: t.agentId, ...net };
  });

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
