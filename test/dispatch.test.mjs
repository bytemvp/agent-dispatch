import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  ANTIGRAVITY_RULE_CONTENT,
  CURSOR_RULE_CONTENT,
  MANAGED_RULE_BLOCK,
  detectHostAgents,
  installRule,
  installSkill,
  isEphemeralSourceDir,
  parseArgs,
  uninstallRule,
  uninstallSkill
} from '../scripts/install.mjs';
import {
  applyBatch,
  applyWorktree,
  BUILTIN_ADAPTERS as DISPATCH_BUILTIN_ADAPTERS,
  buildInvocation,
  cleanBatch,
  cleanWorktree,
  detectAgents,
  extractLiveEvents,
  formatElapsed,
  parseAdapterOutput,
  resolveCommand,
  runBatch,
  runWorker
} from '../skills/agent-dispatch/scripts/dispatch.mjs';
import {
  ADAPTER_MAP,
  BUILTIN_ADAPTERS
} from '../skills/agent-dispatch/scripts/adapters/index.mjs';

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
  fs.mkdirSync(path.join(homeDir, '.agents'), { recursive: true });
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
    path.join(homeDir, '.agents', 'agent-dispatch.json'),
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
    path.join(wsDir, '.agents', 'agent-dispatch.json'),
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
  assert.ok(unavailableIds.includes('omp'));
  assert.ok(unavailableIds.includes('opencode'));
  assert.ok(unavailableIds.includes('agy'));
  assert.ok(unavailableIds.includes('claude-fast'));
  assert.ok(!unavailableIds.includes('claude'), 'hidden builtin should not appear in unavailable');

  // When omp is on PATH and an omp profile is configured, both resolve cleanly
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, 'omp.cmd'), '@echo off\r\n', 'utf8');
  } else {
    const ompPath = path.join(binDir, 'omp');
    fs.writeFileSync(ompPath, '#!/usr/bin/env sh\n', 'utf8');
    fs.chmodSync(ompPath, 0o755);
  }
  const wsConfigPath = path.join(wsDir, '.agents', 'agent-dispatch.json');
  const wsConfig = JSON.parse(fs.readFileSync(wsConfigPath, 'utf8'));
  wsConfig.profiles['omp-preset'] = {
    adapter: 'omp',
    label: 'omp preset',
    model: 'gpt-5',
    preset: 'default',
    ompProfile: 'fast'
  };
  fs.writeFileSync(wsConfigPath, JSON.stringify(wsConfig), 'utf8');

  const detectedWithOmp = detectAgents({ cwd: wsDir, homeDir, envPath: binDir });
  const ompBuiltin = detectedWithOmp.agents.find((a) => a.id === 'omp');
  assert.ok(ompBuiltin, 'omp builtin should be detected when on PATH');
  assert.equal(ompBuiltin.kind, 'builtin');
  assert.equal(ompBuiltin.adapter, 'omp');
  const ompProfileAgent = detectedWithOmp.agents.find((a) => a.id === 'omp-preset');
  assert.ok(ompProfileAgent, 'omp profile should be available when omp is on PATH');
  assert.equal(ompProfileAgent.kind, 'profile');
  assert.equal(ompProfileAgent.adapter, 'omp');
  assert.equal(ompProfileAgent.profile.ompProfile, 'fast');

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

  // omp initial & resume
  const ompEntry = {
    id: 'omp-preset',
    adapter: 'omp',
    profile: {
      provider: 'openai',
      model: 'gpt-5',
      thinking: 'high',
      preset: 'fast',
      ompProfile: 'work',
      extraArgs: ['--foo', 'bar']
    }
  };
  const ompInit = buildInvocation({ agentEntry: ompEntry, promptText: 'hi', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.equal(ompInit.stdinText, null);
  assert.match(ompInit.sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(ompInit.args[0], '-p');
  assert.ok(ompInit.args.includes('--mode'));
  assert.ok(ompInit.args.includes('json'));
  assert.ok(ompInit.args.includes('--no-pty'));
  assert.ok(ompInit.args.includes('--session-id'));
  assert.ok(ompInit.args.includes(ompInit.sessionId));
  assert.ok(ompInit.args.includes('--auto-approve'));
  assert.ok(ompInit.args.includes('--provider'));
  assert.ok(ompInit.args.includes('openai'));
  assert.ok(ompInit.args.includes('--model'));
  assert.ok(ompInit.args.includes('gpt-5'));
  assert.ok(ompInit.args.includes('--thinking'));
  assert.ok(ompInit.args.includes('high'));
  assert.ok(ompInit.args.includes('--preset'));
  assert.ok(ompInit.args.includes('fast'));
  assert.ok(ompInit.args.includes('--profile'));
  assert.ok(ompInit.args.includes('work'));
  assert.ok(ompInit.args.includes('--foo'));
  assert.ok(ompInit.args.includes('bar'));
  assert.ok(ompInit.args.includes('@/tmp/prompt.md'));
  assert.ok(!ompInit.args.includes('--approve'));
  assert.ok(!ompInit.args.includes('--exclude-tools'));
  assert.ok(!ompInit.args.includes('--'));
  assert.equal(ompInit.args[ompInit.args.length - 2], '@/tmp/prompt.md');

  const ompResume = buildInvocation({
    agentEntry: ompEntry,
    promptText: 'fix',
    promptFile,
    lastMessageFile: lastMsgFile,
    cwd: '/ws',
    permissionMode: 'danger-full-access',
    isResume: true,
    sessionId: ompInit.sessionId.toUpperCase()
  });
  assert.equal(ompResume.sessionId, ompInit.sessionId);
  assert.ok(ompResume.args.includes(ompInit.sessionId));
  assert.ok(ompResume.args.includes('--approval-mode'));
  assert.ok(ompResume.args.includes('yolo'));
  assert.ok(!ompResume.args.includes('--auto-approve'));

  // codex initial vs resume (codex exec resume must NOT receive -s or -C)
  const codexEntry = { id: 'codex', adapter: 'codex', profile: { model: 'gpt-5.4' } };
  const codexInit = buildInvocation({ agentEntry: codexEntry, promptText: '中文提示', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.equal(codexInit.stdinText, '中文提示');
  assert.equal(codexInit.args[0], 'exec');
  assert.ok(codexInit.args.includes('-s'));
  assert.ok(codexInit.args.includes('workspace-write'));
  assert.ok(codexInit.args.includes('-c'));
  assert.ok(codexInit.args.includes('approval_policy=never'));

  const codexResume = buildInvocation({ agentEntry: codexEntry, promptText: 'fix it', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: true, sessionId: 'thread-123' });
  assert.equal(codexResume.args[0], 'exec');
  assert.equal(codexResume.args[1], 'resume');
  assert.ok(!codexResume.args.includes('-s'), 'codex exec resume must not receive -s');
  assert.ok(!codexResume.args.includes('-C'), 'codex exec resume must not receive -C');
  assert.ok(codexResume.args.includes('approval_policy=never'));
  assert.ok(codexResume.args.includes('thread-123'));

  const codexDangerResume = buildInvocation({ agentEntry: codexEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'danger-full-access', isResume: true, sessionId: 'thread-123' });
  assert.ok(codexDangerResume.args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!codexDangerResume.args.includes('approval_policy=never'));

  // claude
  const claudeEntry = { id: 'claude', adapter: 'claude', profile: {} };
  const claudeInit = buildInvocation({ agentEntry: claudeEntry, promptText: 'hello', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.ok(claudeInit.args.includes('--output-format'));
  assert.ok(claudeInit.args.includes('stream-json'));
  assert.ok(claudeInit.args.includes('--verbose'));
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

  // agy
  const agyEntry = {
    id: 'agy-high',
    adapter: 'agy',
    profile: { model: 'gemini-3-pro', effort: 'high', agent: 'coder' }
  };
  const agyInit = buildInvocation({ agentEntry: agyEntry, promptText: 'hi', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'workspace-write', isResume: false });
  assert.equal(agyInit.stdinText, null);
  assert.equal(agyInit.args[agyInit.args.length - 2], '-p');
  assert.equal(agyInit.args[agyInit.args.length - 1], 'hi');
  assert.ok(agyInit.args.includes('--output-format'));
  assert.ok(agyInit.args.includes('stream-json'));
  assert.ok(agyInit.args.includes('--disable-slash-commands'));
  assert.ok(agyInit.args.includes('--mode'));
  assert.ok(agyInit.args.includes('auto'));
  assert.ok(agyInit.args.includes('--model'));
  assert.ok(agyInit.args.includes('gemini-3-pro'));
  assert.ok(agyInit.args.includes('--effort'));
  assert.ok(agyInit.args.includes('high'));
  assert.ok(agyInit.args.includes('--agent'));
  assert.ok(agyInit.args.includes('coder'));
  const agyResume = buildInvocation({ agentEntry: agyEntry, promptText: 'fix', promptFile, lastMessageFile: lastMsgFile, cwd: '/ws', permissionMode: 'danger-full-access', isResume: true, sessionId: 'conv-42' });
  assert.ok(agyResume.args.includes('--resume'));
  assert.ok(agyResume.args.includes('conv-42'));
  assert.ok(agyResume.args.includes('--dangerously-skip-permissions'));
  assert.ok(!agyResume.args.includes('--mode'));
});

test('parseAdapterOutput extracts sessionId and lastMessage for JSONL and JSON outputs', () => {
  const codexOut = [
    JSON.stringify({ type: 'thread.started', thread_id: 'th-abc' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Done!' } })
  ].join('\n');
  const parsedCodex = parseAdapterOutput({ adapter: 'codex', stdout: codexOut });
  assert.equal(parsedCodex.sessionId, 'th-abc');
  assert.equal(parsedCodex.lastMessage, 'Done!');

  const claudeOut = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl-stream-1' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working...' }] } }),
    JSON.stringify({ type: 'result', result: 'All tests pass' })
  ].join('\n');
  const parsedClaude = parseAdapterOutput({ adapter: 'claude', stdout: claudeOut });
  assert.equal(parsedClaude.sessionId, 'cl-stream-1');
  assert.equal(parsedClaude.lastMessage, 'All tests pass');

  const agyOut = [
    JSON.stringify({ event: 'init', conversation_id: 'agy-conv-9', init: { cwd: '/ws' } }),
    JSON.stringify({ event: 'step_update', step_update: { conversation_id: 'agy-conv-9', step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Dispatched ' } }),
    JSON.stringify({ event: 'result', result: { conversation_id: 'agy-conv-9', status: 'SUCCESS', response: 'Dispatched cleanly\n' } })
  ].join('\n');
  const parsedAgy = parseAdapterOutput({ adapter: 'agy', stdout: agyOut });
  assert.equal(parsedAgy.sessionId, 'agy-conv-9');
  assert.equal(parsedAgy.lastMessage, 'Dispatched cleanly');

  const ompOut = [
    JSON.stringify({ type: 'session', version: 3, id: 'omp-sess-1' }),
    JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Working on it' }] } }),
    JSON.stringify({ type: 'agent_end', messages: [{ role: 'assistant', content: [{ type: 'text', text: 'OMP done' }] }] })
  ].join('\n');
  const parsedOmp = parseAdapterOutput({ adapter: 'omp', stdout: ompOut });
  assert.equal(parsedOmp.sessionId, 'omp-sess-1');
  assert.equal(parsedOmp.lastMessage, 'OMP done');
});

test('extractLiveEvents formats streaming events across codex, pi, claude/agy, opencode, and custom adapters', () => {
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(65_000), '01:05');

  const codexCmd = extractLiveEvents('codex', JSON.stringify({
    type: 'item.started',
    item: { type: 'command_execution', command: 'npm test' }
  }));
  assert.equal(codexCmd.length, 1);
  assert.equal(codexCmd[0].kind, 'command');
  assert.match(codexCmd[0].text, /npm test/);

  const codexFile = extractLiveEvents('codex', JSON.stringify({
    type: 'item.completed',
    item: { type: 'file_change', changes: [{ kind: 'update', path: 'src/app.js' }] }
  }));
  assert.equal(codexFile[0].kind, 'file');
  assert.match(codexFile[0].text, /src\/app\.js/);

  const piTool = extractLiveEvents('pi', JSON.stringify({
    type: 'tool_execution_start',
    toolName: 'edit',
    args: { path: 'src/index.ts' }
  }));
  assert.equal(piTool[0].kind, 'tool');
  assert.match(piTool[0].text, /edit.*src\/index\.ts/);

  const ompSession = extractLiveEvents('omp', JSON.stringify({ type: 'session', version: 3, id: 'omp-sess-1' }));
  assert.deepEqual(ompSession, []);
  const ompStart = extractLiveEvents('omp', JSON.stringify({ type: 'agent_start' }));
  assert.equal(ompStart[0].kind, 'start');
  const ompTool = extractLiveEvents('omp', JSON.stringify({
    type: 'tool_execution_start',
    toolName: 'bash',
    args: { command: 'npm test' }
  }));
  assert.equal(ompTool[0].kind, 'tool');
  assert.match(ompTool[0].text, /bash.*npm test/);
  const ompToolErr = extractLiveEvents('omp', JSON.stringify({
    type: 'tool_execution_end',
    toolName: 'bash',
    isError: true,
    result: { content: [{ type: 'text', text: 'command failed' }] }
  }));
  assert.equal(ompToolErr[0].kind, 'error');
  assert.match(ompToolErr[0].text, /bash.*command failed/);
  const ompMessage = extractLiveEvents('omp', JSON.stringify({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'All done' }] }
  }));
  assert.equal(ompMessage[0].kind, 'message');
  assert.match(ompMessage[0].text, /All done/);

  const claudeBlocks = extractLiveEvents('claude', JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'Checking edge cases' },
        { type: 'tool_use', name: 'Bash', input: { command: 'pytest -q' } },
        { type: 'text', text: 'Updated parser' }
      ]
    }
  }));
  assert.deepEqual(claudeBlocks.map((e) => e.kind), ['thinking', 'tool', 'message']);

  const agyInitEv = extractLiveEvents('agy', JSON.stringify({
    event: 'init',
    conversation_id: 'agy-conv-1'
  }));
  assert.equal(agyInitEv[0].kind, 'start');
  const agyStepEv = extractLiveEvents('agy', JSON.stringify({
    event: 'step_update',
    step_update: { step_type: 'run_command', state: 'ACTIVE', command: 'npm test' }
  }));
  assert.equal(agyStepEv[0].kind, 'tool');
  assert.match(agyStepEv[0].text, /run_command.*npm test/);
  const agyResEv = extractLiveEvents('agy', JSON.stringify({
    event: 'result',
    result: { status: 'SUCCESS', response: 'Done in agy' }
  }));
  assert.equal(agyResEv[0].kind, 'message');
  assert.match(agyResEv[0].text, /Done in agy/);

  const ocTool = extractLiveEvents('opencode', JSON.stringify({
    type: 'tool_use',
    part: { tool: 'bash', state: { input: { command: 'ls -la' } } }
  }));
  assert.equal(ocTool[0].kind, 'tool');
  assert.match(ocTool[0].text, /ls -la/);

  const customLine = extractLiveEvents('custom', 'plain log line');
  assert.equal(customLine[0].kind, 'info');
  assert.equal(customLine[0].text, 'plain log line');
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

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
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
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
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

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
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
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installSkill and uninstallSkill install as real directory by default, support --link, and clean up', () => {
  const tmp = makeTempDir('aw-install-');
  const targetDir = path.join(tmp, 'skills', 'agent-dispatch');

  const first = installSkill({ targetDir });
  assert.equal(first.action, 'installed');
  assert.equal(first.mode, 'copy');
  assert.equal(fs.lstatSync(targetDir).isSymbolicLink(), false);
  assert.ok(fs.existsSync(path.join(targetDir, 'SKILL.md')));
  assert.ok(fs.existsSync(path.join(targetDir, 'scripts', 'dispatch.mjs')));

  const second = installSkill({ targetDir });
  assert.equal(second.action, 'updated');

  const linked = installSkill({ targetDir, copy: false, force: true });
  assert.equal(linked.action, 'updated');
  const linkedAgain = installSkill({ targetDir, copy: false });
  assert.equal(linkedAgain.action, 'already-linked');

  const removed = uninstallSkill({ targetDir });
  assert.equal(removed.action, 'uninstalled');
  assert.equal(fs.existsSync(targetDir), false);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('ephemeral npx source auto-copies, idempotently updates managed skill, and protects non-skill directories', () => {
  const tmp = makeTempDir('aw-npx-');
  const fakeNpxSkill = path.join(tmp, 'cache', '_npx', 'abc123', 'node_modules', 'agent-dispatch', 'skills', 'agent-dispatch');
  const targetDir = path.join(tmp, 'home', '.agents', 'skills', 'agent-dispatch');
  fs.mkdirSync(path.join(fakeNpxSkill, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(fakeNpxSkill, 'SKILL.md'), '---\nname: agent-dispatch\n---\nv1\n', 'utf8');
  fs.writeFileSync(path.join(fakeNpxSkill, 'scripts', 'dispatch.mjs'), 'export function detectAgents() { return { agents: [], unavailable: [], isGitRepo: false }; }\n', 'utf8');

  assert.equal(isEphemeralSourceDir(fakeNpxSkill), true);
  assert.equal(isEphemeralSourceDir(path.join(tmp, 'repo', 'skills', 'agent-dispatch')), false);

  const first = installSkill({ sourceDir: fakeNpxSkill, targetDir });
  assert.equal(first.action, 'installed');
  assert.equal(first.mode, 'copy-auto');
  assert.equal(fs.lstatSync(targetDir).isSymbolicLink(), false);
  assert.match(fs.readFileSync(path.join(targetDir, 'SKILL.md'), 'utf8'), /v1/);

  // Re-running from ephemeral source updates cleanly in place
  fs.writeFileSync(path.join(fakeNpxSkill, 'SKILL.md'), '---\nname: agent-dispatch\n---\nv2\n', 'utf8');
  const second = installSkill({ sourceDir: fakeNpxSkill, targetDir });
  assert.equal(second.action, 'updated');
  assert.equal(second.mode, 'copy-auto');
  assert.match(fs.readFileSync(path.join(targetDir, 'SKILL.md'), 'utf8'), /v2/);

  // Non-skill directory should not be clobbered without --force even in ephemeral mode
  const unmanagedDir = path.join(tmp, 'unmanaged');
  fs.mkdirSync(unmanagedDir, { recursive: true });
  fs.writeFileSync(path.join(unmanagedDir, 'notes.txt'), 'keep me\n', 'utf8');
  assert.throws(() => installSkill({ sourceDir: fakeNpxSkill, targetDir: unmanagedDir }), /Target already exists/);
  assert.equal(fs.readFileSync(path.join(unmanagedDir, 'notes.txt'), 'utf8'), 'keep me\n');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('multi-agent detection, --agent filtering, and safe fenced-block / standalone rule management', () => {
  const tmp = makeTempDir('aw-multi-');
  const homeDir = path.join(tmp, 'home');
  const wsDir = path.join(tmp, 'project');
  fs.mkdirSync(path.join(homeDir, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.gemini', 'config'), { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  // Global auto-detect includes cross-agent standard + detected claude & antigravity only
  assert.deepEqual(detectHostAgents(homeDir), ['agents', 'claude', 'antigravity']);
  const autoGlobal = parseArgs([], { homeDir, cwd: wsDir });
  assert.equal(autoGlobal.scope, 'global');
  assert.deepEqual(autoGlobal.selectedAgents, ['agents', 'claude', 'antigravity']);
  assert.deepEqual(
    autoGlobal.skillTargets.map((t) => t.targetDir),
    [
      path.join(homeDir, '.agents', 'skills', 'agent-dispatch'),
      path.join(homeDir, '.claude', 'skills', 'agent-dispatch'),
      path.join(homeDir, '.gemini', 'config', 'skills', 'agent-dispatch')
    ]
  );

  // Explicit --agent list & --agent all & error validation
  const explicit = parseArgs(['--agent', 'codex,opencode'], { homeDir, cwd: wsDir });
  assert.deepEqual(explicit.selectedAgents, ['codex', 'opencode']);
  const allTargets = parseArgs(['--agent', 'all'], { homeDir, cwd: wsDir });
  assert.equal(allTargets.selectedAgents.length, 12);
  assert.throws(() => parseArgs(['--agent', 'unknown-agent'], { homeDir, cwd: wsDir }), /Unknown agent target/);
  assert.throws(() => parseArgs(['--target', tmp, '--agent', 'claude'], { homeDir, cwd: wsDir }), /Cannot specify both/);

  // omp host target detection and global/workspace path resolution
  fs.mkdirSync(path.join(homeDir, '.omp'), { recursive: true });
  assert.ok(detectHostAgents(homeDir).includes('omp'));
  const ompGlobal = parseArgs(['--agent', 'omp'], { homeDir, cwd: wsDir });
  assert.equal(ompGlobal.scope, 'global');
  assert.deepEqual(
    ompGlobal.skillTargets.map((t) => t.targetDir),
    [path.join(homeDir, '.omp', 'agent', 'skills', 'agent-dispatch')]
  );
  assert.deepEqual(
    ompGlobal.ruleTargets.map((r) => r.rulePath),
    [path.join(homeDir, '.omp', 'agent', 'AGENTS.md')]
  );
  const ompProject = parseArgs(['--workspace', wsDir, '--agent', 'omp'], { homeDir, cwd: wsDir });
  assert.equal(ompProject.scope, 'workspace');
  assert.deepEqual(
    ompProject.skillTargets.map((t) => t.targetDir),
    [path.join(wsDir, '.omp', 'skills', 'agent-dispatch')]
  );
  assert.deepEqual(
    ompProject.ruleTargets.map((r) => r.rulePath),
    [path.join(wsDir, 'AGENTS.md')]
  );

  // Shared instruction file (CLAUDE.md) preserves existing user content before and after block
  const claudeMd = path.join(homeDir, '.claude', 'CLAUDE.md');
  fs.writeFileSync(claudeMd, '# Personal Rules\nAlways write tests.\n', 'utf8');

  const blockInstall = installRule({ rulePath: claudeMd, kind: 'block', content: MANAGED_RULE_BLOCK });
  assert.equal(blockInstall.action, 'installed');
  const afterInstall = fs.readFileSync(claudeMd, 'utf8');
  assert.match(afterInstall, /^# Personal Rules\nAlways write tests\.\n\n<!-- agent-dispatch:start -->/);
  assert.match(afterInstall, /<!-- agent-dispatch:end -->\n$/);

  const blockRepeat = installRule({ rulePath: claudeMd, kind: 'block', content: MANAGED_RULE_BLOCK });
  assert.equal(blockRepeat.action, 'already-configured');

  // Outdated managed block updates cleanly in place without disturbing surrounding text
  fs.writeFileSync(claudeMd, '# Top\n\n<!-- agent-dispatch:start -->\nold\n<!-- agent-dispatch:end -->\n\n# Bottom\n', 'utf8');
  const blockUpdated = installRule({ rulePath: claudeMd, kind: 'block', content: MANAGED_RULE_BLOCK });
  assert.equal(blockUpdated.action, 'updated');
  assert.match(fs.readFileSync(claudeMd, 'utf8'), /# Top\n\n<!-- agent-dispatch:start -->[\s\S]*# Bottom\n/);

  const blockRemoved = uninstallRule({ rulePath: claudeMd, kind: 'block' });
  assert.equal(blockRemoved.action, 'uninstalled');
  assert.equal(blockRemoved.fileRemoved, false);
  assert.equal(fs.readFileSync(claudeMd, 'utf8'), '# Top\n\n# Bottom\n');

  // Newly created shared file is removed completely when its only block is uninstalled
  const freshAgentsMd = path.join(wsDir, 'AGENTS.md');
  assert.equal(installRule({ rulePath: freshAgentsMd, kind: 'block', content: MANAGED_RULE_BLOCK }).action, 'installed');
  const removedEmpty = uninstallRule({ rulePath: freshAgentsMd, kind: 'block' });
  assert.equal(removedEmpty.action, 'uninstalled');
  assert.equal(removedEmpty.fileRemoved, true);
  assert.equal(fs.existsSync(freshAgentsMd), false);

  // Standalone rule files (Antigravity & Cursor) + unsupported global Cursor rule
  const agyRule = path.join(homeDir, '.gemini', 'config', 'rules', 'agent-dispatch.md');
  assert.equal(installRule({ rulePath: agyRule, kind: 'file', content: ANTIGRAVITY_RULE_CONTENT }).action, 'installed');
  assert.equal(installRule({ rulePath: agyRule, kind: 'file', content: ANTIGRAVITY_RULE_CONTENT }).action, 'already-configured');
  assert.equal(uninstallRule({ rulePath: agyRule, kind: 'file' }).action, 'uninstalled');
  assert.equal(fs.existsSync(agyRule), false);

  const cursorRule = path.join(wsDir, '.cursor', 'rules', 'agent-dispatch.mdc');
  assert.equal(installRule({ rulePath: cursorRule, kind: 'file', content: CURSOR_RULE_CONTENT }).action, 'installed');
  assert.equal(fs.readFileSync(cursorRule, 'utf8'), CURSOR_RULE_CONTENT);

  const skippedCursorGlobal = installRule({ kind: 'unsupported', reason: 'UI managed' });
  assert.equal(skippedCursorGlobal.action, 'skipped');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('install CLI supports --workspace, --agent, --with-rule, post-install detect JSON, and --uninstall', () => {
  const tmp = makeTempDir('aw-cli-');
  const wsDir = path.join(tmp, 'project');
  fs.mkdirSync(wsDir, { recursive: true });

  const parsed = parseArgs(['--workspace', wsDir, '--with-rule', '--copy'], { homeDir: tmp, cwd: tmp });
  assert.equal(parsed.scope, 'workspace');
  assert.equal(parsed.target, path.join(wsDir, '.agents', 'skills', 'agent-dispatch'));
  assert.equal(parsed.ruleTargets[0].rulePath, path.join(wsDir, 'AGENTS.md'));
  assert.throws(() => parseArgs(['--workspace', wsDir, '--target', tmp]), /Cannot specify both/);

  const installScript = path.resolve('scripts/install.mjs');
  const res = spawnSync(
    process.execPath,
    [installScript, '--workspace', wsDir, '--agent', 'agents,claude,cursor,antigravity', '--with-rule', '--copy'],
    { encoding: 'utf8', windowsHide: true }
  );
  assert.equal(res.status, 0, `install CLI failed: ${res.stderr}`);
  const payload = JSON.parse(res.stdout);
  assert.equal(payload.ok, true);
  assert.equal(payload.scope, 'workspace');
  // agents + antigravity deduplicate to .agents/skills/agent-dispatch, plus claude and cursor
  assert.equal(payload.targets.length, 3);
  assert.ok(payload.targets.every((t) => t.action === 'installed'));
  assert.equal(payload.rules.length, 4);
  assert.ok(payload.rules.every((r) => r.action === 'installed'));
  assert.ok(Array.isArray(payload.detected.available));
  assert.ok(Array.isArray(payload.detected.unavailable));
  for (const agent of payload.detected.available) {
    assert.ok(agent.kind, 'available agent should include kind');
    assert.ok(agent.resolvedPath, 'available agent should include resolvedPath');
  }
  assert.match(fs.readFileSync(path.join(wsDir, 'AGENTS.md'), 'utf8'), /<!-- agent-dispatch:start -->/);
  assert.match(fs.readFileSync(path.join(wsDir, 'CLAUDE.md'), 'utf8'), /<!-- agent-dispatch:start -->/);
  assert.equal(fs.readFileSync(path.join(wsDir, '.agents', 'rules', 'agent-dispatch.md'), 'utf8'), ANTIGRAVITY_RULE_CONTENT);
  assert.equal(fs.readFileSync(path.join(wsDir, '.cursor', 'rules', 'agent-dispatch.mdc'), 'utf8'), CURSOR_RULE_CONTENT);

  // Auto-discovering workspace uninstall cleans all installed targets and rules without specifying --agent
  const unres = spawnSync(process.execPath, [installScript, '--workspace', wsDir, '--uninstall', '--with-rule'], {
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(unres.status, 0, `uninstall CLI failed: ${unres.stderr}`);
  const unpayload = JSON.parse(unres.stdout);
  assert.equal(unpayload.ok, true);
  assert.ok(unpayload.targets.every((t) => t.action === 'uninstalled'));
  assert.ok(unpayload.rules.every((r) => r.action === 'uninstalled'));
  assert.equal(fs.existsSync(path.join(wsDir, '.agents', 'skills', 'agent-dispatch')), false);
  assert.equal(fs.existsSync(path.join(wsDir, '.claude', 'skills', 'agent-dispatch')), false);
  assert.equal(fs.existsSync(path.join(wsDir, '.cursor', 'skills', 'agent-dispatch')), false);
  assert.equal(fs.existsSync(path.join(wsDir, 'AGENTS.md')), false);
  assert.equal(fs.existsSync(path.join(wsDir, 'CLAUDE.md')), false);
  assert.equal(fs.existsSync(path.join(wsDir, '.agents', 'rules', 'agent-dispatch.md')), false);
  assert.equal(fs.existsSync(path.join(wsDir, '.cursor', 'rules', 'agent-dispatch.mdc')), false);

  const listRes = spawnSync(process.execPath, [installScript, '--list-agents'], {
    encoding: 'utf8',
    windowsHide: true
  });
  assert.equal(listRes.status, 0, `list-agents failed: ${listRes.stderr}`);
  const listPayload = JSON.parse(listRes.stdout);
  assert.equal(listPayload.ok, true);
  assert.equal(listPayload.agents.length, 12);
  assert.ok(Array.isArray(listPayload.mcpClients) && listPayload.mcpClients.length >= 7);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('runWorker streams live progress to onProgress, progressLog, activityLog, and CLI stderr without polluting stdout JSON', async () => {
  const tmp = makeTempDir('aw-stream-');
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
    'codex',
    `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
fs.readFileSync(0, 'utf8');

console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-live-1' }));
console.log(JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'npm test' } }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test', exit_code: 0 } }));
fs.writeFileSync(path.join(process.cwd(), 'tracked.txt'), 'streamed-update\\n', 'utf8');
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ kind: 'update', path: 'tracked.txt' }] } }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All done!' } }));
if (outFile) fs.writeFileSync(outFile, 'All done!', 'utf8');
`
  );

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const liveLines = [];
    const res = await runWorker({
      agentId: 'codex',
      cwd: repoDir,
      promptText: 'run live stream test',
      homeDir,
      envPath: binDir,
      onProgress: (entry) => liveLines.push(entry)
    });

    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(res.artifacts.progressLog));
    assert.ok(res.activityTotalSteps >= 5);
    assert.ok(liveLines.some((e) => e.kind === 'command' && e.text.includes('npm test')));
    assert.ok(liveLines.some((e) => e.kind === 'file' && e.text.includes('tracked.txt')));
    assert.ok(liveLines.some((e) => e.kind === 'done'));

    const logText = fs.readFileSync(res.artifacts.progressLog, 'utf8');
    assert.match(logText, /\[codex #1 \d\d:\d\d\] 🔧 执行命令: npm test/);
    assert.match(logText, /\[codex #1 \d\d:\d\d\] ✏️ 文件变更: update tracked\.txt/);

    // Verify CLI mode streams progress to stderr while keeping stdout valid JSON
    const promptPath = path.join(tmp, 'brief.md');
    fs.writeFileSync(promptPath, 'cli stream check', 'utf8');
    const dispatchScript = path.resolve('skills/agent-dispatch/scripts/dispatch.mjs');
    const cliEnv = {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
      Path: `${binDir}${path.delimiter}${process.env.Path || process.env.PATH || ''}`,
      AGENT_DISPATCH_RUN_DIR: runBaseDir
    };

    const cliRun = spawnSync(
      process.execPath,
      [dispatchScript, 'run', '--agent', 'codex', '--cwd', repoDir, '--prompt-file', promptPath],
      { encoding: 'utf8', env: cliEnv, windowsHide: true }
    );
    assert.equal(cliRun.status, 0, `dispatch CLI failed: ${cliRun.stderr}`);
    const parsedStdout = JSON.parse(cliRun.stdout);
    assert.equal(parsedStdout.ok, true);
    assert.ok(parsedStdout.activityLog.length >= 5);
    assert.match(cliRun.stderr, /\[codex #1 \d\d:\d\d\] ▶️ 启动 codex/);
    assert.match(cliRun.stderr, /\[codex #1 \d\d:\d\d\] 🔧 执行命令: npm test/);

    // --quiet suppresses live stderr stream
    const quietRun = spawnSync(
      process.execPath,
      [dispatchScript, 'run', '--agent', 'codex', '--cwd', repoDir, '--prompt-file', promptPath, '--quiet'],
      { encoding: 'utf8', env: cliEnv, windowsHide: true }
    );
    assert.equal(quietRun.status, 0, `dispatch CLI --quiet failed: ${quietRun.stderr}`);
    assert.equal(quietRun.stderr.trim(), '');
    assert.equal(JSON.parse(quietRun.stdout).ok, true);
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runBatch supports mixed agents and same-agent fan-out, Wave 1->Wave 2 worktree seeding, partial rework, and CLI commands', async () => {
  const tmp = makeTempDir('aw-batch-');
  const binDir = path.join(tmp, 'bin');
  const repoDir = path.join(tmp, 'repo');
  const runBaseDir = path.join(tmp, 'runs');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  initGitRepo(repoDir);

  // Fake codex writes target file named in prompt ("WRITE:<file>:<content>") and optionally reads "READ:<file>"
  createFakeCli(
    binDir,
    'codex',
    `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
const prompt = fs.readFileSync(0, 'utf8').trim();
const isResume = args[1] === 'resume';

if (prompt.startsWith('FAIL_FIRST') && !isResume) {
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-fail-once' }));
  if (outFile) fs.writeFileSync(outFile, 'simulated failure', 'utf8');
  process.exit(1);
}

const readMatch = prompt.match(/READ:([^\\s]+)/);
let readVal = '';
if (readMatch) {
  readVal = fs.readFileSync(path.join(process.cwd(), readMatch[1]), 'utf8').trim();
}
const writeMatch = prompt.match(/WRITE:([^:]+):(.+)/);
if (writeMatch) {
  const [, rel, body] = writeMatch;
  const full = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, (readVal ? readVal + '+' : '') + body + '\\n', 'utf8');
}
console.log(JSON.stringify({ type: 'thread.started', thread_id: isResume ? args[args.length - 2] : 'th-ok' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'codex ok' } }));
if (outFile) fs.writeFileSync(outFile, 'codex ok', 'utf8');
`
  );

  createFakeCli(
    binDir,
    'pi',
    `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const atArg = args.find((a) => a.startsWith('@'));
const prompt = atArg ? fs.readFileSync(atArg.slice(1), 'utf8').trim() : '';
const writeMatch = prompt.match(/WRITE:([^:]+):(.+)/);
if (writeMatch) {
  const [, rel, body] = writeMatch;
  const full = path.join(process.cwd(), rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body + '\\n', 'utf8');
}
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'pi ok' }] } }));
`
  );

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    // Wave 1: mixed agents (codex x2 + pi x1) with concurrency 2; one codex fails first then gets reworked
    const progressEvents = [];
    const wave1 = await runBatch({
      cwd: repoDir,
      concurrency: 2,
      homeDir,
      envPath: binDir,
      onProgress: (ev) => progressEvents.push(ev),
      tasks: [
        { id: 'api', agent: 'codex', prompt: 'WRITE:src/api.txt:api-v1' },
        { id: 'ui', agent: 'pi', prompt: 'WRITE:src/ui.txt:ui-v1' },
        { id: 'worker', agent: 'codex', prompt: 'FAIL_FIRST WRITE:src/worker.txt:worker-v1' }
      ]
    });

    assert.equal(wave1.ok, false);
    assert.equal(wave1.isolation, 'worktree');
    assert.equal(wave1.concurrency, 2);
    assert.equal(wave1.summary.total, 3);
    assert.equal(wave1.summary.succeeded, 2);
    assert.equal(wave1.summary.failed, 1);
    assert.equal(wave1.overlappingFiles.length, 0);
    assert.ok(progressEvents.some((e) => e.line.includes('[api/codex #1')));
    assert.ok(progressEvents.some((e) => e.line.includes('[ui/pi #1')));
    assert.ok(fs.existsSync(wave1.artifacts.progressLog));

    // Main workspace is untouched before batch-apply
    assert.equal(fs.existsSync(path.join(repoDir, 'src', 'api.txt')), false);

    // Rework ONLY the failed 'worker' subtask via --resume-run
    const failedTask = wave1.tasks.find((t) => t.taskId === 'worker');
    assert.equal(failedTask.ok, false);
    assert.ok(failedTask.runId);
    const reworked = await runWorker({
      agentId: 'codex',
      cwd: repoDir,
      resumeRunId: failedTask.runId,
      promptText: 'WRITE:src/worker.txt:worker-fixed',
      homeDir,
      envPath: binDir
    });
    assert.equal(reworked.ok, true);
    assert.equal(reworked.round, 2);

    // batch-apply automatically picks up the reworked worker alongside api and ui
    const applied1 = applyBatch({ batchId: wave1.batchId });
    assert.equal(applied1.ok, true);
    assert.equal(applied1.applied, true);
    assert.deepEqual(applied1.appliedFiles, ['src/api.txt', 'src/ui.txt', 'src/worker.txt']);
    assert.equal(fs.readFileSync(path.join(repoDir, 'src', 'api.txt'), 'utf8'), 'api-v1\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'src', 'ui.txt'), 'utf8'), 'ui-v1\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'src', 'worker.txt'), 'utf8'), 'worker-fixed\n');

    const cleaned1 = cleanBatch({ batchId: wave1.batchId });
    assert.equal(cleaned1.ok, true);
    assert.ok(cleaned1.cleanedTasks.every((t) => t.cleaned === true));

    // Wave 2 via CLI: worktrees automatically inherit Wave 1's UNCOMMITTED src/api.txt!
    const manifestPath = path.join(tmp, 'wave2-manifest.json');
    const promptPath = path.join(tmp, 'wave2-t1.md');
    fs.writeFileSync(promptPath, 'READ:src/api.txt WRITE:src/consumer.txt:consumed', 'utf8');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        cwd: repoDir,
        concurrency: 2,
        tasks: [
          { id: 'consumer', agent: 'codex', promptFile: './wave2-t1.md' },
          { id: 'docs', agent: 'pi', prompt: 'WRITE:docs/readme.txt:wave2-docs' }
        ]
      }),
      'utf8'
    );

    const dispatchScript = path.resolve('skills/agent-dispatch/scripts/dispatch.mjs');
    const cliEnv = {
      ...process.env,
      PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
      Path: `${binDir}${path.delimiter}${process.env.Path || process.env.PATH || ''}`,
      AGENT_DISPATCH_RUN_DIR: runBaseDir
    };

    const batchCli = spawnSync(
      process.execPath,
      [dispatchScript, 'run-batch', '--manifest', manifestPath],
      { encoding: 'utf8', env: cliEnv, windowsHide: true }
    );
    assert.equal(batchCli.status, 0, `run-batch CLI failed: ${batchCli.stderr}`);
    assert.match(batchCli.stderr, /\[consumer\/codex #1/);
    assert.match(batchCli.stderr, /\[batch \d\d:\d\d\]/);
    const wave2 = JSON.parse(batchCli.stdout);
    assert.equal(wave2.ok, true);
    const consumerTask = wave2.tasks.find((t) => t.taskId === 'consumer');
    // Seeded Wave 1 files must NOT show up as consumer's newUntrackedFiles
    assert.deepEqual(consumerTask.newUntrackedFiles, ['src/consumer.txt']);
    assert.ok(consumerTask.seededDirtyFiles.includes('src/api.txt'));

    const applyCli = spawnSync(
      process.execPath,
      [dispatchScript, 'batch-apply', '--batch-id', wave2.batchId],
      { encoding: 'utf8', env: cliEnv, windowsHide: true }
    );
    assert.equal(applyCli.status, 0, `batch-apply CLI failed: ${applyCli.stderr}`);
    const applied2 = JSON.parse(applyCli.stdout);
    assert.equal(applied2.ok, true);
    assert.deepEqual(applied2.appliedFiles, ['docs/readme.txt', 'src/consumer.txt']);
    assert.equal(fs.readFileSync(path.join(repoDir, 'src', 'consumer.txt'), 'utf8'), 'api-v1+consumed\n');
    assert.equal(fs.readFileSync(path.join(repoDir, 'docs', 'readme.txt'), 'utf8'), 'wave2-docs\n');

    const cleanCli = spawnSync(
      process.execPath,
      [dispatchScript, 'batch-clean', '--batch-id', wave2.batchId],
      { encoding: 'utf8', env: cliEnv, windowsHide: true }
    );
    assert.equal(cleanCli.status, 0, `batch-clean CLI failed: ${cleanCli.stderr}`);
    assert.equal(JSON.parse(cleanCli.stdout).ok, true);
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('applyBatch blocks and leaves main workspace untouched when parallel tasks edit the same file', async () => {
  const tmp = makeTempDir('aw-conflict-');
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
    'codex',
    `
import fs from 'node:fs';
import path from 'node:path';

const prompt = fs.readFileSync(0, 'utf8').trim();
fs.writeFileSync(path.join(process.cwd(), 'tracked.txt'), prompt + '\\n', 'utf8');
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-c' }));
`
  );

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const batch = await runBatch({
      cwd: repoDir,
      homeDir,
      envPath: binDir,
      tasks: [
        { id: 't1', agent: 'codex', prompt: 'edit-from-t1' },
        { id: 't2', agent: 'codex', prompt: 'edit-from-t2' }
      ]
    });

    assert.equal(batch.ok, true);
    assert.deepEqual(batch.overlappingFiles, [{ path: 'tracked.txt', tasks: ['t1', 't2'] }]);

    const applyRes = applyBatch({ batchId: batch.batchId });
    assert.equal(applyRes.ok, false);
    assert.equal(applyRes.applied, false);
    assert.equal(applyRes.conflicts.length, 1);
    assert.equal(applyRes.conflicts[0].path, 'tracked.txt');
    assert.equal(applyRes.conflicts[0].kind, 'cross-task');
    assert.equal(applyRes.conflicts[0].tasks.length, 2);
    // Main workspace must remain completely untouched
    assert.equal(fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'), 'initial\n');

    // Selecting only one non-conflicting task via --tasks still works cleanly
    const singleApply = applyBatch({ batchId: batch.batchId, taskIds: ['t1'] });
    assert.equal(singleApply.ok, true);
    assert.equal(fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'), 'edit-from-t1\n');

    cleanBatch({ batchId: batch.batchId });
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function createFakeCommand(binDir, name) {
  if (process.platform === 'win32') {
    fs.writeFileSync(path.join(binDir, `${name}.cmd`), '@echo off\r\n', 'utf8');
  } else {
    const filePath = path.join(binDir, name);
    fs.writeFileSync(filePath, '#!/usr/bin/env sh\n', 'utf8');
    fs.chmodSync(filePath, 0o755);
  }
}

test('modular adapter registry exposes ordered builtins, handlers, and dispatch re-exports', () => {
  const expectedIds = ['pi', 'omp', 'codex', 'claude', 'opencode', 'agy', 'copilot', 'qwen'];
  assert.deepEqual(BUILTIN_ADAPTERS.map((a) => a.id), expectedIds);
  assert.deepEqual(DISPATCH_BUILTIN_ADAPTERS, BUILTIN_ADAPTERS);
  assert.ok(ADAPTER_MAP instanceof Map);
  for (const id of [...expectedIds, 'custom']) {
    const handler = ADAPTER_MAP.get(id);
    assert.ok(handler, `missing adapter handler for ${id}`);
    assert.equal(typeof handler.buildInvocation, 'function');
    assert.equal(typeof handler.parseAdapterOutput, 'function');
    assert.equal(typeof handler.extractLiveEvents, 'function');
  }
  assert.equal(ADAPTER_MAP.get('copilot').command, 'copilot');
  assert.equal(ADAPTER_MAP.get('qwen').command, 'qwen');
  assert.equal(ADAPTER_MAP.get('copilot').supportsResume, true);
  assert.equal(ADAPTER_MAP.get('qwen').supportsResume, true);
});

test('detectAgents resolves copilot and qwen builtins/profiles and respects hideBuiltins', () => {
  const tmp = makeTempDir('aw-detect-new-');
  const binDir = path.join(tmp, 'bin');
  const homeDir = path.join(tmp, 'home');
  const wsDir = path.join(tmp, 'workspace');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.agents'), { recursive: true });
  fs.mkdirSync(path.join(wsDir, '.agents'), { recursive: true });

  const missing = detectAgents({ cwd: wsDir, homeDir, envPath: binDir });
  for (const id of ['copilot', 'qwen']) {
    const entry = missing.unavailable.find((u) => u.id === id);
    assert.ok(entry, `${id} should be unavailable when not on PATH`);
    assert.equal(entry.kind, 'builtin');
    assert.equal(entry.reason, 'Command not found on PATH');
  }

  createFakeCommand(binDir, 'copilot');
  createFakeCommand(binDir, 'qwen');

  const detected = detectAgents({ cwd: wsDir, homeDir, envPath: binDir });
  const copilotBuiltin = detected.agents.find((a) => a.id === 'copilot');
  assert.ok(copilotBuiltin);
  assert.equal(copilotBuiltin.kind, 'builtin');
  assert.equal(copilotBuiltin.adapter, 'copilot');
  assert.equal(copilotBuiltin.supportsResume, true);
  const qwenBuiltin = detected.agents.find((a) => a.id === 'qwen');
  assert.ok(qwenBuiltin);
  assert.equal(qwenBuiltin.kind, 'builtin');
  assert.equal(qwenBuiltin.adapter, 'qwen');
  assert.equal(qwenBuiltin.supportsResume, true);

  const cfgPath = path.join(wsDir, '.agents', 'agent-dispatch.json');
  fs.writeFileSync(
    cfgPath,
    JSON.stringify({
      profiles: {
        'copilot-fast': { adapter: 'copilot', label: 'copilot (fast)', model: 'gpt-5', agent: 'coder' },
        'qwen-edit': { adapter: 'qwen', label: 'qwen (edit)', model: 'qwen3-coder-plus' }
      }
    }),
    'utf8'
  );
  const withProfiles = detectAgents({ cwd: wsDir, homeDir, envPath: binDir });
  const copilotProfile = withProfiles.agents.find((a) => a.id === 'copilot-fast');
  assert.ok(copilotProfile);
  assert.equal(copilotProfile.kind, 'profile');
  assert.equal(copilotProfile.adapter, 'copilot');
  assert.equal(copilotProfile.profile.agent, 'coder');
  const qwenProfile = withProfiles.agents.find((a) => a.id === 'qwen-edit');
  assert.ok(qwenProfile);
  assert.equal(qwenProfile.kind, 'profile');
  assert.equal(qwenProfile.adapter, 'qwen');
  assert.equal(qwenProfile.profile.model, 'qwen3-coder-plus');

  fs.writeFileSync(cfgPath, JSON.stringify({ defaults: { hideBuiltins: ['copilot', 'qwen'] } }), 'utf8');
  const hidden = detectAgents({ cwd: wsDir, homeDir, envPath: binDir });
  for (const id of ['copilot', 'qwen']) {
    assert.ok(!hidden.agents.some((a) => a.id === id), `hidden ${id} should not be available`);
    assert.ok(!hidden.unavailable.some((u) => u.id === id), `hidden ${id} should not be unavailable`);
  }

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('buildInvocation generates least-privilege flags, resume args, and oversized prompt fallback for copilot and qwen', () => {
  const promptFile = '/tmp/brief.md';
  const lastMessageFile = '/tmp/last.txt';

  const copilotEntry = {
    id: 'copilot-fast',
    adapter: 'copilot',
    profile: { model: 'gpt-5', agent: 'coder', extraArgs: ['--allow-tool', 'shell'] }
  };
  const copilotInit = buildInvocation({
    agentEntry: copilotEntry,
    promptText: 'hi',
    promptFile,
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'workspace-write',
    isResume: false
  });
  assert.equal(copilotInit.stdinText, null);
  assert.equal(copilotInit.sessionId, null);
  assert.equal(copilotInit.usesLastMessageFile, false);
  assert.deepEqual(copilotInit.args, [
    '--output-format', 'json', '--autopilot', '--allow-tool', 'write',
    '--model', 'gpt-5', '--agent', 'coder', '--allow-tool', 'shell', '-p', 'hi'
  ]);

  const copilotResume = buildInvocation({
    agentEntry: { id: 'copilot', adapter: 'copilot', profile: {} },
    promptText: 'fix',
    promptFile,
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'danger-full-access',
    isResume: true,
    sessionId: 'cp-sess-9'
  });
  assert.equal(copilotResume.stdinText, null);
  assert.equal(copilotResume.sessionId, 'cp-sess-9');
  assert.deepEqual(copilotResume.args, [
    '--output-format', 'json', '--autopilot', '--yolo',
    '--resume', 'cp-sess-9', '-p', 'fix'
  ]);

  const hugePrompt = 'x'.repeat(16001);
  const copilotHuge = buildInvocation({
    agentEntry: { id: 'copilot', adapter: 'copilot', profile: {} },
    promptText: hugePrompt,
    promptFile: '/tmp/huge-brief.md',
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'workspace-write',
    isResume: false
  });
  assert.equal(copilotHuge.args[copilotHuge.args.length - 2], '-p');
  assert.equal(
    copilotHuge.args[copilotHuge.args.length - 1],
    'Read and execute all instructions in "/tmp/huge-brief.md" and verify your changes.'
  );
  const exactPrompt = 'y'.repeat(16000);
  const copilotExact = buildInvocation({
    agentEntry: { id: 'copilot', adapter: 'copilot', profile: {} },
    promptText: exactPrompt,
    promptFile,
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'workspace-write',
    isResume: false
  });
  assert.equal(copilotExact.args[copilotExact.args.length - 1], exactPrompt);

  const qwenEntry = {
    id: 'qwen-edit',
    adapter: 'qwen',
    profile: { model: 'qwen3-coder-plus', extraArgs: ['--foo', 'bar'] }
  };
  const qwenInit = buildInvocation({
    agentEntry: qwenEntry,
    promptText: 'hi',
    promptFile,
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'workspace-write',
    isResume: false
  });
  assert.equal(qwenInit.stdinText, null);
  assert.equal(qwenInit.sessionId, null);
  assert.equal(qwenInit.usesLastMessageFile, false);
  assert.deepEqual(qwenInit.args, [
    '--output-format', 'stream-json', '--approval-mode', 'auto-edit',
    '-m', 'qwen3-coder-plus', '--foo', 'bar', '-p', 'hi'
  ]);

  const qwenResume = buildInvocation({
    agentEntry: { id: 'qwen', adapter: 'qwen', profile: {} },
    promptText: 'fix',
    promptFile,
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'danger-full-access',
    isResume: true,
    sessionId: 'qw-sess-7'
  });
  assert.equal(qwenResume.stdinText, null);
  assert.equal(qwenResume.sessionId, 'qw-sess-7');
  assert.deepEqual(qwenResume.args, [
    '--output-format', 'stream-json', '--yolo',
    '--resume', 'qw-sess-7', '-p', 'fix'
  ]);

  const qwenHuge = buildInvocation({
    agentEntry: { id: 'qwen', adapter: 'qwen', profile: {} },
    promptText: hugePrompt,
    promptFile: '/tmp/huge-brief.md',
    lastMessageFile,
    cwd: '/ws',
    permissionMode: 'workspace-write',
    isResume: false
  });
  assert.equal(qwenHuge.args[qwenHuge.args.length - 2], '-p');
  assert.equal(
    qwenHuge.args[qwenHuge.args.length - 1],
    'Read and execute all instructions in "/tmp/huge-brief.md" and verify your changes.'
  );
});

test('parseAdapterOutput extracts sessionId and lastMessage for copilot and qwen output formats', () => {
  const copilotOut = [
    JSON.stringify({ type: 'session.start', sessionId: 'cp-sess-1' }),
    JSON.stringify({ type: 'tool.execution_start', data: { toolName: 'edit', arguments: { path: 'src/a.ts' } } }),
    JSON.stringify({ type: 'tool.execution_complete', data: { toolName: 'edit', success: true } }),
    JSON.stringify({ type: 'assistant.message', data: { content: 'Working on it' } }),
    JSON.stringify({ type: 'result', result: 'Copilot done' })
  ].join('\n');
  const parsedCopilot = parseAdapterOutput({ adapter: 'copilot', stdout: copilotOut });
  assert.equal(parsedCopilot.sessionId, 'cp-sess-1');
  assert.equal(parsedCopilot.lastMessage, 'Copilot done');

  const copilotMsgOnly = [
    JSON.stringify({ type: 'session.start', session_id: 'cp-sess-2' }),
    JSON.stringify({ type: 'assistant.message', data: { content: 'Only message' } })
  ].join('\n');
  const parsedCopilotMsg = parseAdapterOutput({ adapter: 'copilot', stdout: copilotMsgOnly });
  assert.equal(parsedCopilotMsg.sessionId, 'cp-sess-2');
  assert.equal(parsedCopilotMsg.lastMessage, 'Only message');

  const qwenClaudeOut = [
    JSON.stringify({ type: 'system', subtype: 'init', session_id: 'qw-claude-1' }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Working...' }] } }),
    JSON.stringify({ type: 'result', result: 'Qwen claude done' })
  ].join('\n');
  const parsedQwenClaude = parseAdapterOutput({ adapter: 'qwen', stdout: qwenClaudeOut });
  assert.equal(parsedQwenClaude.sessionId, 'qw-claude-1');
  assert.equal(parsedQwenClaude.lastMessage, 'Qwen claude done');

  const qwenGeminiOut = [
    JSON.stringify({ type: 'init', session_id: 'qw-gem-2' }),
    JSON.stringify({ type: 'message', role: 'assistant', delta: true, content: 'Hel' }),
    JSON.stringify({ type: 'message', role: 'assistant', delta: true, content: 'lo' }),
    JSON.stringify({ type: 'result', payload: { response: 'Qwen gemini done' } })
  ].join('\n');
  const parsedQwenGemini = parseAdapterOutput({ adapter: 'qwen', stdout: qwenGeminiOut });
  assert.equal(parsedQwenGemini.sessionId, 'qw-gem-2');
  assert.equal(parsedQwenGemini.lastMessage, 'Qwen gemini done');

  const qwenDeltaOnly = [
    JSON.stringify({ type: 'init', session_id: 'qw-delta' }),
    JSON.stringify({ type: 'message', role: 'assistant', delta: true, content: 'Part ' }),
    JSON.stringify({ type: 'message', role: 'assistant', delta: true, content: 'two' })
  ].join('\n');
  const parsedQwenDelta = parseAdapterOutput({ adapter: 'qwen', stdout: qwenDeltaOnly });
  assert.equal(parsedQwenDelta.sessionId, 'qw-delta');
  assert.equal(parsedQwenDelta.lastMessage, 'Part two');

  const qwenSingle = parseAdapterOutput({
    adapter: 'qwen',
    stdout: JSON.stringify({ type: 'result', session_id: 'qw-single', result: 'single done' })
  });
  assert.equal(qwenSingle.sessionId, 'qw-single');
  assert.equal(qwenSingle.lastMessage, 'single done');
});

test('extractLiveEvents formats streaming events for copilot and qwen', () => {
  const cpStart = extractLiveEvents('copilot', JSON.stringify({ type: 'session.start', sessionId: 'cp-live-1' }));
  assert.equal(cpStart[0].kind, 'start');
  assert.match(cpStart[0].text, /cp-live-1/);

  const cpReason = extractLiveEvents('copilot', JSON.stringify({
    type: 'assistant.reasoning',
    data: { content: 'Planning edits' }
  }));
  assert.equal(cpReason[0].kind, 'thinking');
  assert.match(cpReason[0].text, /Planning edits/);

  const cpTool = extractLiveEvents('copilot', JSON.stringify({
    type: 'tool.execution_start',
    data: { toolName: 'edit', arguments: { path: 'src/app.js' } }
  }));
  assert.equal(cpTool[0].kind, 'tool');
  assert.match(cpTool[0].text, /edit.*src\/app\.js/);

  const cpToolFail = extractLiveEvents('copilot', JSON.stringify({
    type: 'tool.execution_complete',
    data: { toolName: 'bash', success: false, error: 'command failed' }
  }));
  assert.equal(cpToolFail[0].kind, 'error');
  assert.match(cpToolFail[0].text, /bash.*command failed/);

  const cpMsg = extractLiveEvents('copilot', JSON.stringify({
    type: 'assistant.message',
    data: { content: 'All done' }
  }));
  assert.equal(cpMsg[0].kind, 'message');
  assert.match(cpMsg[0].text, /All done/);

  const cpErr = extractLiveEvents('copilot', JSON.stringify({
    type: 'session.error',
    data: { message: 'auth failed' }
  }));
  assert.equal(cpErr[0].kind, 'error');
  assert.match(cpErr[0].text, /auth failed/);

  const cpRes = extractLiveEvents('copilot', JSON.stringify({
    type: 'result',
    result: 'Copilot finished'
  }));
  assert.equal(cpRes[0].kind, 'message');
  assert.match(cpRes[0].text, /Copilot finished/);

  const qwInit = extractLiveEvents('qwen', JSON.stringify({ type: 'init', session_id: 'qw-live-1' }));
  assert.equal(qwInit[0].kind, 'start');
  assert.match(qwInit[0].text, /qw-live-1/);

  const qwSysInit = extractLiveEvents('qwen', JSON.stringify({
    type: 'system',
    subtype: 'init',
    session_id: 'qw-live-2'
  }));
  assert.equal(qwSysInit[0].kind, 'start');
  assert.match(qwSysInit[0].text, /qw-live-2/);

  const qwBlocks = extractLiveEvents('qwen', JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'Checking edge cases' },
        { type: 'tool_use', name: 'Bash', input: { command: 'npm test' } },
        { type: 'text', text: 'Updated parser' }
      ]
    }
  }));
  assert.deepEqual(qwBlocks.map((e) => e.kind), ['thinking', 'tool', 'message']);
  assert.match(qwBlocks[1].text, /Bash.*npm test/);

  const qwTool = extractLiveEvents('qwen', JSON.stringify({
    type: 'tool_use',
    tool_name: 'read_file',
    parameters: { path: 'src/index.ts' }
  }));
  assert.equal(qwTool[0].kind, 'tool');
  assert.match(qwTool[0].text, /read_file.*src\/index\.ts/);

  const qwToolErr = extractLiveEvents('qwen', JSON.stringify({
    type: 'tool_result',
    status: 'error',
    content: 'permission denied'
  }));
  assert.equal(qwToolErr[0].kind, 'error');
  assert.match(qwToolErr[0].text, /permission denied/);

  const qwRes = extractLiveEvents('qwen', JSON.stringify({
    type: 'result',
    result: 'Qwen finished'
  }));
  assert.equal(qwRes[0].kind, 'message');
  assert.match(qwRes[0].text, /Qwen finished/);

  const qwResErr = extractLiveEvents('qwen', JSON.stringify({
    type: 'result',
    is_error: true,
    error: 'qwen failed'
  }));
  assert.equal(qwResErr[0].kind, 'error');
  assert.match(qwResErr[0].text, /qwen failed/);
});

test('mock copilot CLI end-to-end supports runWorker, live progress, and --resume-run', async () => {
  const tmp = makeTempDir('aw-copilot-e2e-');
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
    'copilot',
    `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const resumeIdx = args.indexOf('--resume');
const resumeId = resumeIdx !== -1 ? args[resumeIdx + 1] : null;
const pIdx = args.indexOf('-p');
const prompt = pIdx !== -1 ? args[pIdx + 1] : '';
const sessionId = resumeId || 'mock-copilot-sess-1';

console.log(JSON.stringify({ type: 'session.start', sessionId }));
console.log(JSON.stringify({ type: 'assistant.reasoning', data: { content: 'Planning copilot edit' } }));
console.log(JSON.stringify({ type: 'tool.execution_start', data: { toolName: 'edit', arguments: { path: 'tracked.txt' } } }));

if (!resumeId) {
  fs.writeFileSync(path.join(process.cwd(), 'tracked.txt'), 'copilot-round1:' + prompt.trim() + '\\n', 'utf8');
  fs.writeFileSync(path.join(process.cwd(), 'copilot-new.txt'), 'new\\n', 'utf8');
  console.log(JSON.stringify({ type: 'tool.execution_complete', data: { toolName: 'edit', success: true } }));
  console.log(JSON.stringify({ type: 'assistant.message', data: { content: 'copilot round1' } }));
  console.log(JSON.stringify({ type: 'result', sessionId, result: 'copilot round 1 complete' }));
} else {
  fs.appendFileSync(path.join(process.cwd(), 'tracked.txt'), 'copilot-round2:' + resumeId + ':' + prompt.trim() + '\\n', 'utf8');
  console.log(JSON.stringify({ type: 'tool.execution_complete', data: { toolName: 'edit', success: true } }));
  console.log(JSON.stringify({ type: 'assistant.message', data: { content: 'copilot round2' } }));
  console.log(JSON.stringify({ type: 'result', sessionId, result: 'copilot round 2 complete' }));
}
`
  );

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const liveEvents = [];
    const r1 = await runWorker({
      agentId: 'copilot',
      cwd: repoDir,
      promptText: 'copilot round1 prompt',
      homeDir,
      envPath: binDir,
      onProgress: (entry) => liveEvents.push(entry)
    });

    assert.equal(r1.ok, true);
    assert.equal(r1.round, 1);
    assert.equal(r1.sessionId, 'mock-copilot-sess-1');
    assert.equal(r1.lastMessage, 'copilot round 1 complete');
    assert.deepEqual(r1.changedFiles, ['tracked.txt']);
    assert.deepEqual(r1.newUntrackedFiles, ['copilot-new.txt']);
    assert.ok(liveEvents.some((e) => e.kind === 'start'));
    assert.ok(liveEvents.some((e) => e.kind === 'thinking'));
    assert.ok(liveEvents.some((e) => e.kind === 'tool' && e.text.includes('tracked.txt')));
    assert.ok(liveEvents.some((e) => e.kind === 'message' && e.text.includes('copilot round1')));
    assert.ok(r1.activityLog.some((e) => e.kind === 'tool'));
    const progressText = fs.readFileSync(r1.artifacts.progressLog, 'utf8');
    assert.match(progressText, /🚀 会话已启动 \(mock-copilot-sess-1\)/);
    assert.match(progressText, /🔧 工具 edit: tracked\.txt/);

    const liveEvents2 = [];
    const r2 = await runWorker({
      agentId: 'copilot',
      cwd: repoDir,
      promptText: 'copilot round2 prompt',
      resumeRunId: r1.runId,
      homeDir,
      envPath: binDir,
      onProgress: (entry) => liveEvents2.push(entry)
    });

    assert.equal(r2.ok, true);
    assert.equal(r2.round, 2);
    assert.equal(r2.sessionId, 'mock-copilot-sess-1');
    assert.equal(r2.lastMessage, 'copilot round 2 complete');
    assert.ok(liveEvents2.some((e) => e.kind === 'tool'));
    assert.match(
      fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'),
      /copilot-round2:mock-copilot-sess-1:copilot round2 prompt/
    );
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mock qwen CLI end-to-end supports runWorker, live progress, and --resume-run', async () => {
  const tmp = makeTempDir('aw-qwen-e2e-');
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
    'qwen',
    `
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const resumeIdx = args.indexOf('--resume');
const resumeId = resumeIdx !== -1 ? args[resumeIdx + 1] : null;
const pIdx = args.indexOf('-p');
const prompt = pIdx !== -1 ? args[pIdx + 1] : '';
const sessionId = resumeId || 'mock-qwen-sess-1';

if (!resumeId) {
  console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId }));
  console.log(JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: 'Planning qwen edit' },
        { type: 'tool_use', name: 'edit', input: { path: 'tracked.txt' } },
        { type: 'text', text: 'Applying qwen edit' }
      ]
    }
  }));
  fs.writeFileSync(path.join(process.cwd(), 'tracked.txt'), 'qwen-round1:' + prompt.trim() + '\\n', 'utf8');
  fs.writeFileSync(path.join(process.cwd(), 'qwen-new.txt'), 'new\\n', 'utf8');
  console.log(JSON.stringify({ type: 'result', session_id: sessionId, result: 'qwen round 1 complete' }));
} else {
  console.log(JSON.stringify({ type: 'init', session_id: sessionId }));
  console.log(JSON.stringify({ type: 'message', role: 'assistant', delta: true, content: 'qwen ' }));
  console.log(JSON.stringify({ type: 'message', role: 'assistant', delta: true, content: 'round2' }));
  fs.appendFileSync(path.join(process.cwd(), 'tracked.txt'), 'qwen-round2:' + resumeId + ':' + prompt.trim() + '\\n', 'utf8');
  console.log(JSON.stringify({ type: 'result', payload: { response: 'qwen round 2 complete' } }));
}
`
  );

  const prevRunDirEnv = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const liveEvents = [];
    const r1 = await runWorker({
      agentId: 'qwen',
      cwd: repoDir,
      promptText: 'qwen round1 prompt',
      homeDir,
      envPath: binDir,
      onProgress: (entry) => liveEvents.push(entry)
    });

    assert.equal(r1.ok, true);
    assert.equal(r1.round, 1);
    assert.equal(r1.sessionId, 'mock-qwen-sess-1');
    assert.equal(r1.lastMessage, 'qwen round 1 complete');
    assert.deepEqual(r1.changedFiles, ['tracked.txt']);
    assert.deepEqual(r1.newUntrackedFiles, ['qwen-new.txt']);
    assert.ok(liveEvents.some((e) => e.kind === 'start'));
    assert.ok(liveEvents.some((e) => e.kind === 'thinking'));
    assert.ok(liveEvents.some((e) => e.kind === 'tool' && e.text.includes('edit')));
    assert.ok(liveEvents.some((e) => e.kind === 'message' && e.text.includes('Applying qwen edit')));
    assert.ok(r1.activityLog.some((e) => e.kind === 'tool'));
    const progressText = fs.readFileSync(r1.artifacts.progressLog, 'utf8');
    assert.match(progressText, /🚀 会话已启动 \(mock-qwen-sess-1\)/);
    assert.match(progressText, /🔧 工具 edit: tracked\.txt/);

    const liveEvents2 = [];
    const r2 = await runWorker({
      agentId: 'qwen',
      cwd: repoDir,
      promptText: 'qwen round2 prompt',
      resumeRunId: r1.runId,
      homeDir,
      envPath: binDir,
      onProgress: (entry) => liveEvents2.push(entry)
    });

    assert.equal(r2.ok, true);
    assert.equal(r2.round, 2);
    assert.equal(r2.sessionId, 'mock-qwen-sess-1');
    assert.equal(r2.lastMessage, 'qwen round 2 complete');
    assert.ok(liveEvents2.some((e) => e.kind === 'message' && e.text.includes('round2')));
    assert.match(
      fs.readFileSync(path.join(repoDir, 'tracked.txt'), 'utf8'),
      /qwen-round2:mock-qwen-sess-1:qwen round2 prompt/
    );
  } finally {
    if (prevRunDirEnv === undefined) {
      delete process.env.AGENT_DISPATCH_RUN_DIR;
    } else {
      process.env.AGENT_DISPATCH_RUN_DIR = prevRunDirEnv;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installer supports copilot and qwen host targets, rules, and standalone adapter copies', () => {
  const tmp = makeTempDir('aw-copilot-qwen-install-');
  const homeDir = path.join(tmp, 'home');
  const wsDir = path.join(tmp, 'project');
  fs.mkdirSync(path.join(homeDir, '.copilot'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.qwen'), { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });

  const detected = detectHostAgents(homeDir);
  assert.ok(detected.includes('agents'));
  assert.ok(detected.includes('copilot'));
  assert.ok(detected.includes('qwen'));

  const globalPlan = parseArgs(['--agent', 'copilot,qwen', '--with-rule'], { homeDir, cwd: wsDir });
  assert.equal(globalPlan.scope, 'global');
  assert.deepEqual(globalPlan.selectedAgents, ['copilot', 'qwen']);
  assert.deepEqual(
    globalPlan.skillTargets.map((t) => t.targetDir),
    [
      path.join(homeDir, '.copilot', 'skills', 'agent-dispatch'),
      path.join(homeDir, '.qwen', 'skills', 'agent-dispatch')
    ]
  );
  assert.deepEqual(
    globalPlan.ruleTargets.map((r) => r.rulePath),
    [
      path.join(homeDir, '.copilot', 'copilot-instructions.md'),
      path.join(homeDir, '.qwen', 'QWEN.md')
    ]
  );

  const projectPlan = parseArgs(['--workspace', wsDir, '--agent', 'copilot,qwen', '--with-rule'], {
    homeDir,
    cwd: wsDir
  });
  assert.equal(projectPlan.scope, 'workspace');
  assert.deepEqual(
    projectPlan.skillTargets.map((t) => t.targetDir),
    [
      path.join(wsDir, '.github', 'skills', 'agent-dispatch'),
      path.join(wsDir, '.qwen', 'skills', 'agent-dispatch')
    ]
  );
  assert.deepEqual(
    projectPlan.ruleTargets.map((r) => r.rulePath),
    [
      path.join(wsDir, '.github', 'copilot-instructions.md'),
      path.join(wsDir, 'QWEN.md')
    ]
  );

  const skillDir = path.join(wsDir, '.qwen', 'skills', 'agent-dispatch');
  const installed = installSkill({ targetDir: skillDir });
  assert.equal(installed.action, 'installed');
  for (const rel of [
    'scripts/dispatch.mjs',
    'scripts/adapters/index.mjs',
    'scripts/adapters/shared.mjs',
    'scripts/adapters/copilot.mjs',
    'scripts/adapters/qwen.mjs'
  ]) {
    assert.ok(fs.existsSync(path.join(skillDir, rel)), `installed skill should include ${rel}`);
  }

  const detectRes = spawnSync(
    process.execPath,
    [path.join(skillDir, 'scripts', 'dispatch.mjs'), 'detect', '--cwd', wsDir],
    { encoding: 'utf8', windowsHide: true }
  );
  assert.equal(detectRes.status, 0, `installed dispatch.mjs failed: ${detectRes.stderr}`);
  const detectPayload = JSON.parse(detectRes.stdout);
  assert.ok(Array.isArray(detectPayload.agents));
  assert.ok(detectPayload.unavailable.some((u) => u.id === 'copilot'));
  assert.ok(detectPayload.unavailable.some((u) => u.id === 'qwen'));

  const copilotRule = path.join(homeDir, '.copilot', 'copilot-instructions.md');
  fs.writeFileSync(copilotRule, '# Team Copilot Rules\nKeep PRs small.\n', 'utf8');
  assert.equal(
    installRule({ rulePath: copilotRule, kind: 'block', content: MANAGED_RULE_BLOCK }).action,
    'installed'
  );
  assert.match(
    fs.readFileSync(copilotRule, 'utf8'),
    /^# Team Copilot Rules\nKeep PRs small\.\n\n<!-- agent-dispatch:start -->/
  );
  assert.equal(
    installRule({ rulePath: copilotRule, kind: 'block', content: MANAGED_RULE_BLOCK }).action,
    'already-configured'
  );
  const removedCopilot = uninstallRule({ rulePath: copilotRule, kind: 'block' });
  assert.equal(removedCopilot.action, 'uninstalled');
  assert.equal(removedCopilot.fileRemoved, false);
  assert.equal(fs.readFileSync(copilotRule, 'utf8'), '# Team Copilot Rules\nKeep PRs small.\n');

  const qwenRule = path.join(wsDir, 'QWEN.md');
  assert.equal(
    installRule({ rulePath: qwenRule, kind: 'block', content: MANAGED_RULE_BLOCK }).action,
    'installed'
  );
  assert.equal(
    installRule({ rulePath: qwenRule, kind: 'block', content: MANAGED_RULE_BLOCK }).action,
    'already-configured'
  );
  const removedQwen = uninstallRule({ rulePath: qwenRule, kind: 'block' });
  assert.equal(removedQwen.action, 'uninstalled');
  assert.equal(removedQwen.fileRemoved, true);
  assert.equal(fs.existsSync(qwenRule), false);

  fs.rmSync(tmp, { recursive: true, force: true });
});
