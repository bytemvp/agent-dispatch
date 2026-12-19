import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  extractLiveEvents,
  readStructuredEvents,
  requestAbortRun,
  runBatch,
  runWorker
} from '../skills/agent-dispatch/scripts/dispatch.mjs';
import {
  getRunDetail,
  getRunDiff,
  getRunDir,
  listRunsAndBatches
} from '../skills/agent-dispatch/scripts/event-store.mjs';
import {
  isAntigravityEnv,
  isHerdrEnv,
  startMonitorServer
} from '../skills/agent-dispatch/scripts/monitor.mjs';
import {
  INLINE_UI_URI,
  MCP_APP_MIME,
  MONITOR_UI_URI,
  handleJsonRpcMessage
} from '../skills/agent-dispatch/scripts/mcp-server.mjs';
import { renderMonitorHtml } from '../skills/agent-dispatch/scripts/ui/render.mjs';
import {
  detectHostAgents,
  detectMcpClients,
  installAntigravityPlugin,
  installEcosystemPlugin,
  installHerdrMod,
  installMcpClientConfig,
  parseArgs,
  uninstallAntigravityPlugin,
  uninstallHerdrMod,
  uninstallMcpClientConfig
} from '../scripts/install.mjs';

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
  fs.writeFileSync(path.join(dir, 'app.txt'), 'hello\n', 'utf8');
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

async function fetchJson(url, opts = {}) {
  const res = await fetch(url, opts);
  return { status: res.status, data: await res.json() };
}

test('adapters preserve full untruncated thinking text and start/end tool metadata', () => {
  const longThinking = `Step 1: Analyze architecture\n${'A'.repeat(260)}\nStep 2: Apply fix`;

  const codexReason = extractLiveEvents('codex', JSON.stringify({
    type: 'item.completed',
    item: { id: 'rs-1', type: 'reasoning', text: longThinking }
  }));
  assert.equal(codexReason.length, 1);
  assert.equal(codexReason[0].kind, 'thinking');
  assert.equal(codexReason[0].callId, 'rs-1');
  assert.ok(codexReason[0].text.length <= 140);
  assert.equal(codexReason[0].fullText, longThinking);

  const codexCmdStart = extractLiveEvents('codex', JSON.stringify({
    type: 'item.started',
    item: { id: 'cmd-1', type: 'command_execution', command: 'npm test' }
  }));
  assert.equal(codexCmdStart[0].phase, 'start');
  assert.equal(codexCmdStart[0].callId, 'cmd-1');
  assert.equal(codexCmdStart[0].toolName, 'shell');

  const codexCmdEnd = extractLiveEvents('codex', JSON.stringify({
    type: 'item.completed',
    item: { id: 'cmd-1', type: 'command_execution', command: 'npm test', exit_code: 0, aggregated_output: 'ok 10/10' }
  }));
  assert.equal(codexCmdEnd[0].phase, 'end');
  assert.equal(codexCmdEnd[0].callId, 'cmd-1');
  assert.equal(codexCmdEnd[0].toolOutput, 'ok 10/10');

  const claudeUse = extractLiveEvents('claude', JSON.stringify({
    type: 'assistant',
    message: {
      content: [
        { type: 'thinking', thinking: longThinking },
        { type: 'tool_use', id: 'tu-1', name: 'Read', input: { file_path: 'src/a.js' } }
      ]
    }
  }));
  assert.equal(claudeUse[0].fullText, longThinking);
  assert.equal(claudeUse[1].callId, 'tu-1');
  assert.equal(claudeUse[1].phase, 'start');
  assert.equal(claudeUse[1].toolName, 'Read');

  const claudeRes = extractLiveEvents('claude', JSON.stringify({
    type: 'user',
    message: {
      content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'file body', is_error: false }]
    }
  }));
  assert.equal(claudeRes.length, 1);
  assert.equal(claudeRes[0].phase, 'end');
  assert.equal(claudeRes[0].callId, 'tu-1');
  assert.equal(claudeRes[0].toolOutput, 'file body');
  assert.equal(claudeRes[0].quietStderr, true);

  const piDelta = extractLiveEvents('pi', JSON.stringify({
    type: 'message_update',
    assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'Thinking part 1 ' }
  }));
  assert.equal(piDelta.length, 1);
  assert.equal(piDelta[0].kind, 'thinking');
  assert.equal(piDelta[0].phase, 'delta');
  assert.equal(piDelta[0].quietStderr, true);
});

