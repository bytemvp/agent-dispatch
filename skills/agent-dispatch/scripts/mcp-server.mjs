#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import {
  getBatchDetail,
  getRunDetail,
  getRunDiff,
  getRunDir,
  getRunsBaseDir,
  listRunsAndBatches,
  readStructuredEvents,
  requestAbortBatch,
  requestAbortRun
} from './event-store.mjs';
import { renderMonitorHtml } from './ui/render.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const INLINE_UI_URI = 'ui://agent-dispatch/inline.html';
export const MONITOR_UI_URI = 'ui://agent-dispatch/monitor.html';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';

export function loadUiHtml(surface = 'full') {
  return renderMonitorHtml({ surface, mcp: true });
}

export const TOOLS = [
  {
    name: 'watch_dispatch',
    title: 'Watch Delegated Agent',
    description:
      'Render a live inline monitor card directly in the conversation for an active or completed agent-dispatch run or parallel batch, streaming full thinking blocks, merged tool cards, and file changes in real time.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Optional pre-assigned or existing dispatch runId to focus.' },
        batchId: { type: 'string', description: 'Optional pre-assigned or existing dispatch batchId to focus.' }
      }
    },
    _meta: {
      ui: { resourceUri: INLINE_UI_URI }
    }
  },
  {
    name: 'open_dispatch_monitor',
    title: 'Agent Dispatch Monitor',
    description:
      'Open the full Agent Dispatch Monitor in the side pane, sidebar, or expanded app view, showing all active and historical delegated agent runs, parallel swimlanes, full thinking traces, code diffs, and abort controls.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string', description: 'Optional dispatch runId to focus.' },
        batchId: { type: 'string', description: 'Optional dispatch batchId to focus.' }
      }
    },
    _meta: {
      ui: { resourceUri: MONITOR_UI_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Agent Dispatch' },
          { type: 'global', title: 'Agent Dispatch' }
        ]
      }
    }
  },
  {
    name: 'dispatch_get_overview',
    title: 'Get Dispatch Overview',
    description: 'App-only tool returning active and recent agent-dispatch runs and batches.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum runs/batches to return.' },
        runId: { type: 'string', description: 'Optional pinned runId to ensure is included in runs.' },
        batchId: { type: 'string', description: 'Optional pinned batchId to ensure is included in batches.' }
      }
    },
    _meta: {
      ui: { visibility: ['app'] }
    }
  },
  {
    name: 'dispatch_get_events',
    title: 'Get Run Events',
    description: 'App-only tool returning incremental structured events for a dispatch run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: {
        runId: { type: 'string' },
        afterSeq: { type: 'number' },
        limit: { type: 'number' }
      }
    },
    _meta: {
      ui: { visibility: ['app'] }
    }
  },
  {
    name: 'dispatch_get_diff',
    title: 'Get Run Diff',
    description: 'App-only tool returning the latest git patch diff for a dispatch run.',
    inputSchema: {
      type: 'object',
      required: ['runId'],
      properties: {
        runId: { type: 'string' }
      }
    },
    _meta: {
      ui: { visibility: ['app'] }
    }
  },
  {
    name: 'dispatch_abort',
    title: 'Abort Dispatch Run or Batch',
    description: 'App-only tool requesting clean abort of an active delegated run or batch.',
    inputSchema: {
      type: 'object',
      properties: {
        runId: { type: 'string' },
        batchId: { type: 'string' },
        reason: { type: 'string' }
      }
    },
    _meta: {
      ui: { visibility: ['app'] }
    }
  }
];

export const RESOURCES = [
  {
    uri: INLINE_UI_URI,
    name: 'Agent Dispatch Inline Monitor',
    description: 'Inline conversation live monitor card for agent-dispatch.',
    mimeType: MCP_APP_MIME,
    _meta: {
      ui: { prefersBorder: false },
      'com.google.antigravity/ui': { scrollable: false }
    }
  },
  {
    uri: MONITOR_UI_URI,
    name: 'Agent Dispatch Full Monitor',
    description: 'Full side-pane & sidebar live monitor dashboard for agent-dispatch.',
    mimeType: MCP_APP_MIME,
    _meta: {
      ui: { prefersBorder: false }
    }
  }
];

function trimEventsForInlinePayload(events, maxBytes = 180_000) {
  const result = [];
  let used = 0;
  for (const ev of events) {
    const slim = { ...ev };
    if (slim.toolOutput && slim.toolOutput.length > 2400) {
      slim.toolOutput = `${slim.toolOutput.slice(0, 2400)}\n… [truncated]`;
    }
    if (slim.toolInput && slim.toolInput.length > 1600) {
      slim.toolInput = `${slim.toolInput.slice(0, 1600)}\n… [truncated]`;
    }
    if (slim.fullText && slim.fullText.length > 6000) {
      slim.fullText = `${slim.fullText.slice(0, 6000)}\n… [truncated]`;
    }
    const size = JSON.stringify(slim).length;
    if (used + size > maxBytes) break;
    used += size;
    result.push(slim);
  }
  return result;
}

function ensureFocusedEntitiesInOverview(overview, { runId = null, batchId = null, baseDir }) {
  if (runId && !overview.runs.some((r) => r.runId === runId)) {
    const detail = getRunDetail(runId, { baseDir });
    if (detail) {
      overview.runs = [detail, ...overview.runs];
    }
  }
  if (batchId && !overview.batches.some((b) => b.batchId === batchId)) {
    const bDetail = getBatchDetail(batchId, { baseDir });
    if (bDetail) {
      overview.batches = [bDetail, ...overview.batches];
    }
  }
  return overview;
}

