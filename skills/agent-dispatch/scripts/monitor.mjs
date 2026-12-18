#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  getBatchDetail,
  getMonitorInfoPath,
  getRunDetail,
  getRunDiff,
  getRunDir,
  getRunsBaseDir,
  isProcessAlive,
  listRunsAndBatches,
  readStructuredEvents,
  requestAbortBatch,
  requestAbortRun,
  safeReadJson,
  safeWriteJson
} from './event-store.mjs';
import { handleJsonRpcMessage } from './mcp-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const UI_HTML_PATH = path.join(__dirname, 'ui', 'app.html');

export const DEFAULT_UI_PORT = 47821;
export const DEFAULT_IDLE_TIMEOUT_SEC = 1800;

export function isHerdrEnv(env = process.env) {
  return env.HERDR_ENV === '1' || Boolean(env.HC_TERMINAL_ID);
}

export function isAntigravityEnv(env = process.env) {
  if (env.AGENT_DISPATCH_HOST === 'antigravity') return true;
  if (env.ANTIGRAVITY_LS_ADDRESS || env.ANTIGRAVITY_CSRF_TOKEN || env.ANTIGRAVITY_CONVERSATION_ID) {
    return true;
  }
  return false;
}

export function findSheprdExecutable(env = process.env, platform = process.platform) {
  const candidates = [];
  if (env.SHEPRD_BIN) candidates.push(env.SHEPRD_BIN);
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    candidates.push(path.join(localAppData, 'Programs', 'Herdr UI', 'sheprd.exe'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  const probe = spawnSync(platform === 'win32' ? 'where' : 'which', ['sheprd'], {
    encoding: 'utf8',
    windowsHide: true
  });
  if (probe.status === 0 && probe.stdout.trim()) {
    return probe.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

export function openMonitorUrl(url, { env = process.env, platform = process.platform } = {}) {
  try {
    if (isHerdrEnv(env)) {
      const sheprdExe = findSheprdExecutable(env, platform);
      if (sheprdExe) {
        const child = spawn(sheprdExe, ['browser', 'open', '--beside', '--no-focus', url], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true
        });
        child.unref();
        return { opened: true, target: 'sheprd', url };
      }
    }

    if (platform === 'win32') {
      const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'start', '""', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref();
      return { opened: true, target: 'browser', url };
    }

    if (platform === 'darwin') {
      const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
      child.unref();
      return { opened: true, target: 'browser', url };
    }

    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
    return { opened: true, target: 'browser', url };
  } catch (err) {
    return { opened: false, target: 'none', url, error: err.message };
  }
}

async function httpJsonRequest(url, { method = 'GET', body = null, timeoutMs = 600 } = {}) {
  return new Promise((resolve) => {
    const parsed = new URL(url);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        timeout: timeoutMs
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
          } catch {
            resolve({ ok: false, status: res.statusCode, data: null });
          }
        });
      }
    );
    req.on('error', () => resolve({ ok: false, status: 0, data: null }));
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, status: 0, data: null });
    });
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= maxBytes) chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function tryListen(server, port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address());
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export async function startMonitorServer({
  baseDir = getRunsBaseDir(),
  port = DEFAULT_UI_PORT,
  idleTimeoutSeconds = DEFAULT_IDLE_TIMEOUT_SEC,
  writeMonitorFile = true,
  pollIntervalMs = 300
} = {}) {
  fs.mkdirSync(baseDir, { recursive: true });
  const sseClients = new Set();
  const runEventCursors = new Map();
  let lastOverviewFingerprint = '';
  let lastFocus = null;
  let lastActivityAt = Date.now();
  let activeRunCount = 0;
  let closed = false;

  const broadcastSse = (eventName, payload) => {
    if (sseClients.size === 0) return;
    const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  const server = http.createServer(async (req, res) => {
    lastActivityAt = Date.now();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      try {
        const html = fs.readFileSync(UI_HTML_PATH, 'utf8');
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(html);
      } catch (err) {
        sendJson(res, 500, { ok: false, error: `Failed to load monitor UI: ${err.message}` });
      }
      return;
    }

    if (pathname === '/mcp') {
      const corsHeaders = {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id',
        'Cache-Control': 'no-store'
      };
      if (method === 'OPTIONS') {
        res.writeHead(204, corsHeaders);
        res.end();
        return;
      }
      if (method === 'GET') {
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({
          ok: true,
          protocol: 'mcp-streamable-http',
          server: 'agent-dispatch-monitor',
          endpoint: '/mcp'
        }));
        return;
      }
      if (method === 'POST') {
        const body = await readRequestBody(req, 512 * 1024);
        if (Array.isArray(body)) {
          const responses = body
            .map((msg) => handleJsonRpcMessage(msg, { baseDir }))
            .filter(Boolean);
          if (responses.length === 0) {
            res.writeHead(202, corsHeaders);
            res.end();
            return;
          }
          res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(responses));
          return;
        }
        const resp = handleJsonRpcMessage(body, { baseDir });
        if (!resp) {
          res.writeHead(202, corsHeaders);
          res.end();
          return;
        }
        res.writeHead(200, { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(resp));
        return;
      }
      res.writeHead(405, corsHeaders);
      res.end();
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      sendJson(res, 200, {
        ok: true,
        pid: process.pid,
        port: actualPort,
        url: `http://127.0.0.1:${actualPort}`,
        baseDir,
        sseClients: sseClients.size,
        activeRuns: activeRunCount
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/overview') {
      const limit = Number(url.searchParams.get('limit') || 60);
      const data = listRunsAndBatches({ baseDir, limit });
      activeRunCount = data.runs.filter((r) => r.status === 'running').length;
      sendJson(res, 200, {
        ok: true,
        ...data,
        focus: lastFocus,
        serverTime: new Date().toISOString()
      });
      return;
    }

    if (method === 'POST' && pathname === '/api/focus') {
      const body = await readRequestBody(req);
      lastFocus = {
        runId: body.runId || null,
        batchId: body.batchId || null,
        ts: Date.now()
      };
      broadcastSse('focus', lastFocus);
      sendJson(res, 200, { ok: true, focus: lastFocus, sseClients: sseClients.size });
      return;
    }

    if (method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(': connected\n\n');
      sseClients.add(res);

      const initial = listRunsAndBatches({ baseDir, limit: 60 });
      activeRunCount = initial.runs.filter((r) => r.status === 'running').length;
      res.write(`event: overview\ndata: ${JSON.stringify({ ...initial, focus: lastFocus, serverTime: new Date().toISOString() })}\n\n`);

      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    const runEventsMatch = pathname.match(/^\/api\/runs\/([^/]+)\/events$/);
    if (method === 'GET' && runEventsMatch) {
      const runId = decodeURIComponent(runEventsMatch[1]);
      const afterSeq = Number(url.searchParams.get('afterSeq') || 0);
      const limit = Number(url.searchParams.get('limit') || 1000);
      const detail = getRunDetail(runId, { baseDir });
      if (!detail) {
        sendJson(res, 404, { ok: false, error: `Run "${runId}" not found` });
        return;
      }
      const evData = readStructuredEvents(getRunDir(runId, baseDir), { afterSeq, limit, compact: true });
      sendJson(res, 200, { ok: true, runId, status: detail.status, ...evData });
      return;
    }

    const runDiffMatch = pathname.match(/^\/api\/runs\/([^/]+)\/diff$/);
    if (method === 'GET' && runDiffMatch) {
      const runId = decodeURIComponent(runDiffMatch[1]);
      const diff = getRunDiff(runId, { baseDir });
      if (!diff) {
        sendJson(res, 404, { ok: false, error: `Run "${runId}" not found` });
        return;
      }
      sendJson(res, 200, { ok: true, ...diff });
      return;
    }

    const runAbortMatch = pathname.match(/^\/api\/runs\/([^/]+)\/abort$/);
    if (method === 'POST' && runAbortMatch) {
      const runId = decodeURIComponent(runAbortMatch[1]);
      const body = await readRequestBody(req);
      const result = requestAbortRun({
        runId,
        reason: body.reason || 'Aborted from monitor UI',
        baseDir
      });
      sendJson(res, result.ok ? 200 : 404, result);
      return;
    }

    const runMatch = pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (method === 'GET' && runMatch) {
      const runId = decodeURIComponent(runMatch[1]);
      const detail = getRunDetail(runId, { baseDir });
      if (!detail) {
        sendJson(res, 404, { ok: false, error: `Run "${runId}" not found` });
        return;
      }
      sendJson(res, 200, { ok: true, run: detail });
      return;
    }

    const batchAbortMatch = pathname.match(/^\/api\/batches\/([^/]+)\/abort$/);
    if (method === 'POST' && batchAbortMatch) {
      const batchId = decodeURIComponent(batchAbortMatch[1]);
      const body = await readRequestBody(req);
      const result = requestAbortBatch({
        batchId,
        reason: body.reason || 'Batch aborted from monitor UI',
        baseDir
      });
      sendJson(res, result.ok ? 200 : 404, result);
      return;
    }

    const batchMatch = pathname.match(/^\/api\/batches\/([^/]+)$/);
    if (method === 'GET' && batchMatch) {
      const batchId = decodeURIComponent(batchMatch[1]);
      const detail = getBatchDetail(batchId, { baseDir });
      if (!detail) {
        sendJson(res, 404, { ok: false, error: `Batch "${batchId}" not found` });
        return;
      }
      sendJson(res, 200, { ok: true, batch: detail });
      return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
  });

  // Bind port (try requested port, then +1..+20, finally ephemeral 0)
  let boundAddress = null;
  const portsToTry = port === 0
    ? [0]
    : [...Array.from({ length: 20 }, (_, i) => port + i), 0];
  for (const candidatePort of portsToTry) {
    try {
      boundAddress = await tryListen(server, candidatePort, '127.0.0.1');
      break;
    } catch (err) {
      if (err.code !== 'EADDRINUSE' && err.code !== 'EACCES') {
        throw err;
      }
    }
  }
  if (!boundAddress) {
    throw new Error(`Failed to bind monitor server near port ${port}`);
  }

  const actualPort = boundAddress.port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;
  const monitorInfoPath = getMonitorInfoPath(baseDir);

  if (writeMonitorFile) {
    safeWriteJson(monitorInfoPath, {
      pid: process.pid,
      port: actualPort,
      url: baseUrl,
      baseDir,
      startedAt: new Date().toISOString()
    });
  }

  const cleanupMonitorInfo = () => {
    if (!writeMonitorFile) return;
    const current = safeReadJson(monitorInfoPath);
    if (current && current.pid === process.pid) {
      try {
        fs.unlinkSync(monitorInfoPath);
      } catch {
        // ignore
      }
    }
  };

  const close = () =>
    new Promise((resolve) => {
      if (closed) return resolve();
      closed = true;
      clearInterval(pollTimer);
      clearInterval(heartbeatTimer);
      for (const client of sseClients) {
        try {
          client.end();
        } catch {
          // ignore
        }
      }
      sseClients.clear();
      cleanupMonitorInfo();
      server.close(() => resolve());
    });

  // Poll runs directory to push live updates over SSE and manage idle shutdown
  const pollTimer = setInterval(() => {
    if (closed) return;
    const overview = listRunsAndBatches({ baseDir, limit: 60 });
    const runningRuns = overview.runs.filter((r) => r.status === 'running');
    activeRunCount = runningRuns.length;

    if (activeRunCount > 0 || sseClients.size > 0) {
      lastActivityAt = Date.now();
    }

    if (sseClients.size > 0) {
      // Broadcast incremental events for active or recently updated runs
      const recentRuns = overview.runs.slice(0, 12);
      for (const r of recentRuns) {
        const prevSeq = runEventCursors.get(r.runId) || 0;
        const { events, lastSeq } = readStructuredEvents(r.runDir, { afterSeq: prevSeq, limit: 200 });
        if (events.length > 0) {
          runEventCursors.set(r.runId, lastSeq);
          broadcastSse('events', { runId: r.runId, events, lastSeq });
        }
      }

      const fp = JSON.stringify({
        runs: overview.runs.map((r) => [r.runId, r.status, r.round, r.eventCount, r.changedFiles.length, r.newUntrackedFiles.length, r.lastStepText]),
        batches: overview.batches.map((b) => [b.batchId, b.status, b.tasks.map((t) => [t.taskId, t.runId, t.status])])
      });
      if (fp !== lastOverviewFingerprint) {
        lastOverviewFingerprint = fp;
        broadcastSse('overview', { ...overview, focus: lastFocus, serverTime: new Date().toISOString() });
      }
    }

    if (
      idleTimeoutSeconds > 0 &&
      activeRunCount === 0 &&
      sseClients.size === 0 &&
      Date.now() - lastActivityAt >= idleTimeoutSeconds * 1000
    ) {
      close().then(() => {
        if (isEntrypoint) process.exit(0);
      });
    }
  }, pollIntervalMs);
  pollTimer.unref();

  const heartbeatTimer = setInterval(() => {
    if (closed || sseClients.size === 0) return;
    for (const res of sseClients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15_000);
  heartbeatTimer.unref();

  return {
    server,
    port: actualPort,
    url: baseUrl,
    close
  };
}

export async function getRunningMonitor({ baseDir = getRunsBaseDir() } = {}) {
  const info = safeReadJson(getMonitorInfoPath(baseDir));
  if (!info || !info.url) return null;
  if (info.pid && !isProcessAlive(info.pid)) {
    return null;
  }
  const health = await httpJsonRequest(`${info.url}/api/health`, { timeoutMs: 450 });
  if (!health.ok || !health.data?.ok) return null;
  return {
    ...info,
    sseClients: health.data.sseClients || 0,
    activeRuns: health.data.activeRuns || 0
  };
}

export async function ensureMonitorDaemon({
  baseDir = getRunsBaseDir(),
  port = DEFAULT_UI_PORT,
  idleTimeoutSeconds = DEFAULT_IDLE_TIMEOUT_SEC,
  runId = null,
  batchId = null,
  autoOpen = true,
  env = process.env,
  platform = process.platform
} = {}) {
  let info = await getRunningMonitor({ baseDir });
  let alreadyRunning = Boolean(info);

  if (!info) {
    fs.mkdirSync(baseDir, { recursive: true });
    const child = spawn(
      process.execPath,
      [
        __filename,
        'serve',
        '--port',
        String(port),
        '--idle-timeout',
        String(idleTimeoutSeconds),
        '--base-dir',
        baseDir
      ],
      {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...env, AGENT_DISPATCH_RUN_DIR: baseDir }
      }
    );
    child.unref();

    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
      info = await getRunningMonitor({ baseDir });
      if (info) break;
    }
  }

  if (!info) {
    return { ok: false, error: 'Monitor daemon did not become ready in time' };
  }

  let focusClients = info.sseClients || 0;
  if (runId || batchId) {
    const focusRes = await httpJsonRequest(`${info.url}/api/focus`, {
      method: 'POST',
      body: { runId, batchId },
      timeoutMs: 400
    });
    if (focusRes.ok && typeof focusRes.data?.sseClients === 'number') {
      focusClients = focusRes.data.sseClients;
    }
  }

  const query = batchId
    ? `/?batch=${encodeURIComponent(batchId)}`
    : runId
      ? `/?run=${encodeURIComponent(runId)}`
      : '/';
  const targetUrl = `${info.url}${query}`;

  let opened = false;
  let openTarget = 'skipped';
  const skipReason = !autoOpen
    ? 'autoOpen-disabled'
    : isAntigravityEnv(env)
      ? 'antigravity-host'
      : focusClients > 0
        ? 'already-connected'
        : null;

  if (!skipReason) {
    const openRes = openMonitorUrl(targetUrl, { env, platform });
    opened = openRes.opened;
    openTarget = openRes.target;
  }

  return {
    ok: true,
    url: targetUrl,
    baseUrl: info.url,
    port: info.port,
    pid: info.pid,
    alreadyRunning,
    sseClients: focusClients,
    opened,
    openTarget,
    skipReason
  };
}

function parseMonitorCliFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (key === 'open' || key === 'no-open' || key === 'help') {
      flags[key] = true;
    } else if (i + 1 < args.length) {
      flags[key] = args[i + 1];
      i += 1;
    }
  }
  return flags;
}

async function main() {
  const [subcommand, ...rest] = process.argv.slice(2);
  const flags = parseMonitorCliFlags(rest);
  const baseDir = flags['base-dir'] ? path.resolve(flags['base-dir']) : getRunsBaseDir();
  const port = flags.port !== undefined ? Number(flags.port) : DEFAULT_UI_PORT;
  const idleTimeoutSeconds = flags['idle-timeout'] !== undefined
    ? Number(flags['idle-timeout'])
    : DEFAULT_IDLE_TIMEOUT_SEC;

  if (subcommand === 'serve') {
    const srv = await startMonitorServer({ baseDir, port, idleTimeoutSeconds });
    process.on('SIGINT', () => srv.close().then(() => process.exit(0)));
    process.on('SIGTERM', () => srv.close().then(() => process.exit(0)));
    return;
  }

  if (subcommand === 'ensure' || !subcommand) {
    const res = await ensureMonitorDaemon({
      baseDir,
      port,
      idleTimeoutSeconds,
      runId: flags['run-id'] || null,
      batchId: flags['batch-id'] || null,
      autoOpen: flags['no-open'] ? false : true
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  throw new Error(`Unknown monitor subcommand: ${subcommand}`);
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
    console.error(`Monitor error: ${err.message}`);
    process.exit(1);
  });
}
