import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { installSkill, uninstallSkill } from '../scripts/install.mjs';
import {
  applyWorktree,
  buildInvocation,
  cleanWorktree,
  detectAgents,
  parseAdapterOutput,
  resolveCommand,
  runWorker
} from '../skills/agent-worker/scripts/worker.mjs';

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitRepo(dir) {
  const run = (args) => {
    const res = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  };
  run(['init']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'user.name', 'Test User']);
  fs.writeFileSync(path.join(dir, 'tracked.txt'), 'initial\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'dirty.txt'), 'base\n', 'utf8');
  run(['add', '.']);
  run(['commit', '-m', 'init']);
}

function createFakeCli(binDir, name, nodeScriptBody) {
  const implPath = path.join(binDir, `${name}-impl.mjs`);
  fs.writeFileSync(implPath, nodeScriptBody, 'utf8');

  if (process.platform === 'win32') {
    const cmdPath = path.join(binDir, `${name}.cmd`);
    fs.writeFileSync(cmdPath, `@echo off\r\n"${process.execPath}" "${implPath}" %*\r\n`, 'utf8');
    return cmdPath;
  }

  const shPath = path.join(binDir, name);
  fs.writeFileSync(shPath, `#!/usr/bin/env sh\nexec "${process.execPath}" "${implPath}" "$@"\n`, 'utf8');
  fs.chmodSync(shPath, 0o755);
  return shPath;
}

