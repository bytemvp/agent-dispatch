import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { getRunsBaseDir } from './event-store.mjs';

export function runGit(args, cwd) {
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

export function readState(runId) {
  const runDir = path.join(getRunsBaseDir(), runId);
  const statePath = path.join(runDir, 'state.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`Run state not found for runId "${runId}" at ${statePath}`);
  }
  return { runDir, statePath, state: JSON.parse(fs.readFileSync(statePath, 'utf8')) };
}

export function readBatchState(batchId) {
  const batchDir = path.join(getRunsBaseDir(), 'batches', batchId);
  const statePath = path.join(batchDir, 'batch-state.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`Batch state not found for batchId "${batchId}" at ${statePath}`);
  }
  return { batchDir, statePath, state: JSON.parse(fs.readFileSync(statePath, 'utf8')) };
}

export function parseGitPorcelain(cwd) {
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
      i += 1;
    }
  }
  return entries;
}

export function hashFileOrDiff(cwd, relPath, status) {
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

export function seedWorktreeFromWorkspace(mainCwd, worktreeDir) {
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

export function findMainWorkspaceConflicts(mainCwd, touchedPaths, mainBaselineAtStart) {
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
