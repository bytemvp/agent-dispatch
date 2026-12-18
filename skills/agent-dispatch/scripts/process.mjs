import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';

import { resolveCommand } from './config.mjs';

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
  const escaped = str.replace(/"/g, '\\"').replace(/%/g, '%%');
  if (/[\s"&|<>^()!%]/.test(str)) {
    return `"${escaped}"`;
  }
  return escaped;
}

export function killProcessTree(child) {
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
        { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }
      );
    } else if (process.platform === 'win32' && (ext === '.cmd' || ext === '.bat')) {
      const cmdLine = [quoteCmdArg(resolvedPath), ...args.map(quoteCmdArg)].join(' ');
      child = spawn(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `"${cmdLine}"`],
        { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: true }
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
      for (const line of parts) cb(line);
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
      if (onStdoutLine && stdoutLineBuf.trim()) onStdoutLine(stdoutLineBuf);
      if (onStderrLine && stderrLineBuf.trim()) onStderrLine(stderrLineBuf);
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