export function handleToolCall(name, args = {}, { baseDir = getRunsBaseDir() } = {}) {
  if (name === 'watch_dispatch' || name === 'open_dispatch_monitor') {
    const surface = name === 'watch_dispatch' ? 'inline' : 'full';
    const focus = {
      runId: args.runId || null,
      batchId: args.batchId || null
    };
    const overview = ensureFocusedEntitiesInOverview(
      listRunsAndBatches({ baseDir, limit: surface === 'inline' ? 12 : 50 }),
      { runId: focus.runId, batchId: focus.batchId, baseDir }
    );

    let targetRunId = focus.runId;
    if (!targetRunId && focus.batchId) {
      const b = overview.batches.find((item) => item.batchId === focus.batchId);
      targetRunId = b?.tasks?.find((t) => t.runId)?.runId || null;
    }
    if (!targetRunId && !focus.batchId && overview.runs.length > 0) {
      targetRunId = overview.runs[0].runId;
    }

    const initialEvents = {};
    if (targetRunId) {
      const evData = readStructuredEvents(getRunDir(targetRunId, baseDir), {
        afterSeq: 0,
        limit: 400,
        compact: true
      });
      if (evData.events.length > 0) {
        initialEvents[targetRunId] = {
          events: trimEventsForInlinePayload(evData.events),
          lastSeq: evData.lastSeq
        };
      }
    }

    const summaryLabel = focus.batchId
      ? `batch ${focus.batchId}`
      : focus.runId
        ? `run ${focus.runId}`
        : `${overview.runs.length} runs, ${overview.batches.length} batches`;
    return {
      content: [
        {
          type: 'text',
          text: `Agent Dispatch live monitor attached (${surface}): ${summaryLabel}.`
        }
      ],
      structuredContent: {
        ok: true,
        surface,
        focus,
        initialEvents,
        ...overview
      }
    };
  }

  if (name === 'dispatch_get_overview') {
    const limit = typeof args.limit === 'number' ? args.limit : 50;
    const overview = ensureFocusedEntitiesInOverview(
      listRunsAndBatches({ baseDir, limit }),
      { runId: args.runId || null, batchId: args.batchId || null, baseDir }
    );
    return {
      content: [{ type: 'text', text: JSON.stringify(overview) }],
      structuredContent: { ok: true, ...overview }
    };
  }

  if (name === 'dispatch_get_events') {
    if (!args.runId) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Missing runId' }],
        structuredContent: { ok: false, error: 'Missing runId' }
      };
    }
    const detail = getRunDetail(args.runId, { baseDir });
    const evData = readStructuredEvents(getRunDir(args.runId, baseDir), {
      afterSeq: typeof args.afterSeq === 'number' ? args.afterSeq : 0,
      limit: typeof args.limit === 'number' ? args.limit : 500,
      compact: true
    });
    const payload = {
      ok: true,
      runId: args.runId,
      status: detail?.status || 'running',
      ...evData
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      structuredContent: payload
    };
  }

  if (name === 'dispatch_get_diff') {
    if (!args.runId) {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Missing runId' }],
        structuredContent: { ok: false, error: 'Missing runId' }
      };
    }
    const diff = getRunDiff(args.runId, { baseDir }) || {
      runId: args.runId,
      diff: '',
      changedFiles: [],
      newUntrackedFiles: []
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(diff) }],
      structuredContent: { ok: true, ...diff }
    };
  }

  if (name === 'dispatch_abort') {
    const result = args.batchId
      ? requestAbortBatch({
          batchId: args.batchId,
          reason: args.reason || 'Aborted from MCP monitor',
          baseDir
        })
      : args.runId
        ? requestAbortRun({
            runId: args.runId,
            reason: args.reason || 'Aborted from MCP monitor',
            baseDir
          })
        : { ok: false, error: 'Missing runId or batchId' };
    return {
      isError: !result.ok,
      content: [{ type: 'text', text: JSON.stringify(result) }],
      structuredContent: result
    };
  }

  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${name}` }]
  };
}

export function handleJsonRpcMessage(msg, { baseDir = getRunsBaseDir() } = {}) {
  if (!msg || typeof msg !== 'object') return null;
  const { id, method, params } = msg;

  // Notifications require no response
  if (id === undefined || id === null) {
    return null;
  }

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-03-26',
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: {
            name: 'agent-dispatch-monitor',
            version: '0.3.0'
          }
        }
      };
    }

    if (method === 'ping') {
      return { jsonrpc: '2.0', id, result: {} };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
    }

    if (method === 'tools/call') {
      const result = handleToolCall(params?.name, params?.arguments || {}, { baseDir });
      return { jsonrpc: '2.0', id, result };
    }

    if (method === 'resources/list') {
      return { jsonrpc: '2.0', id, result: { resources: RESOURCES } };
    }

    if (method === 'resources/read') {
      const uri = params?.uri;
      if (uri === INLINE_UI_URI || uri === MONITOR_UI_URI) {
        const surface = uri === INLINE_UI_URI ? 'inline' : 'full';
        const resMeta = RESOURCES.find((r) => r.uri === uri)?._meta;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [
              {
                uri,
                mimeType: MCP_APP_MIME,
                text: loadUiHtml(surface),
                ...(resMeta ? { _meta: resMeta } : {})
              }
            ]
          }
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource URI: ${uri}` }
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32603, message: err.message || 'Internal error' }
    };
  }
}

export function startStdioServer({ baseDir = getRunsBaseDir() } = {}) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      return;
    }
    const resp = handleJsonRpcMessage(msg, { baseDir });
    if (resp) {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    }
  });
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
  startStdioServer();
}
