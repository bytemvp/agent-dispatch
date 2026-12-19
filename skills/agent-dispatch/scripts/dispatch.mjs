#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILTIN_ADAPTERS,
  buildInvocation,
  extractLiveEvents,
  parseAdapterOutput
} from './adapters/index.mjs';
import { applyBatch, cleanBatch, runBatch } from './batch.mjs';
import {
  DEFAULT_CONFIG,
  detectAgents,
  loadConfig,
  mergeConfigs,
  resolveCommand
} from './config.mjs';
import {
  getRunDir,
  getRunsBaseDir,
  readStructuredEvents,
  requestAbortBatch,
  requestAbortRun
} from './event-store.mjs';
import {
  applyWorktree,
  captureGitBaseline,
  checkIsGitRepo,
  cleanWorktree,
  collectGitChanges,
  getWorktreeNetChanges,
  readState
} from './git.mjs';
import { startStdioServer } from './mcp-server.mjs';
import {
  DEFAULT_IDLE_TIMEOUT_SEC,
  DEFAULT_UI_PORT,
  ensureMonitorDaemon
} from './monitor.mjs';
import {
  formatElapsed,
  formatProgressLine,
  quoteCmdArg,
  spawnWorkerProcess
} from './process.mjs';
import { runWorker } from './worker.mjs';

export {
  BUILTIN_ADAPTERS,
  DEFAULT_CONFIG,
  applyBatch,
  applyWorktree,
  buildInvocation,
  captureGitBaseline,
  checkIsGitRepo,
  cleanBatch,
  cleanWorktree,
  collectGitChanges,
  detectAgents,
  ensureMonitorDaemon,
  extractLiveEvents,
  formatElapsed,
  formatProgressLine,
  getRunsBaseDir,
  getWorktreeNetChanges,
  loadConfig,
  mergeConfigs,
  parseAdapterOutput,
  quoteCmdArg,
  readStructuredEvents,
  requestAbortBatch,
  requestAbortRun,
  resolveCommand,
  runBatch,
  runWorker,
  spawnWorkerProcess
};

const __filename = fileURLToPath(import.meta.url);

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

export async function runDispatchCli(argv = process.argv.slice(2)) {
  const [subcommand, ...rest] = argv;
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
      autoOpen: !flags['no-open']
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (subcommand === 'abort') {
    if (flags['batch-id']) {
      console.log(JSON.stringify(requestAbortBatch({
        batchId: flags['batch-id'],
        reason: flags.reason || 'Batch aborted via CLI'
      }), null, 2));
      return;
    }
    if (flags['run-id']) {
      console.log(JSON.stringify(requestAbortRun({
        runId: flags['run-id'],
        reason: flags.reason || 'Run aborted via CLI'
      }), null, 2));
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
    console.log(JSON.stringify(detectAgents({
      cwd: flags.cwd || process.cwd(),
      configPath: flags.config || null
    }), null, 2));
    return;
  }

  if (subcommand === 'run') {
    if (!flags.agent && !flags['resume-run']) throw new Error('Missing --agent (or --resume-run)');
    if (!flags.cwd) throw new Error('Missing --cwd');
    const promptText = flags['prompt-file']
      ? fs.readFileSync(path.resolve(flags['prompt-file']), 'utf8')
      : (flags.prompt || null);
    if (!promptText) throw new Error('Missing --prompt-file or --prompt');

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
    if (!flags.manifest) throw new Error('Missing --manifest <path>');
    const manifestPath = path.resolve(flags.manifest);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const batchCwd = flags.cwd || manifest.cwd;
    if (!batchCwd) throw new Error('Missing --cwd (or "cwd" in manifest)');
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
    const taskIds = flags.tasks ? flags.tasks.split(',').map((s) => s.trim()).filter(Boolean) : null;
    console.log(JSON.stringify(applyBatch({
      batchId: flags['batch-id'],
      taskIds,
      force: Boolean(flags.force)
    }), null, 2));
    return;
  }

  if (subcommand === 'batch-clean') {
    if (!flags['batch-id']) throw new Error('Missing --batch-id');
    console.log(JSON.stringify(cleanBatch({ batchId: flags['batch-id'] }), null, 2));
    return;
  }

  if (subcommand === 'diff') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    const { runDir, state } = readState(flags['run-id']);
    const patchPath = path.join(runDir, 'latest-diff.patch');
    const diffSummary = collectGitChanges(state.execCwd, state.initialBaseline || { isGitRepo: true, entries: {} }, patchPath);
    console.log(JSON.stringify({ runId: state.runId, execCwd: state.execCwd, ...diffSummary }, null, 2));
    return;
  }

  if (subcommand === 'worktree-apply') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    console.log(JSON.stringify(applyWorktree({
      runId: flags['run-id'],
      force: Boolean(flags.force)
    }), null, 2));
    return;
  }

  if (subcommand === 'worktree-clean') {
    if (!flags['run-id']) throw new Error('Missing --run-id');
    console.log(JSON.stringify(cleanWorktree({ runId: flags['run-id'] }), null, 2));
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
  runDispatchCli().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