test('resolveCommand and detectAgents respect PATH, hideBuiltins, profiles, customAgents, and config precedence', () => {
  const tmp = makeTempDir('aw-detect-');
  const binDir = path.join(tmp, 'bin');
  const homeDir = path.join(tmp, 'home');
  const wsDir = path.join(tmp, 'workspace');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, '.agents'), { recursive: true });

  // Create fake pi (.ps1 on Windows, executable on POSIX) and codex + custom mybot
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, 'pi.ps1'), 'Write-Output "pi"\n', 'utf8');
    fs.writeFileSync(path.join(binDir, 'codex.cmd'), '@echo off\r\n', 'utf8');
    fs.writeFileSync(path.join(binDir, 'mybot.cmd'), '@echo off\r\n', 'utf8');
    assert.equal(resolveCommand('pi', { envPath: binDir, platform: 'win32' }), path.join(binDir, 'pi.ps1'));
  } else {
    for (const cmd of ['pi', 'codex', 'mybot']) {
      const p = path.join(binDir, cmd);
      fs.writeFileSync(p, '#!/usr/bin/env sh\n', 'utf8');
      fs.chmodSync(p, 0o755);
    }
    assert.equal(resolveCommand('pi', { envPath: binDir, platform: process.platform }), path.join(binDir, 'pi'));
  }

  // Global config
  fs.writeFileSync(
    path.join(homeDir, '.gemini', 'config', 'agent-worker.json'),
    JSON.stringify({
      defaults: { maxAutoFixRounds: 3 },
      profiles: {
        'codex-high': { adapter: 'codex', label: 'codex (high)', model: 'o3' },
        'claude-fast': { adapter: 'claude', label: 'claude (fast)', model: 'haiku' },
        'to-remove': { adapter: 'pi', label: 'removed' }
      },
      customAgents: [
        { id: 'mybot', label: 'My Bot', command: 'mybot', args: ['--file', '{promptFile}'] }
      ]
    }),
    'utf8'
  );

  // Workspace config overrides maxAutoFixRounds, hides claude, removes 'to-remove' profile
  fs.writeFileSync(
    path.join(wsDir, '.agents', 'agent-worker.json'),
    JSON.stringify({
      defaults: { maxAutoFixRounds: 4, hideBuiltins: ['claude'] },
      profiles: {
        'to-remove': null
      }
    }),
    'utf8'
  );

  const detected = detectAgents({
    cwd: wsDir,
    homeDir,
    envPath: binDir
  });

  assert.equal(detected.defaults.maxAutoFixRounds, 4);
  const availableIds = detected.agents.map((a) => a.id);
  assert.deepEqual(availableIds, ['pi', 'codex', 'codex-high', 'mybot']);

  const unavailableIds = detected.unavailable.map((u) => u.id);
  assert.ok(unavailableIds.includes('opencode'));
  assert.ok(unavailableIds.includes('gemini'));
  assert.ok(unavailableIds.includes('claude-fast'));
  assert.ok(!unavailableIds.includes('claude'), 'hidden builtin should not appear in unavailable');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('buildInvocation generates correct flags for all built-in adapters across initial/resume and permissions', () => {
  const promptFile = '/tmp/prompt.md';
  const lastMsgFile = '/tmp/last.txt';

  // pi initial & resume
  const piEntry = { id: 'pi-sonnet', adapter: 'pi', profile: { provider: 'anthropic', model: 'sonnet', thinking: 'high' } };
  const piInit = buildInvocation({ agentEntry: piEntry, promptText: 'hi', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', isResume: false });
  assert.equal(piInit.stdinText, null);
  assert.ok(piInit.sessionId);
  assert.ok(piInit.args.includes('--session-id'));
  assert.ok(piInit.args.includes('--approve'));
  assert.ok(piInit.args.includes('@/tmp/prompt.md'));
  const piResume = buildInvocation({ agentEntry: piEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', isResume: true, sessionId: piInit.sessionId });
  assert.equal(piResume.sessionId, piInit.sessionId);

  // codex initial vs resume (codex exec resume must NOT receive -s or -C)
  const codexEntry = { id: 'codex', adapter: 'codex', profile: { model: 'gpt-5.4' } };
  const codexInit = buildInvocation({ agentEntry: codexEntry, promptText: '中文提示', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.equal(codexInit.stdinText, '中文提示');
  assert.equal(codexInit.args[0], 'exec');
  assert.ok(codexInit.args.includes('-s'));
  assert.ok(codexInit.args.includes('workspace-write'));

  const codexResume = buildInvocation({ agentEntry: codexEntry, promptText: 'fix it', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: true, sessionId: 'thread-123' });
  assert.equal(codexResume.args[0], 'exec');
  assert.equal(codexResume.args[1], 'resume');
  assert.ok(!codexResume.args.includes('-s'), 'codex exec resume must not receive -s');
  assert.ok(!codexResume.args.includes('-C'), 'codex exec resume must not receive -C');
  assert.ok(codexResume.args.includes('thread-123'));

  const codexDangerResume = buildInvocation({ agentEntry: codexEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'danger-full-access', isResume: true, sessionId: 'thread-123' });
  assert.ok(codexDangerResume.args.includes('--dangerously-bypass-approvals-and-sandbox'));

  // claude
  const claudeEntry = { id: 'claude', adapter: 'claude', profile: {} };
  const claudeInit = buildInvocation({ agentEntry: claudeEntry, promptText: 'hello', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.ok(claudeInit.args.includes('--permission-mode'));
  assert.ok(claudeInit.args.includes('acceptEdits'));
  const claudeResume = buildInvocation({ agentEntry: claudeEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'danger-full-access', isResume: true, sessionId: 'c-1' });
  assert.ok(claudeResume.args.includes('--resume'));
  assert.ok(claudeResume.args.includes('--dangerously-skip-permissions'));

  // opencode
  const ocEntry = { id: 'opencode', adapter: 'opencode', profile: {} };
  const ocResume = buildInvocation({ agentEntry: ocEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', isResume: true, sessionId: 'oc-9' });
  assert.ok(ocResume.args.includes('--session'));
  assert.ok(ocResume.args.includes('oc-9'));
  assert.ok(ocResume.args.includes('-f'));

  // gemini
  const gemEntry = { id: 'gemini', adapter: 'gemini', profile: {} };
  const gemInit = buildInvocation({ agentEntry: gemEntry, promptText: 'hi', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.ok(gemInit.args.includes('--approval-mode'));
  assert.ok(gemInit.args.includes('auto_edit'));
  const gemResume = buildInvocation({ agentEntry: gemEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'danger-full-access', isResume: true, sessionId: 'g-2' });
  assert.ok(gemResume.args.includes('--resume'));
  assert.ok(gemResume.args.includes('--yolo'));
});

test('parseAdapterOutput extracts sessionId and lastMessage for JSONL and JSON outputs', () => {
  const codexOut = [
    JSON.stringify({ type: 'thread.started', thread_id: 'th-abc' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Done!' } })
  ].join('\n');
  const parsedCodex = parseAdapterOutput({ adapter: 'codex', stdout: codexOut });
  assert.equal(parsedCodex.sessionId, 'th-abc');
  assert.equal(parsedCodex.lastMessage, 'Done!');

  const claudeOut = JSON.stringify({ session_id: 'cl-1', result: 'All tests pass' });
  const parsedClaude = parseAdapterOutput({ adapter: 'claude', stdout: claudeOut });
  assert.equal(parsedClaude.sessionId, 'cl-1');
  assert.equal(parsedClaude.lastMessage, 'All tests pass');
});

test('end-to-end runWorker + --resume-run tracks pre-existing dirty files, UTF-8 prompts, and session reuse', async () => {
  const tmp = makeTempDir('aw-e2e-');
  const binDir = path.join(tmp, 'bin');
  const repoDir = path.join(tmp, 'repo');
  const runBaseDir = path.join(tmp, 'runs');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  initGitRepo(repoDir);
  // Pre-existing dirty change that worker will NOT touch
  fs.writeFileSync(path.join(repoDir, 'dirty.txt'), 'pre-existing-dirty\n', 'utf8');

  // Fake codex CLI reading UTF-8 prompt from stdin, editing tracked.txt & creating new.txt on round 1, updating tracked.txt on resume
  createFakeCli(
    binDir,
    'codex',
    `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
const prompt = fs.readFileSync(0, 'utf8');
const isResume = args[1] === 'resume';

if (!isResume) {
  fs.writeFileSync(path.join(process.cwd(), 'tracked.txt'), 'round1:' + prompt.trim() + '\\n', 'utf8');
  fs.writeFileSync(path.join(process.cwd(), 'created.txt'), 'new file\\n', 'utf8');
  if (outFile) fs.writeFileSync(outFile, 'round 1 complete', 'utf8');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'mock-thread-777' }));
} else {
  const resumeId = args[args.length - 2];
  fs.appendFileSync(path.join(process.cwd(), 'tracked.txt'), 'round2:' + resumeId + ':' + prompt.trim() + '\\n', 'utf8');
  if (outFile) fs.writeFileSync(outFile, 'round 2 fixed', 'utf8');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: resumeId }));
}
`
  );

  const prevRunDirEnv = process.env.AGENT_WORKER_RUN_DIR;
  process.env.AGENT_WORKER_RUN_DIR = runBaseDir;
  try {
    const r1 = await runWorker({
      agentId: 'codex',
      cwd: repoDir,
      promptText: '实现功能\n支持中文与多行',
      homeDir,
      envPath: binDir
    });

    assert.equal(r1.ok, true);
    assert.equal(r1.round, 1);
    assert.equal(r1.sessionId, 'mock-thread-777');
    assert.equal(r1.lastMessage, 'round 1 complete');
    assert.deepEqual(r1.changedFiles, ['tracked.txt']);
    assert.deepEqual(r1.newUntrackedFiles, ['created.txt']);
    assert.deepEqual(r1.preExistingDirtyFiles, ['dirty.txt']);
    assert.ok(fs.existsSync(r1.artifacts.diffFile));
    const patch1 = fs.readFileSync(r1.artifacts.diffFile, 'utf8');
    assert.match(patch1, /支持中文与多行/);
    assert.match(patch1, /\+new file/);

    const r2 = await runWorker({
      agentId: 'codex',
      cwd: repoDir,
      promptText: '请修复边界条件',
      resumeRunId: r1.runId,
      homeDir,
      envPath: binDir
    });

    assert.equal(r2.ok, true);
    assert.equal(r2.round, 2);
    assert.equal(r2.sessionId, 'mock-thread-777');
    assert.equal(r2.lastMessage, 'round 2 fixed');
    assert.deepEqual(r2.changedFiles, ['tracked.txt']);
    assert.deepEqual(r2.preExistingDirtyFiles, ['created.txt', 'dirty.txt']);
    const trackedContent = fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8');
    assert.match(trackedContent, /round2:mock-thread-777:请修复边界条件/);
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_WORKER_RUN_DIR;
    } else {
      process.env.AGENT_WORKER_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('worktree isolation keeps main workspace clean until worktree-apply and cleans up via worktree-clean', async () => {
  const tmp = makeTempDir('aw-wt-');
  const binDir = path.join(tmp, 'bin');
  const repoDir = path.join(tmp, 'repo');
  const runBaseDir = path.join(tmp, 'runs');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  initGitRepo(repoDir);

  createFakeCli(
    binDir,
    'pi',
    `
import fs from 'node:fs';
import path from 'node:path';

fs.writeFileSync(path.join(process.cwd(), 'tracked.txt'), 'edited-in-worktree\\n', 'utf8');
fs.writeFileSync(path.join(process.cwd(), 'added-in-wt.txt'), 'brand new\\n', 'utf8');
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'wt ok' }] } }));
`
  );

  const prevRunDirEnv = process.env.AGENT_WORKER_RUN_DIR;
  process.env.AGENT_WORKER_RUN_DIR = runBaseDir;
  try {
    const res = await runWorker({
      agentId: 'pi',
      cwd: repoDir,
      promptText: 'edit in worktree',
      isolation: 'worktree',
      homeDir,
      envPath: binDir
    });

    assert.equal(res.ok, true);
    assert.equal(res.isolation, 'worktree');
    assert.notEqual(res.execCwd, repoDir);
    // Main workspace must still be untouched before worktree-apply
    assert.equal(fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'), 'initial\n');
    assert.equal(fs.existsSync(path.join(repoDir, 'added-in-wt.txt')), false);

    // Apply worktree changes back to main workspace
    const applied = applyWorktree({ runId: res.runId });
    assert.deepEqual(applied.appliedFiles, ['added-in-wt.txt', 'tracked.txt']);
    assert.equal(fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'), 'edited-in-worktree\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'added-in-wt.txt'), 'utf8'), 'brand new\n');

    // Clean worktree
    const cleaned = cleanWorktree({ runId: res.runId });
    assert.equal(cleaned.cleaned, true);
    assert.equal(fs.existsSync(res.execCwd), false);
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_WORKER_RUN_DIR;
    } else {
      process.env.AGENT_WORKER_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installSkill and uninstallSkill install and clean up target skill link', () => {
  const tmp = makeTempDir('aw-install-');
  const targetDir = path.join(tmp, 'skills', 'agent-worker');

  const first = installSkill({ targetDir });
  assert.equal(first.action, 'installed');
  assert.ok(fs.existsSync(path.join(targetDir, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(targetDir, 'scripts', 'worker.mjs')));

  const second = installSkill({ targetDir });
  assert.equal(second.action, 'already-linked');

  const removed = uninstallSkill({ targetDir });
  assert.equal(removed.action, 'uninstalled');
  assert.equal(fs.existsSync(targetDir), false);

  fs.rmSync(tmp, { recursive: true, force: true });
});
