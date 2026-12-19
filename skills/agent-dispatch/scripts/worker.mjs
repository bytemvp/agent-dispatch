import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildInvocation,
  extractLiveEvents,
  parseAdapterOutput
} from './adapters/index.mjs';
import { summarizeInline } from './adapters/shared.mjs';
import { DEFAULT_CONFIG, detectAgents } from './config.mjs';
import {
  appendStructuredEvent,
  getBatchDir,
  getEventsFilePath,
  getLastEventSeq,
  getRunsBaseDir,
  readControlState,
  safeWriteJson
} from './event-store.mjs';
import {
  captureGitBaseline,
  collectGitChanges,
  readState,
  runGit,
  seedWorktreeFromWorkspace
} from './git.mjs';
import {
  DEFAULT_IDLE_TIMEOUT_SEC,
  DEFAULT_UI_PORT,
  ensureMonitorDaemon
} from './monitor.mjs';
import {
  formatElapsed,
  formatProgressLine,
  spawnWorkerProcess
} from './process.mjs';

export function truncateText(text, maxChars = 4000) {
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
  const latestDiffPath = path.join(runDir, 'latest-diff.patch');

  fs.writeFileSync(promptFile, promptText, 'utf8');
  fs.writeFileSync(progressLogPath, '', 'utf8');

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
    ...(isResume && Array.isArray(state.latestChangedFiles) ? { latestChangedFiles: state.latestChangedFiles } : {}),
    ...(isResume && Array.isArray(state.latestNewUntrackedFiles) ? { latestNewUntrackedFiles: state.latestNewUntrackedFiles } : {}),
    ...(isResume && state.diffStat ? { diffStat: state.diffStat } : {}),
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
  let cumulativeGitChanges = gitChanges;
  if (isResume) {
    cumulativeGitChanges = collectGitChanges(execCwd, initialBaseline, latestDiffPath);
  } else if (gitChanges.isGitRepo && fs.existsSync(diffPatchPath)) {
    try {
      fs.copyFileSync(diffPatchPath, latestDiffPath);
    } catch {
      // ignore latest-diff copy failure
    }
  }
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
    latestChangedFiles: cumulativeGitChanges.changedFiles,
    latestNewUntrackedFiles: cumulativeGitChanges.newUntrackedFiles,
    diffStat: cumulativeGitChanges.diffStat,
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