test('runWorker writes structured events.jsonl with pre-assigned runId and serves them via monitor HTTP+SSE API', async () => {
  const tmp = makeTempDir('aw-mon-');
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

console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-mon-1' }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'r1', type: 'reasoning', text: 'Detailed reasoning:\\nLine 1\\nLine 2\\n' + 'X'.repeat(200) } }));
console.log(JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'echo hi' } }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'echo hi', exit_code: 0, aggregated_output: 'hi' } }));
fs.writeFileSync(path.join(process.cwd(), 'app.txt'), 'hello monitor\\n', 'utf8');
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ kind: 'update', path: 'app.txt' }] } }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'Updated app.txt cleanly.' } }));
if (outFile) fs.writeFileSync(outFile, 'Updated app.txt cleanly.', 'utf8');
`
  );

  const prevRunDir = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  const server = await startMonitorServer({ baseDir: runBaseDir, port: 0, writeMonitorFile: false, pollIntervalMs: 100 });
  try {
    const res = await runWorker({
      runId: 'preassigned-run-001',
      agentId: 'codex',
      cwd: repoDir,
      promptText: 'Update app.txt',
      homeDir,
      envPath: binDir
    });

    assert.equal(res.ok, true);
    assert.equal(res.runId, 'preassigned-run-001');
    assert.ok(fs.existsSync(res.artifacts.eventsLog));

    const evs = readStructuredEvents(getRunDir('preassigned-run-001', runBaseDir));
    assert.ok(evs.events.length >= 6);
    const thinkEv = evs.events.find((e) => e.kind === 'thinking');
    assert.ok(thinkEv);
    assert.ok(thinkEv.fullText.includes('X'.repeat(200)));

    // Incremental read with afterSeq
    const inc = readStructuredEvents(getRunDir('preassigned-run-001', runBaseDir), { afterSeq: thinkEv.seq });
    assert.ok(inc.events.every((e) => e.seq > thinkEv.seq));

    // HTTP endpoints
    const htmlRes = await fetch(`${server.url}/`);
    assert.equal(htmlRes.status, 200);
    const htmlText = await htmlRes.text();
    assert.match(htmlText, /agent-dispatch Monitor/);

    const ov = await fetchJson(`${server.url}/api/overview`);
    assert.equal(ov.status, 200);
    assert.equal(ov.data.runs.length, 1);
    assert.equal(ov.data.runs[0].runId, 'preassigned-run-001');
    assert.equal(ov.data.runs[0].status, 'completed');

    const apiEvs = await fetchJson(`${server.url}/api/runs/preassigned-run-001/events?afterSeq=0`);
    assert.equal(apiEvs.status, 200);
    assert.equal(apiEvs.data.events.length, evs.events.length);

    const apiDiff = await fetchJson(`${server.url}/api/runs/preassigned-run-001/diff`);
    assert.equal(apiDiff.status, 200);
    assert.match(apiDiff.data.diff, /\+hello monitor/);

    // Verify SSE stream delivers initial overview event
    const sseChunk = await new Promise((resolve, reject) => {
      const req = http.get(`${server.url}/api/stream`, (streamRes) => {
        let buf = '';
        streamRes.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('event: overview')) {
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', (err) => {
        if (err.code !== 'ECONNRESET') reject(err);
      });
      setTimeout(() => {
        req.destroy();
        reject(new Error('SSE timeout'));
      }, 3000);
    });
    assert.match(sseChunk, /event: overview/);
    assert.match(sseChunk, /preassigned-run-001/);

    // Direct store helpers
    assert.equal(getRunDetail('preassigned-run-001', { baseDir: runBaseDir }).status, 'completed');
    assert.match(getRunDiff('preassigned-run-001', { baseDir: runBaseDir }).diff, /hello monitor/);
    assert.equal(listRunsAndBatches({ baseDir: runBaseDir }).runs.length, 1);
  } finally {
    await server.close();
    if (prevRunDir === undefined) delete process.env.AGENT_DISPATCH_RUN_DIR;
    else process.env.AGENT_DISPATCH_RUN_DIR = prevRunDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('requestAbortRun terminates an active worker cleanly and records aborted status', async () => {
  const tmp = makeTempDir('aw-abort-');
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
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-slow' }));
setTimeout(() => {
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'finished late' } }));
}, 15000);
`
  );

  const prevRunDir = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const runPromise = runWorker({
      runId: 'abort-target-1',
      agentId: 'codex',
      cwd: repoDir,
      promptText: 'Run slowly',
      homeDir,
      envPath: binDir
    });

    // Wait briefly until state.json shows running + workerPid
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const detail = getRunDetail('abort-target-1', { baseDir: runBaseDir });
      if (detail && detail.status === 'running') break;
      await new Promise((r) => setTimeout(r, 80));
    }

    const abortRes = requestAbortRun({ runId: 'abort-target-1', reason: 'Stop test', baseDir: runBaseDir });
    assert.equal(abortRes.ok, true);

    const workerRes = await runPromise;
    assert.equal(workerRes.ok, false);
    assert.equal(workerRes.aborted, true);

    const detail = getRunDetail('abort-target-1', { baseDir: runBaseDir });
    assert.equal(detail.status, 'aborted');
    assert.equal(detail.aborted, true);
  } finally {
    if (prevRunDir === undefined) delete process.env.AGENT_DISPATCH_RUN_DIR;
    else process.env.AGENT_DISPATCH_RUN_DIR = prevRunDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('runBatch with pre-assigned batchId populates live batch state and tasks in event store', async () => {
  const tmp = makeTempDir('aw-batch-mon-');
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
console.log(JSON.stringify({ type: 'agent_start' }));
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Planning batch task' }, { type: 'text', text: 'Batch subtask done' }] } }));
`
  );

  const prevRunDir = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const res = await runBatch({
      batchId: 'batch-custom-99',
      cwd: repoDir,
      isolation: 'workspace',
      homeDir,
      envPath: binDir,
      tasks: [
        { id: 't1', agent: 'pi', prompt: 'Task 1' },
        { id: 't2', agent: 'pi', prompt: 'Task 2' }
      ]
    });
    assert.equal(res.ok, true);
    assert.equal(res.batchId, 'batch-custom-99');

    const { batches } = listRunsAndBatches({ baseDir: runBaseDir });
    assert.equal(batches.length, 1);
    assert.equal(batches[0].batchId, 'batch-custom-99');
    assert.equal(batches[0].status, 'completed');
    assert.equal(batches[0].tasks.length, 2);
    assert.ok(batches[0].tasks.every((t) => t.status === 'completed' && t.runId));
  } finally {
    if (prevRunDir === undefined) delete process.env.AGENT_DISPATCH_RUN_DIR;
    else process.env.AGENT_DISPATCH_RUN_DIR = prevRunDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('environment detectors recognize Herdr and Antigravity env vars', () => {
  assert.equal(isHerdrEnv({ HERDR_ENV: '1' }), true);
  assert.equal(isHerdrEnv({ HC_TERMINAL_ID: 'term-1' }), true);
  assert.equal(isHerdrEnv({}), false);

  assert.equal(isAntigravityEnv({ AGENT_DISPATCH_HOST: 'antigravity' }), true);
  assert.equal(isAntigravityEnv({ ANTIGRAVITY_LS_ADDRESS: 'localhost:5387' }), true);
  assert.equal(isAntigravityEnv({}), false);
});

test('Antigravity MCP App server handles initialize, tools/list, resources/read, and live tool calls', async () => {
  const tmp = makeTempDir('aw-mcp-');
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
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'rs-mcp', type: 'reasoning', text: 'MCP thinking full trace' } }));
fs.writeFileSync(path.join(process.cwd(), 'app.txt'), 'mcp-updated\\n', 'utf8');
if (outFile) fs.writeFileSync(outFile, 'mcp ok', 'utf8');
`
  );

  const prevRunDir = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    // 1. Handshake & capabilities
    const initResp = handleJsonRpcMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, { baseDir: runBaseDir });
    assert.equal(initResp.result.capabilities.resources.subscribe, false);
    assert.equal(initResp.result.serverInfo.name, 'agent-dispatch-monitor');

    const pingResp = handleJsonRpcMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }, { baseDir: runBaseDir });
    assert.deepEqual(pingResp.result, {});

    // 2. Tools list & visibility metadata
    const toolsResp = handleJsonRpcMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, { baseDir: runBaseDir });
    const tools = toolsResp.result.tools;
    const watchTool = tools.find((t) => t.name === 'watch_dispatch');
    const openTool = tools.find((t) => t.name === 'open_dispatch_monitor');
    const eventsTool = tools.find((t) => t.name === 'dispatch_get_events');
    assert.equal(watchTool._meta.ui.resourceUri, INLINE_UI_URI);
    assert.equal(openTool._meta.ui.resourceUri, MONITOR_UI_URI);
    assert.equal(openTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    assert.deepEqual(eventsTool._meta.ui.visibility, ['app']);

    // 3. Resources list & read (inline vs full HTML)
    const resList = handleJsonRpcMessage({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, { baseDir: runBaseDir });
    assert.equal(resList.result.resources.length, 2);
    const inlineRead = handleJsonRpcMessage({ jsonrpc: '2.0', id: 5, method: 'resources/read', params: { uri: INLINE_UI_URI } }, { baseDir: runBaseDir });
    assert.equal(inlineRead.result.contents[0].mimeType, MCP_APP_MIME);
    assert.match(inlineRead.result.contents[0].text, /__AGENT_DISPATCH_SURFACE__="inline"/);
    const fullRead = handleJsonRpcMessage({ jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: MONITOR_UI_URI } }, { baseDir: runBaseDir });
    assert.match(fullRead.result.contents[0].text, /__AGENT_DISPATCH_SURFACE__="full"/);

    // 4. Run a worker and verify MCP tool queries return structured data
    await runWorker({
      runId: 'mcp-run-1',
      agentId: 'codex',
      cwd: repoDir,
      promptText: 'Update for MCP',
      homeDir,
      envPath: binDir
    });

    const watchCall = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'watch_dispatch', arguments: { runId: 'mcp-run-1' } }
    }, { baseDir: runBaseDir });
    assert.equal(watchCall.result.structuredContent.surface, 'inline');
    assert.equal(watchCall.result.structuredContent.focus.runId, 'mcp-run-1');
    assert.equal(watchCall.result.structuredContent.runs.length, 1);
    assert.ok(watchCall.result.structuredContent.initialEvents['mcp-run-1']);
    assert.ok(watchCall.result.structuredContent.initialEvents['mcp-run-1'].events.some((e) => e.fullText === 'MCP thinking full trace'));
    assert.equal(resList.result.resources.find((r) => r.uri === INLINE_UI_URI)._meta['com.google.antigravity/ui'].scrollable, false);

    const evCall = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'dispatch_get_events', arguments: { runId: 'mcp-run-1', afterSeq: 0 } }
    }, { baseDir: runBaseDir });
    assert.ok(evCall.result.structuredContent.events.some((e) => e.fullText === 'MCP thinking full trace'));

    const diffCall = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'dispatch_get_diff', arguments: { runId: 'mcp-run-1' } }
    }, { baseDir: runBaseDir });
    assert.match(diffCall.result.structuredContent.diff, /\+mcp-updated/);
  } finally {
    if (prevRunDir === undefined) delete process.env.AGENT_DISPATCH_RUN_DIR;
    else process.env.AGENT_DISPATCH_RUN_DIR = prevRunDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installAntigravityPlugin installs standalone MCP App bundle and respects --no-plugin', () => {
  const tmp = makeTempDir('aw-plugin-');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(path.join(homeDir, '.gemini', 'config'), { recursive: true });

  // parseArgs includes antigravity plugin target in global mode when antigravity is detected
  const withPlugin = parseArgs([], { homeDir, cwd: tmp });
  assert.equal(withPlugin.pluginTargets.length, 1);
  assert.equal(
    withPlugin.pluginTargets[0].targetDir,
    path.join(homeDir, '.gemini', 'config', 'plugins', 'agent-dispatch')
  );

  // --no-plugin skips it
  const withoutPlugin = parseArgs(['--no-plugin'], { homeDir, cwd: tmp });
  assert.equal(withoutPlugin.pluginTargets.length, 0);

  // Workspace mode skips global plugin
  const wsMode = parseArgs(['--workspace', tmp, '--agent', 'antigravity'], { homeDir, cwd: tmp });
  assert.equal(wsMode.pluginTargets.length, 0);

  // Standalone plugin installation materializes mcp-server, event-store, and modular UI directly into server/
  const pluginDir = withPlugin.pluginTargets[0].targetDir;
  const first = installAntigravityPlugin({ targetDir: pluginDir });
  assert.equal(first.action, 'installed');
  assert.ok(fs.existsSync(path.join(pluginDir, 'plugin.json')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'mcp_config.json')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'server', 'mcp-server.mjs')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'server', 'event-store.mjs')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'server', 'ui', 'render.mjs')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'server', 'ui', 'shell.html')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'server', 'ui', 'styles.css')));
  assert.ok(fs.existsSync(path.join(pluginDir, 'server', 'ui', 'app.js')));
  assert.equal(fs.existsSync(path.join(pluginDir, 'server', 'shared')), false);

  // Verify standalone installed mcp-server.mjs boots & responds to initialize over stdio
  const installedServer = path.join(pluginDir, 'server', 'mcp-server.mjs');
  const probe = spawnSync(
    process.execPath,
    [installedServer],
    {
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: INLINE_UI_URI } })}\n`,
      encoding: 'utf8',
      windowsHide: true
    }
  );
  assert.equal(probe.status, 0, `standalone mcp-server failed: ${probe.stderr}`);
  const lines = probe.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].result.serverInfo.name, 'agent-dispatch-monitor');
  assert.match(lines[1].result.contents[0].text, /agent-dispatch Monitor/);

  // Idempotent update & clean uninstall
  const second = installAntigravityPlugin({ targetDir: pluginDir });
  assert.equal(second.action, 'updated');
  const removed = uninstallAntigravityPlugin({ targetDir: pluginDir });
  assert.equal(removed.action, 'uninstalled');
  assert.equal(fs.existsSync(pluginDir), false);

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('runWorker coalesces high-frequency thinking deltas, suppresses benign pi session warning, and UI uses clean block flow without emojis or theme toggle', async () => {
  const uiHtml = renderMonitorHtml();
  assert.match(uiHtml, /\.timeline-scroll\s*\{[\s\S]*?display:\s*block;/);
  assert.doesNotMatch(uiHtml, /btnTheme/);
  assert.doesNotMatch(uiHtml, /[💭🔧✏️💬🚀🏁✅❌⚠️🛑▶️]/u);

  const tmp = makeTempDir('aw-coalesce-');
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
console.error("Warning: No project session found with id '11111111-2222-3333-4444-555555555555'; creating a new session with that id.");
console.log(JSON.stringify({ type: 'agent_start' }));
for (const word of ['Let', ' me', ' inspect', ' twenty', ' tokens', ' quickly', ' without', ' flooding', ' disk', '.']) {
  console.log(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: word } }));
}
console.log(JSON.stringify({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'Let me inspect twenty tokens quickly without flooding disk.' }, { type: 'text', text: 'Done!' }] } }));
`
  );

  const prevRunDir = process.env.AGENT_DISPATCH_RUN_DIR;
  process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
  try {
    const res = await runWorker({
      runId: 'coalesce-run-1',
      agentId: 'pi',
      cwd: repoDir,
      promptText: 'Test delta coalescing',
      homeDir,
      envPath: binDir
    });
    assert.equal(res.ok, true);

    const { events } = readStructuredEvents(getRunDir('coalesce-run-1', runBaseDir));
    const deltaEvents = events.filter((e) => e.kind === 'thinking' && e.phase === 'delta');
    assert.equal(deltaEvents.length, 1, 'rapid token-by-token deltas should coalesce into 1 chunk');
    assert.equal(deltaEvents[0].fullText, 'Let me inspect twenty tokens quickly without flooding disk.');

    const stderrWarnings = events.filter((e) => e.kind === 'stderr');
    assert.equal(stderrWarnings.length, 0, 'benign pi fresh-session warning should be suppressed');
  } finally {
    if (prevRunDir === undefined) delete process.env.AGENT_DISPATCH_RUN_DIR;
    else process.env.AGENT_DISPATCH_RUN_DIR = prevRunDir;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('monitor server exposes Streamable HTTP /mcp endpoint for ChatGPT and HTTP MCP clients', async () => {
  const tmp = makeTempDir('aw-http-mcp-');
  const runBaseDir = path.join(tmp, 'runs');
  fs.mkdirSync(runBaseDir, { recursive: true });
  const server = await startMonitorServer({ baseDir: runBaseDir, port: 0, writeMonitorFile: false });
  try {
    const optRes = await fetch(`${server.url}/mcp`, { method: 'OPTIONS' });
    assert.equal(optRes.status, 204);
    assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

    const getRes = await fetchJson(`${server.url}/mcp`);
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.protocol, 'mcp-streamable-http');

    const initRes = await fetchJson(`${server.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.data.result.serverInfo.name, 'agent-dispatch-monitor');

    const batchRes = await fetchJson(`${server.url}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: INLINE_UI_URI } }
      ])
    });
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.data.length, 2);
    assert.ok(batchRes.data[0].result.tools.some((t) => t.name === 'watch_dispatch'));
    assert.match(batchRes.data[1].result.contents[0].text, /__AGENT_DISPATCH_MCP__=true/);
  } finally {
    await server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('multi-desktop MCP registration (--with-mcp / --remove-mcp) safely merges JSON & Codex TOML configs and detects WorkBuddy/CodeBuddy', () => {
  const tmp = makeTempDir('aw-multi-mcp-');
  const homeDir = path.join(tmp, 'home');
  const appData = path.join(tmp, 'appdata');
  const env = { APPDATA: appData };
  fs.mkdirSync(path.join(appData, 'Claude'), { recursive: true });
  fs.mkdirSync(path.join(appData, 'Code', 'User'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.cursor'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.workbuddy-ai'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.codebuddy'), { recursive: true });

  const hostIds = detectHostAgents(homeDir);
  assert.ok(hostIds.includes('workbuddy'));
  assert.ok(hostIds.includes('codebuddy'));

  const detectedClients = detectMcpClients({ homeDir, platform: 'win32', env });
  for (const id of ['claude-desktop', 'cursor', 'vscode', 'codex', 'workbuddy', 'codebuddy']) {
    assert.ok(detectedClients.includes(id), `expected ${id} to be detected`);
  }

  const parsed = parseArgs(['--with-mcp'], { homeDir, cwd: tmp, platform: 'win32', env });
  assert.equal(parsed.withMcp, true);
  assert.ok(parsed.mcpTargets.length >= 6);

  const serverPath = path.join(homeDir, '.agents', 'skills', 'agent-dispatch', 'scripts', 'mcp-server.mjs');

  const claudeCfg = path.join(appData, 'Claude', 'claude_desktop_config.json');
  fs.writeFileSync(claudeCfg, JSON.stringify({ mcpServers: { existing: { command: 'foo' } } }, null, 2), 'utf8');
  const c1 = installMcpClientConfig({ id: 'claude-desktop', configPath: claudeCfg, kind: 'json', containerKey: 'mcpServers', mcpServerPath: serverPath });
  assert.equal(c1.action, 'installed');
  const claudeJson = JSON.parse(fs.readFileSync(claudeCfg, 'utf8'));
  assert.deepEqual(claudeJson.mcpServers.existing, { command: 'foo' });
  assert.deepEqual(claudeJson.mcpServers['agent-dispatch'], { command: 'node', args: [serverPath] });
  assert.equal(installMcpClientConfig({ id: 'claude-desktop', configPath: claudeCfg, kind: 'json', containerKey: 'mcpServers', mcpServerPath: serverPath }).action, 'already-configured');
  assert.equal(uninstallMcpClientConfig({ id: 'claude-desktop', configPath: claudeCfg, kind: 'json', containerKey: 'mcpServers' }).action, 'uninstalled');
  const afterClaudeRemove = JSON.parse(fs.readFileSync(claudeCfg, 'utf8'));
  assert.deepEqual(afterClaudeRemove.mcpServers.existing, { command: 'foo' });
  assert.equal(afterClaudeRemove.mcpServers['agent-dispatch'], undefined);

  const vscodeCfg = path.join(appData, 'Code', 'User', 'mcp.json');
  const v1 = installMcpClientConfig({ id: 'vscode', configPath: vscodeCfg, kind: 'json', containerKey: 'servers', includeType: true, mcpServerPath: serverPath });
  assert.equal(v1.action, 'installed');
  const vscodeJson = JSON.parse(fs.readFileSync(vscodeCfg, 'utf8'));
  assert.equal(vscodeJson.servers['agent-dispatch'].type, 'stdio');

  const codexToml = path.join(homeDir, '.codex', 'config.toml');
  fs.writeFileSync(codexToml, 'model = "gpt-5.4"\n', 'utf8');
  const x1 = installMcpClientConfig({ id: 'codex', configPath: codexToml, kind: 'toml', mcpServerPath: serverPath });
  assert.equal(x1.action, 'installed');
  const tomlBody = fs.readFileSync(codexToml, 'utf8');
  assert.match(tomlBody, /^model = "gpt-5\.4"/);
  assert.match(tomlBody, /\[mcp_servers\.agent-dispatch\]/);
  assert.equal(installMcpClientConfig({ id: 'codex', configPath: codexToml, kind: 'toml', mcpServerPath: serverPath }).action, 'already-configured');
  assert.equal(uninstallMcpClientConfig({ id: 'codex', configPath: codexToml, kind: 'toml' }).action, 'uninstalled');
  assert.equal(fs.readFileSync(codexToml, 'utf8'), 'model = "gpt-5.4"\n');

  fs.rmSync(tmp, { recursive: true, force: true });
});

test('ecosystem plugins (claude-code, cursor, herdr) export standalone bundles and pass stdio MCP smoke check', () => {
  const tmp = makeTempDir('aw-eco-');
  try {
    // 1. Claude Code standalone bundle
    const claudeDir = path.join(tmp, 'claude-plugin');
    const cRes = installEcosystemPlugin({ ecosystem: 'claude-code', targetDir: claudeDir });
    assert.equal(cRes.action, 'installed');
    assert.ok(fs.existsSync(path.join(claudeDir, '.claude-plugin', 'plugin.json')));
    assert.ok(fs.existsSync(path.join(claudeDir, '.mcp.json')));
    assert.ok(fs.existsSync(path.join(claudeDir, 'skills', 'agent-dispatch', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(claudeDir, 'server', 'mcp-server.mjs')));
    assert.ok(fs.existsSync(path.join(claudeDir, 'server', 'event-store.mjs')));
    assert.ok(fs.existsSync(path.join(claudeDir, 'server', 'ui', 'render.mjs')));

    const claudeProbe = spawnSync(
      process.execPath,
      [path.join(claudeDir, 'server', 'mcp-server.mjs')],
      {
        input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })}\n`,
        encoding: 'utf8',
        windowsHide: true
      }
    );
    assert.equal(claudeProbe.status, 0, `claude-code plugin server failed: ${claudeProbe.stderr}`);
    assert.equal(JSON.parse(claudeProbe.stdout.trim()).result.serverInfo.name, 'agent-dispatch-monitor');

    // 2. Cursor standalone bundle
    const cursorDir = path.join(tmp, 'cursor-plugin');
    const curRes = installEcosystemPlugin({ ecosystem: 'cursor', targetDir: cursorDir });
    assert.equal(curRes.action, 'installed');
    assert.ok(fs.existsSync(path.join(cursorDir, '.cursor-plugin', 'plugin.json')));
    assert.ok(fs.existsSync(path.join(cursorDir, 'mcp.json')));
    assert.ok(fs.existsSync(path.join(cursorDir, 'skills', 'agent-dispatch', 'SKILL.md')));

    // 3. Herdr / Sheprd Luau mod install & uninstall
    const herdrDir = path.join(tmp, 'herdr-mod', 'agent-dispatch');
    const hRes = installHerdrMod({ targetDir: herdrDir });
    assert.equal(hRes.action, 'installed');
    assert.ok(fs.existsSync(path.join(herdrDir, 'mod.toml')));
    assert.ok(fs.existsSync(path.join(herdrDir, 'main.luau')));
    assert.ok(fs.existsSync(path.join(herdrDir, 'icon.svg')));
    const modToml = fs.readFileSync(path.join(herdrDir, 'mod.toml'), 'utf8');
    assert.ok(modToml.indexOf('commands =') < modToml.indexOf('[panel]'), 'top-level commands must precede [panel] table');
    assert.equal(uninstallHerdrMod({ targetDir: herdrDir }).action, 'uninstalled');
    assert.equal(fs.existsSync(herdrDir), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('global auto-detect deduplicates pi and omp onto ~/.agents/skills to avoid skill collision warnings', () => {
  const tmp = makeTempDir('aw-pi-dedupe-');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(path.join(homeDir, '.pi'), { recursive: true });
  fs.mkdirSync(path.join(homeDir, '.omp'), { recursive: true });
  try {
    const autoPlan = parseArgs([], { homeDir, cwd: tmp, env: {} });
    assert.equal(autoPlan.skillTargets.length, 1);
    assert.equal(autoPlan.skillTargets[0].targetDir, path.join(homeDir, '.agents', 'skills', 'agent-dispatch'));
    assert.deepEqual(autoPlan.skillTargets[0].agents, ['agents', 'pi', 'omp']);

    // Explicit --agent pi without agents still targets ~/.pi/agent/skills/agent-dispatch
    const piOnly = parseArgs(['--agent', 'pi'], { homeDir, cwd: tmp, env: {} });
    assert.equal(piOnly.skillTargets.length, 1);
    assert.equal(piOnly.skillTargets[0].targetDir, path.join(homeDir, '.pi', 'agent', 'skills', 'agent-dispatch'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('unified CLI supports install, uninstall, doctor, export, --mcp shorthand, and runtime pass-through commands', () => {
  const tmp = makeTempDir('aw-cli-unified-');
  const cliPath = path.resolve('scripts/cli.mjs');
  try {
    // 1. Subcommand parsing (--mcp shorthand + export + dispatch pass-through)
    const mcpParsed = parseArgs(['install', '--mcp', 'cursor,vscode'], { homeDir: tmp, cwd: tmp });
    assert.equal(mcpParsed.withMcp, true);
    assert.deepEqual(mcpParsed.selectedMcpClients, ['cursor', 'vscode']);

    const dispatchParsed = parseArgs(['ui', '--no-open'], { homeDir: tmp, cwd: tmp });
    assert.equal(dispatchParsed.command, 'dispatch');
    assert.deepEqual(dispatchParsed.dispatchArgs, ['ui', '--no-open']);

    // 2. Project install + uninstall via subcommands
    const projDir = path.join(tmp, 'proj');
    fs.mkdirSync(projDir, { recursive: true });
    const inst = spawnSync(process.execPath, [cliPath, 'install', '--project', projDir, '--rule', '--no-detect'], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(inst.status, 0, inst.stderr);
    const instJson = JSON.parse(inst.stdout);
    assert.equal(instJson.action, 'install');
    assert.ok(fs.existsSync(path.join(projDir, '.agents', 'skills', 'agent-dispatch', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(projDir, 'AGENTS.md')));

    const uninst = spawnSync(process.execPath, [cliPath, 'uninstall', '--project', projDir, '--rule'], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(uninst.status, 0, uninst.stderr);
    assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills', 'agent-dispatch')), false);

    // 3. Export subcommand
    const exportDir = path.join(tmp, 'exported-cursor');
    const exp = spawnSync(process.execPath, [cliPath, 'export', 'cursor', exportDir], {
      encoding: 'utf8',
      windowsHide: true
    });
    assert.equal(exp.status, 0, exp.stderr);
    assert.ok(fs.existsSync(path.join(exportDir, '.cursor-plugin', 'plugin.json')));
    assert.ok(fs.existsSync(path.join(exportDir, 'server', 'ui', 'render.mjs')));

    // 4. Doctor subcommand + detect pass-through
    const doc = spawnSync(process.execPath, [cliPath, 'doctor'], { encoding: 'utf8', windowsHide: true });
    assert.equal(doc.status, 0, doc.stderr);
    const docJson = JSON.parse(doc.stdout);
    assert.ok(Array.isArray(docJson.hosts));
    assert.ok(Array.isArray(docJson.plugins));
    assert.ok(Array.isArray(docJson.mcpClients));
    assert.ok(docJson.workers);

    const det = spawnSync(process.execPath, [cliPath, 'detect', '--cwd', projDir], { encoding: 'utf8', windowsHide: true });
    assert.equal(det.status, 0, det.stderr);
    const detJson = JSON.parse(det.stdout);
    assert.equal(detJson.cwd, projDir);
    assert.ok(Array.isArray(detJson.agents));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('getRunDiff supports live git diff while running, cumulative multi-round diff, and round fallback', async () => {
  const tmp = makeTempDir('aw-live-diff-');
  const binDir = path.join(tmp, 'bin');
  const repoDir = path.join(tmp, 'repo');
  const runBaseDir = path.join(tmp, 'runs');
  const homeDir = path.join(tmp, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  initGitRepo(repoDir);
  // Pre-existing dirty file must not pollute run diff
  fs.writeFileSync(path.join(repoDir, 'pre-dirty.txt'), 'before\n', 'utf8');

  // 1. Live diff while status === 'running' (before round-1-diff.patch exists)
  const liveRunId = 'live-running-diff-1';
  const liveRunDir = path.join(runBaseDir, liveRunId);
  fs.mkdirSync(liveRunDir, { recursive: true });
  fs.writeFileSync(path.join(liveRunDir, 'state.json'), JSON.stringify({
    runId: liveRunId,
    agentId: 'pi',
    adapter: 'pi',
    cwd: repoDir,
    execCwd: repoDir,
    isolation: 'workspace',
    round: 1,
    status: 'running',
    runnerPid: process.pid,
    startedAt: new Date().toISOString(),
    initialBaseline: {
      isGitRepo: true,
      entries: {
        'pre-dirty.txt': {
          status: '??',
          hash: spawnSync(process.execPath, ['-e', `
            const crypto = require('crypto'), fs = require('fs');
            process.stdout.write(crypto.createHash('sha256').update(fs.readFileSync(${JSON.stringify(path.join(repoDir, 'pre-dirty.txt'))})).digest('hex'));
          `], { encoding: 'utf8' }).stdout
        }
      }
    },
    history: []
  }, null, 2), 'utf8');

  fs.writeFileSync(path.join(repoDir, 'app.txt'), 'hello live edit\n', 'utf8');
  fs.writeFileSync(path.join(repoDir, 'added.txt'), 'brand new file\n', 'utf8');

  try {
    const liveDiff = getRunDiff(liveRunId, { baseDir: runBaseDir });
    assert.equal(liveDiff.live, true);
    assert.match(liveDiff.diff, /\+hello live edit/);
    assert.match(liveDiff.diff, /\+brand new file/);
    assert.ok(!liveDiff.diff.includes('pre-dirty.txt'), 'pre-existing dirty file should be excluded');
    assert.deepEqual(liveDiff.changedFiles, ['app.txt']);
    assert.deepEqual(liveDiff.newUntrackedFiles, ['added.txt']);

    // 2. Fallback to round-1-diff.patch when round=2 has no round-2-diff.patch / latest-diff.patch and repo is non-git/cleaned
    const fallbackRunId = 'fallback-round1-diff';
    const fallbackRunDir = path.join(runBaseDir, fallbackRunId);
    fs.mkdirSync(fallbackRunDir, { recursive: true });
    fs.writeFileSync(path.join(fallbackRunDir, 'round-1-diff.patch'), 'diff --git a/a.rs b/a.rs\n+round1 change\n', 'utf8');
    fs.writeFileSync(path.join(fallbackRunDir, 'state.json'), JSON.stringify({
      runId: fallbackRunId,
      agentId: 'pi',
      adapter: 'pi',
      cwd: path.join(tmp, 'missing-dir'),
      execCwd: path.join(tmp, 'missing-dir'),
      round: 2,
      status: 'completed',
      initialBaseline: { isGitRepo: true, entries: {} },
      history: [{ round: 1, exitCode: 0, changedFiles: ['a.rs'], newUntrackedFiles: [] }]
    }, null, 2), 'utf8');
    const fbDiff = getRunDiff(fallbackRunId, { baseDir: runBaseDir });
    assert.equal(fbDiff.live, false);
    assert.match(fbDiff.diff, /\+round1 change/);

    // 3. Multi-round runWorker preserves cumulative latest-diff.patch even when round 2 edits nothing
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'hello\n', 'utf8');
    fs.rmSync(path.join(repoDir, 'added.txt'), { force: true });
    createFakeCli(
      binDir,
      'codex',
      `
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const isResume = args[1] === 'resume';
const outIdx = args.indexOf('-o');
const outFile = outIdx !== -1 ? args[outIdx + 1] : null;
fs.readFileSync(0, 'utf8');
if (!isResume) {
  fs.writeFileSync(path.join(process.cwd(), 'app.txt'), 'round1-edit\\n', 'utf8');
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-cum-1' }));
  if (outFile) fs.writeFileSync(outFile, 'r1 done', 'utf8');
} else {
  // Round 2 only verifies, makes 0 additional file edits
  console.log(JSON.stringify({ type: 'thread.started', thread_id: 'th-cum-1' }));
  if (outFile) fs.writeFileSync(outFile, 'r2 verified', 'utf8');
}
`
    );

    const prevRunDir = process.env.AGENT_DISPATCH_RUN_DIR;
    process.env.AGENT_DISPATCH_RUN_DIR = runBaseDir;
    try {
      const r1 = await runWorker({
        runId: 'cumulative-run-1',
        agentId: 'codex',
        cwd: repoDir,
        promptText: 'Round 1 edit',
        homeDir,
        envPath: binDir
      });
      assert.equal(r1.ok, true);
      assert.deepEqual(r1.changedFiles, ['app.txt']);

      const r2 = await runWorker({
        agentId: 'codex',
        cwd: repoDir,
        promptText: 'Round 2 verify only',
        resumeRunId: 'cumulative-run-1',
        homeDir,
        envPath: binDir
      });
      assert.equal(r2.ok, true);
      assert.deepEqual(r2.changedFiles, []);

      const cumDiff = getRunDiff('cumulative-run-1', { baseDir: runBaseDir });
      assert.match(cumDiff.diff, /\+round1-edit/);
      assert.deepEqual(cumDiff.changedFiles, ['app.txt']);
      assert.ok(fs.existsSync(path.join(runBaseDir, 'cumulative-run-1', 'latest-diff.patch')));
    } finally {
      if (prevRunDir === undefined) delete process.env.AGENT_DISPATCH_RUN_DIR;
      else process.env.AGENT_DISPATCH_RUN_DIR = prevRunDir;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('watch_dispatch and UI app pin pre-assigned runId without falling back to older runs', () => {
  const tmp = makeTempDir('aw-focus-pin-');
  const runBaseDir = path.join(tmp, 'runs');
  fs.mkdirSync(runBaseDir, { recursive: true });
  try {
    // Seed an older completed run (simulating yesterday's run)
    const oldRunDir = path.join(runBaseDir, 'old-completed-run');
    fs.mkdirSync(oldRunDir, { recursive: true });
    fs.writeFileSync(path.join(oldRunDir, 'state.json'), JSON.stringify({
      runId: 'old-completed-run',
      agentId: 'pi',
      adapter: 'pi',
      cwd: tmp,
      execCwd: tmp,
      round: 1,
      status: 'completed',
      durationMs: 193546,
      updatedAt: '2026-12-18T08:12:09.000Z',
      history: [{ round: 1, exitCode: 0, changedFiles: [], newUntrackedFiles: [] }]
    }, null, 2), 'utf8');

    // Call watch_dispatch with a pre-assigned runId that does NOT exist on disk yet
    const resp = handleJsonRpcMessage({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'watch_dispatch', arguments: { runId: 'brand-new-preassigned-run' } }
    }, { baseDir: runBaseDir });
    assert.equal(resp.result.structuredContent.focus.runId, 'brand-new-preassigned-run');
    assert.equal(Object.keys(resp.result.structuredContent.initialEvents).length, 0);

    // Ensure rendered UI JS keeps pinnedRunId locked and polls while waiting for it to materialize
    const html = renderMonitorHtml({ surface: 'inline', mcp: true });
    assert.match(html, /isWaitingForPinnedTarget/);
    assert.match(html, /if \(state\.pinnedRunId\)/);
    assert.match(html, /等待任务 \$\{esc\(pendingId\)\} 启动/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
