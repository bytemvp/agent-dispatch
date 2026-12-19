(() => {
  const params = new URLSearchParams(window.location.search);
  const initialRunParam = params.get('run');
  const initialBatchParam = params.get('batch');
  const initialSurface = params.get('surface') || window.__AGENT_DISPATCH_SURFACE__ || 'full';

  const isMcpMode = Boolean(
    window.__AGENT_DISPATCH_MCP__ ||
    window.__MCP_APP_BRIDGE__ ||
    params.get('mode') === 'mcp' ||
    (window.parent !== window && window.location.protocol !== 'http:' && window.location.protocol !== 'https:')
  );

  if (initialSurface === 'inline') document.body.classList.add('surface-inline');

  let lastOverviewSig = '';
  let lastContentSig = '';

  const PIN_WAIT_TIMEOUT_MS = 180_000;

  const state = {
    surface: initialSurface,
    hydrated: false,
    connected: false,
    runs: [],
    batches: [],
    selectedType: initialBatchParam ? 'batch' : 'run',
    selectedBatchId: initialBatchParam || null,
    selectedRunId: initialRunParam || null,
    pinnedType: initialBatchParam ? 'batch' : (initialRunParam ? 'run' : null),
    pinnedBatchId: initialBatchParam || null,
    pinnedRunId: initialRunParam || null,
    pinnedAt: (initialBatchParam || initialRunParam) ? Date.now() : 0,
    layout: 'master',
    tab: 'timeline',
    showAllSteps: false,
    eventsByRun: new Map(),
    diffByRun: new Map(),
    diffFetchedAt: new Map(),
    manualExpanded: new Map(),
    capabilities: { openFile: false }
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatInlineMd(text) {
    return esc(text)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  function renderMarkdown(raw) {
    const src = String(raw || '').replace(/\r\n/g, '\n').trim();
    if (!src) return '';
    const blocks = src.split(/```/);
    let html = '';
    for (let i = 0; i < blocks.length; i += 1) {
      if (i % 2 === 1) {
        const code = blocks[i].replace(/^[a-zA-Z0-9_-]+\n/, '');
        html += `<pre><code>${esc(code.trimEnd())}</code></pre>`;
        continue;
      }
      const lines = blocks[i].split('\n');
      let inList = false;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          if (inList) { html += '</ul>'; inList = false; }
          continue;
        }
        const listMatch = line.match(/^[-*]\s+(.+)$/);
        if (listMatch) {
          if (!inList) { html += '<ul>'; inList = true; }
          html += `<li>${formatInlineMd(listMatch[1])}</li>`;
        } else {
          if (inList) { html += '</ul>'; inList = false; }
          const headMatch = line.match(/^#{1,4}\s+(.+)$/);
          if (headMatch) {
            html += `<p><strong>${formatInlineMd(headMatch[1])}</strong></p>`;
          } else {
            html += `<p>${formatInlineMd(line)}</p>`;
          }
        }
      }
      if (inList) html += '</ul>';
    }
    return html;
  }

  function formatDuration(ms) {
    const total = Math.max(0, Math.floor((ms || 0) / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function statusLabel(status) {
    const map = {
      running: '执行中',
      completed: '已完成',
      failed: '失败',
      aborted: '已中止',
      interrupted: '已中断',
      queued: '排队中'
    };
    return map[status] || status || '未知';
  }

  function kindTagInfo(kind) {
    const map = {
      start: { label: '启动', cls: '' },
      done: { label: '完成', cls: 'tag-ok' },
      error: { label: '错误', cls: 'tag-err' },
      stderr: { label: '警告', cls: 'tag-warn' },
      abort: { label: '中止', cls: 'tag-warn' },
      info: { label: '日志', cls: '' }
    };
    return map[kind] || { label: '事件', cls: '' };
  }

  function isTerminalStatus(status) {
    return status === 'completed' || status === 'failed' || status === 'aborted' || status === 'interrupted';
  }

  function applyHostVars(vars) {
    if (vars && typeof vars === 'object') {
      for (const [k, v] of Object.entries(vars)) {
        if (k.startsWith('--') && typeof v === 'string') {
          document.documentElement.style.setProperty(k, v);
        }
      }
    }
  }

  function updateConnPill(text, ok) {
    const pill = document.getElementById('connPill');
    const lbl = document.getElementById('connLabel');
    if (lbl) lbl.textContent = text;
    if (pill) {
      const dot = pill.querySelector('.dot');
      if (dot) dot.className = `dot ${ok ? 'completed' : 'aborted'}`;
    }
  }

  function getRunById(runId) {
    return state.runs.find((r) => r.runId === runId) || null;
  }

  function getBatchById(batchId) {
    return state.batches.find((b) => b.batchId === batchId) || null;
  }

  function getVisibleRunIds() {
    if (state.selectedType === 'batch' && state.selectedBatchId) {
      const batch = getBatchById(state.selectedBatchId);
      if (batch) {
        if (state.layout === 'swimlanes') return batch.tasks.map((t) => t.runId).filter(Boolean);
        if (state.selectedRunId) return [state.selectedRunId];
        const first = batch.tasks.find((t) => t.runId);
        return first ? [first.runId] : [];
      }
    }
    return state.selectedRunId ? [state.selectedRunId] : [];
  }

  function isWaitingForPinnedTarget() {
    if (state.pinnedBatchId) {
      return !getBatchById(state.pinnedBatchId) && (Date.now() - state.pinnedAt < PIN_WAIT_TIMEOUT_MS);
    }
    if (state.pinnedRunId) {
      return !getRunById(state.pinnedRunId) && (Date.now() - state.pinnedAt < PIN_WAIT_TIMEOUT_MS);
    }
    return false;
  }

  function needsLivePolling() {
    if (!state.hydrated) return true;
    if (isWaitingForPinnedTarget()) return true;
    if (state.selectedType === 'batch' && state.selectedBatchId) {
      const b = getBatchById(state.selectedBatchId);
      if (!b) return false;
      return !isTerminalStatus(b.status);
    }
    if (state.selectedRunId) {
      const r = getRunById(state.selectedRunId);
      if (!r) return false;
      return !isTerminalStatus(r.status);
    }
    return state.runs.some((r) => !isTerminalStatus(r.status)) || state.batches.some((b) => !isTerminalStatus(b.status));
  }

  function createWebTransport() {
    let es = null;
    let reconnectTimer = null;

    async function jsonFetch(url, opts) {
      const res = await fetch(url, opts);
      return res.json();
    }

    function connect(handlers) {
      if (es) es.close();
      es = new EventSource('/api/stream');
      es.onopen = () => {
        state.connected = true;
        updateConnPill('Live SSE', true);
      };
      es.addEventListener('overview', (e) => {
        try { handlers.onOverview(JSON.parse(e.data)); } catch {}
      });
      es.addEventListener('events', (e) => {
        try { handlers.onEvents(JSON.parse(e.data)); } catch {}
      });
      es.addEventListener('focus', (e) => {
        try { handlers.onFocus(JSON.parse(e.data)); } catch {}
      });
      es.onerror = () => {
        state.connected = false;
        updateConnPill('重连中...', false);
        es.close();
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => connect(handlers), 1500);
      };
    }

    return {
      mode: 'web',
      connect,
      getOverview: () => jsonFetch('/api/overview'),
      getRunEvents: (runId, afterSeq) => jsonFetch(`/api/runs/${encodeURIComponent(runId)}/events?afterSeq=${afterSeq || 0}`),
      getRunDiff: (runId) => jsonFetch(`/api/runs/${encodeURIComponent(runId)}/diff`),
      abortRun: (runId) => jsonFetch(`/api/runs/${encodeURIComponent(runId)}/abort`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      abortBatch: (batchId) => jsonFetch(`/api/batches/${encodeURIComponent(batchId)}/abort`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      openFile: null,
      ensurePolling: () => {}
    };
  }

  function createMcpTransport() {
    let nextId = 1;
    const pending = new Map();
    let pollTimer = null;
    let activeHandlers = null;
    let lastReportedHeight = 0;

    function rpcRequest(method, paramsObj) {
      if (window.__MCP_APP_BRIDGE__ && typeof window.__MCP_APP_BRIDGE__.request === 'function') {
        return window.__MCP_APP_BRIDGE__.request(method, paramsObj);
      }
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        window.parent.postMessage({ jsonrpc: '2.0', id, method, params: paramsObj }, '*');
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`RPC timeout: ${method}`));
          }
        }, 12000);
      });
    }

    function rpcNotify(method, paramsObj) {
      if (window.__MCP_APP_BRIDGE__ && typeof window.__MCP_APP_BRIDGE__.notify === 'function') {
        return window.__MCP_APP_BRIDGE__.notify(method, paramsObj);
      }
      window.parent.postMessage({ jsonrpc: '2.0', method, params: paramsObj }, '*');
    }

    async function callTool(name, args = {}) {
      const res = await rpcRequest('tools/call', { name, arguments: args });
      if (res && res.structuredContent) return res.structuredContent;
      const textBlock = Array.isArray(res?.content) ? res.content.find((c) => c.type === 'text') : null;
      if (textBlock?.text) {
        try { return JSON.parse(textBlock.text); } catch {}
      }
      return res || {};
    }

    function reportSize() {
      if (state.surface !== 'inline') return;
      const shell = document.querySelector('.app-shell');
      const h = Math.max(60, Math.ceil((shell ? shell.scrollHeight : document.documentElement.scrollHeight) + 2));
      if (Math.abs(h - lastReportedHeight) >= 2) {
        lastReportedHeight = h;
        rpcNotify('ui/notifications/size-changed', { height: h });
      }
    }

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => reportSize());
      const shell = document.querySelector('.app-shell');
      if (shell) ro.observe(shell);
    }

    function stopPolling() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    async function pollTick() {
      if (!activeHandlers) return;
      if (!needsLivePolling()) {
        stopPolling();
        return;
      }
      try {
        const overviewArgs = { limit: state.surface === 'inline' ? 12 : 50 };
        if (state.pinnedRunId) overviewArgs.runId = state.pinnedRunId;
        if (state.pinnedBatchId) overviewArgs.batchId = state.pinnedBatchId;
        const ov = await callTool('dispatch_get_overview', overviewArgs);
        if (ov && (ov.runs || ov.batches)) activeHandlers.onOverview(ov);
        const activeRunIds = getVisibleRunIds();
        for (const rid of activeRunIds) {
          if (!getRunById(rid)) continue;
          let hasMore = true;
          let pages = 0;
          while (hasMore && pages < 6) {
            pages += 1;
            const cache = state.eventsByRun.get(rid) || { events: [], lastSeq: 0 };
            const evRes = await callTool('dispatch_get_events', { runId: rid, afterSeq: cache.lastSeq, limit: 500 });
            if (evRes && Array.isArray(evRes.events) && evRes.events.length > 0) {
              activeHandlers.onEvents({ runId: rid, events: evRes.events, lastSeq: evRes.lastSeq });
            }
            hasMore = Boolean(evRes && evRes.hasMore);
          }
        }
        reportSize();
        if (!needsLivePolling()) {
          stopPolling();
          renderAll();
        }
      } catch {}
    }

    function ensurePolling() {
      if (!needsLivePolling()) {
        stopPolling();
        return;
      }
      if (!pollTimer) {
        pollTimer = setInterval(pollTick, 900);
      }
    }

    function handleIncoming(data, handlers) {
      if (!data || typeof data !== 'object') return;
      if (data.method === 'ping' && data.id != null) {
        window.parent.postMessage({ jsonrpc: '2.0', id: data.id, result: {} }, '*');
        return;
      }
      if (data.id != null && pending.has(data.id)) {
        const { resolve, reject } = pending.get(data.id);
        pending.delete(data.id);
        if (data.error) reject(new Error(data.error.message || 'RPC error'));
        else resolve(data.result);
        return;
      }
      if (data.method === 'ui/notifications/host-context-changed' && data.params) {
        applyHostVars(data.params.styles?.variables);
      } else if (data.method === 'ui/notifications/tool-input' && data.params?.arguments) {
        const a = data.params.arguments;
        if (a.surface === 'inline') {
          state.surface = 'inline';
          document.body.classList.add('surface-inline');
        }
        if (a.batchId || a.runId) {
          handlers.onFocus({ batchId: a.batchId || null, runId: a.runId || null }, { skipRender: !state.hydrated });
        }
      } else if (data.method === 'ui/notifications/tool-result' && data.params) {
        const sc = data.params.structuredContent || data.params;
        if (sc.surface === 'inline') {
          state.surface = 'inline';
          document.body.classList.add('surface-inline');
        }
        if (sc.initialEvents && typeof sc.initialEvents === 'object') {
          for (const [rid, bundle] of Object.entries(sc.initialEvents)) {
            if (bundle && Array.isArray(bundle.events)) {
              mergeEvents(rid, bundle.events, bundle.lastSeq, { skipRender: true });
            }
          }
        }
        if (sc.focus) handlers.onFocus(sc.focus, { skipRender: true });
        if (sc.runs || sc.batches) handlers.onOverview(sc);
        reportSize();
        ensurePolling();
      }
    }

    return {
      mode: 'mcp',
      ensurePolling,
      async connect(handlers) {
        activeHandlers = handlers;
        window.addEventListener('message', (ev) => handleIncoming(ev.data, handlers));
        try {
          const initRes = await rpcRequest('ui/initialize', {
            appInfo: { name: 'agent-dispatch-monitor', version: '0.3.0' },
            appCapabilities: {},
            protocolVersion: '2026-01-26'
          });
          rpcNotify('ui/notifications/initialized', {});
          const ctx = initRes?.hostContext;
          if (ctx) applyHostVars(ctx.styles?.variables);
          state.connected = true;
          state.capabilities.openFile = true;
          updateConnPill('MCP Live', true);
        } catch {
          updateConnPill('MCP 离线', false);
        }

        setTimeout(() => {
          if (!state.hydrated || needsLivePolling()) {
            pollTick().then(() => ensurePolling());
          }
        }, 80);
      },
      getOverview: () => callTool('dispatch_get_overview', {
        limit: 50,
        ...(state.pinnedRunId ? { runId: state.pinnedRunId } : {}),
        ...(state.pinnedBatchId ? { batchId: state.pinnedBatchId } : {})
      }),
      getRunEvents: (runId, afterSeq) => callTool('dispatch_get_events', { runId, afterSeq: afterSeq || 0, limit: 500 }),
      getRunDiff: (runId) => callTool('dispatch_get_diff', { runId }),
      abortRun: (runId) => callTool('dispatch_abort', { runId }),
      abortBatch: (batchId) => callTool('dispatch_abort', { batchId }),
      openFile: async (absPath) => {
        try {
          const uri = absPath.startsWith('file://')
            ? absPath
            : `file:///${absPath.replace(/\\/g, '/').replace(/^\//, '')}`;
          await rpcRequest('com.google.antigravity/toggle-aux-pane', {
            tabType: 'fileView',
            uri
          });
          return true;
        } catch {
          return false;
        }
      }
    };
  }

  const transport = isMcpMode ? createMcpTransport() : createWebTransport();

  function buildTimelineItems(events, runStatus) {
    const items = [];
    const openToolsByCallId = new Map();
    let activeThinking = null;

    for (const ev of events) {
      if (ev.kind === 'heartbeat') continue;
      if (state.surface === 'inline' && (ev.kind === 'start' || ev.kind === 'done')) continue;

      if (ev.kind === 'thinking') {
        const textChunk = ev.fullText || ev.text || '';
        if (ev.phase === 'delta' && activeThinking && (!ev.callId || activeThinking.callId === ev.callId)) {
          activeThinking.fullText += textChunk;
          activeThinking.summary = (activeThinking.fullText.replace(/\s+/g, ' ').trim()).slice(0, 140);
          activeThinking.endElapsedMs = ev.elapsedMs;
        } else if (ev.phase === 'end' && activeThinking && ev.callId && activeThinking.callId === ev.callId) {
          activeThinking.fullText = textChunk || activeThinking.fullText;
          activeThinking.summary = ev.text || activeThinking.summary;
          activeThinking.completed = true;
          activeThinking.endElapsedMs = ev.elapsedMs;
          activeThinking = null;
        } else {
          if (activeThinking) activeThinking.completed = true;
          const item = {
            type: 'thinking',
            key: `think-${ev.seq}`,
            callId: ev.callId || null,
            seq: ev.seq,
            elapsedMs: ev.elapsedMs,
            endElapsedMs: ev.elapsedMs,
            summary: ev.text || textChunk.slice(0, 140),
            fullText: textChunk,
            completed: ev.phase !== 'delta'
          };
          items.push(item);
          activeThinking = ev.phase === 'delta' ? item : null;
        }
        continue;
      }

      if (activeThinking) {
        activeThinking.completed = true;
        activeThinking = null;
      }

      if (ev.kind === 'tool' || ev.kind === 'command' || (ev.kind === 'error' && ev.phase === 'end' && (ev.callId || ev.toolName))) {
        const isEnd = ev.phase === 'end';
        const isStart = ev.phase === 'start' || (!isEnd && ev.kind !== 'error');

        if (isEnd) {
          let match = ev.callId ? openToolsByCallId.get(ev.callId) : null;
          if (!match) {
            for (let i = items.length - 1; i >= 0; i -= 1) {
              const cand = items[i];
              if (cand.type === 'tool' && cand.status === 'running' && (!ev.toolName || cand.toolName === ev.toolName)) {
                match = cand;
                break;
              }
            }
          }
          if (match) {
            match.status = (ev.isError || ev.kind === 'error') ? 'error' : 'done';
            match.endElapsedMs = ev.elapsedMs;
            if (ev.toolOutput) match.output = ev.toolOutput;
            if (ev.exitCode != null) match.exitCode = ev.exitCode;
            if (ev.text && match.status === 'error') match.errorText = ev.text;
            if (ev.callId) openToolsByCallId.delete(ev.callId);
            continue;
          }
        }

        const toolItem = {
          type: 'tool',
          key: `tool-${ev.seq}`,
          seq: ev.seq,
          callId: ev.callId || null,
          toolName: ev.toolName || (ev.kind === 'command' ? 'shell' : 'tool'),
          summary: ev.text || '',
          input: ev.toolInput || '',
          output: ev.toolOutput || '',
          exitCode: ev.exitCode ?? null,
          startElapsedMs: ev.elapsedMs,
          endElapsedMs: isEnd ? ev.elapsedMs : null,
          status: isEnd ? ((ev.isError || ev.kind === 'error') ? 'error' : 'done') : 'running'
        };
        items.push(toolItem);
        if (isStart && ev.callId) openToolsByCallId.set(ev.callId, toolItem);
        continue;
      }

      if (ev.kind === 'file') {
        items.push({
          type: 'file',
          key: `file-${ev.seq}`,
          seq: ev.seq,
          elapsedMs: ev.elapsedMs,
          text: ev.text,
          files: ev.files || []
        });
        continue;
      }

      if (ev.kind === 'message') {
        items.push({
          type: 'message',
          key: `msg-${ev.seq}`,
          seq: ev.seq,
          elapsedMs: ev.elapsedMs,
          summary: ev.text || (ev.fullText || '').replace(/\s+/g, ' ').trim().slice(0, 120),
          text: ev.fullText || ev.text || ''
        });
        continue;
      }

      items.push({
        type: 'alert',
        key: `ev-${ev.seq}`,
        seq: ev.seq,
        kind: ev.kind,
        elapsedMs: ev.elapsedMs,
        text: ev.fullText || ev.text || ''
      });
    }

    if (runStatus && runStatus !== 'running') {
      for (const it of items) {
        if (it.type === 'tool' && it.status === 'running') it.status = 'done';
      }
    }

    let lastThinkingIdx = -1;
    let thinkCount = 0;
    let toolCount = 0;
    for (let i = 0; i < items.length; i += 1) {
      if (items[i].type === 'thinking') { lastThinkingIdx = i; thinkCount += 1; }
      else if (items[i].type === 'tool') toolCount += 1;
    }
    const isLatestThinkingActive =
      lastThinkingIdx !== -1 &&
      runStatus === 'running' &&
      lastThinkingIdx >= items.length - 2;

    return { items, lastThinkingIdx, isLatestThinkingActive, thinkCount, toolCount };
  }

  function renderSingleItem(it, idx, ctx) {
    const { run, lastThinkingIdx, isLatestThinkingActive } = ctx;

    if (it.type === 'thinking') {
      const defaultExpanded = idx === lastThinkingIdx && isLatestThinkingActive;
      const expanded = state.manualExpanded.has(it.key)
        ? state.manualExpanded.get(it.key)
        : defaultExpanded;
      return `
        <div class="think-card ${expanded ? 'is-open' : ''}">
          <button class="step-header" data-toggle-key="${esc(it.key)}">
            <span class="chev">${expanded ? 'v' : '>'}</span>
            <span class="tag tag-think">思考</span>
            <span class="step-preview">${expanded ? '' : esc(it.summary)}</span>
            <span class="tool-time">${formatDuration(it.elapsedMs)}</span>
          </button>
          ${expanded ? `<div class="think-body">${esc(it.fullText || it.summary)}</div>` : ''}
        </div>
      `;
    }

    if (it.type === 'tool') {
      const expanded = state.manualExpanded.get(it.key) === true;
      const dur = it.endElapsedMs != null && it.startElapsedMs != null
        ? `${Math.max(0, ((it.endElapsedMs - it.startElapsedMs) / 1000)).toFixed(1)}s`
        : formatDuration(it.startElapsedMs);
      const statusTagHtml = it.status === 'running'
        ? '<span class="spinner"></span><span class="tag tag-run">执行中</span>'
        : it.status === 'error'
          ? '<span class="tag tag-err">失败</span>'
          : '<span class="tag tag-ok">完成</span>';
      const hasBody = Boolean(it.input || it.output || it.errorText);
      const cleanSummary = String(it.summary || '')
        .replace(/^工具\s+\S+[:：]\s*/, '')
        .replace(/^调用工具\s+\S+[:：]\s*/, '')
        .replace(/^执行命令[:：]\s*/, '');
      return `
        <div class="tool-card ${it.status === 'error' ? 'error' : ''} ${expanded ? 'is-open' : ''}">
          <button class="step-header" data-toggle-key="${esc(it.key)}">
            <span class="chev">${hasBody ? (expanded ? 'v' : '>') : '-'}</span>
            ${statusTagHtml}
            <span class="tool-name">${esc(it.toolName)}</span>
            <span class="tool-summary">${esc(cleanSummary || it.summary)}</span>
            <span class="tool-time">${esc(dur)}</span>
          </button>
          ${expanded && hasBody ? `
            <div class="tool-body">
              ${it.input ? `<div><div class="code-label">输入 / 命令</div><pre class="code-box">${esc(it.input)}</pre></div>` : ''}
              ${it.output ? `<div><div class="code-label">${it.status === 'error' ? '错误输出' : '输出'}</div><pre class="code-box">${esc(it.output)}</pre></div>` : ''}
              ${!it.output && it.errorText ? `<div><div class="code-label">错误</div><pre class="code-box">${esc(it.errorText)}</pre></div>` : ''}
            </div>
          ` : ''}
        </div>
      `;
    }

    if (it.type === 'file') {
      const chips = (it.files || []).map((f) =>
        `<button class="file-chip" data-open-file="${esc(f.path)}" data-run-id="${esc(run?.runId || '')}">${esc(f.path)}</button>`
      ).join('');
      return `
        <div class="alert-row">
          <span class="tag tag-file">变更</span>
          <div style="display:flex;flex-wrap:wrap;gap:5px;align-items:center;flex:1">${chips || esc(it.text)}</div>
          <span class="tool-time">${formatDuration(it.elapsedMs)}</span>
        </div>
      `;
    }

    if (it.type === 'message') {
      const defaultExpanded = state.surface !== 'inline';
      const expanded = state.manualExpanded.has(it.key)
        ? state.manualExpanded.get(it.key)
        : defaultExpanded;
      if (state.surface === 'inline') {
        return `
          <div class="msg-card ${expanded ? 'is-open' : ''}">
            <button class="step-header" data-toggle-key="${esc(it.key)}">
              <span class="chev">${expanded ? 'v' : '>'}</span>
              <span class="tag tag-msg">回复</span>
              <span class="step-preview">${expanded ? '' : esc(it.summary)}</span>
              <span class="tool-time">${formatDuration(it.elapsedMs)}</span>
            </button>
            ${expanded ? `<div class="msg-body">${renderMarkdown(it.text)}</div>` : ''}
          </div>
        `;
      }
      return `
        <div class="msg-card is-open">
          <div class="step-header" style="cursor:default">
            <span class="tag tag-msg">回复</span>
            <span style="flex:1"></span>
            <span class="tool-time">${formatDuration(it.elapsedMs)}</span>
          </div>
          <div class="msg-body full-open">${renderMarkdown(it.text)}</div>
        </div>
      `;
    }

    const cls = it.kind === 'error' ? 'error' : (it.kind === 'stderr' || it.kind === 'abort') ? 'warn' : '';
    const info = kindTagInfo(it.kind);
    return `
      <div class="alert-row ${cls}">
        <span class="tag ${info.cls}">${esc(info.label)}</span>
        <div style="flex:1;min-width:0;word-break:break-word">${esc(it.text)}</div>
        <span class="tool-time">${formatDuration(it.elapsedMs)}</span>
      </div>
    `;
  }

  function renderTimelineHtml(run, events) {
    if (!events || events.length === 0) {
      return `<div class="empty">${run?.status === 'running' ? '<span class="spinner"></span><span>等待 Agent 输出事件流...</span>' : '<span>暂无事件记录</span>'}</div>`;
    }
    const built = buildTimelineItems(events, run?.status);
    const { items } = built;
    const ctx = { run, ...built };

    const maxCompact = 8;
    if (state.surface === 'inline' && !state.showAllSteps && items.length > maxCompact) {
      if (run?.status === 'running') {
        const hidden = items.length - 6;
        const tail = items.slice(-6).map((it, i) => renderSingleItem(it, items.length - 6 + i, ctx)).join('');
        return `<button class="fold-btn" data-toggle-all-steps="1"><span class="chev">&gt;</span><span>展开前面 ${hidden} 个步骤</span></button>${tail}`;
      }
      const headCount = 2;
      const tailCount = 5;
      const hidden = items.length - headCount - tailCount;
      const head = items.slice(0, headCount).map((it, i) => renderSingleItem(it, i, ctx)).join('');
      const tail = items.slice(-tailCount).map((it, i) => renderSingleItem(it, items.length - tailCount + i, ctx)).join('');
      return `${head}<button class="fold-btn" data-toggle-all-steps="1"><span class="chev">&gt;</span><span>展开中间 ${hidden} 个步骤（共 ${items.length} 步）</span></button>${tail}`;
    }

    const collapseBtn = state.surface === 'inline' && state.showAllSteps && items.length > maxCompact
      ? `<button class="fold-btn" data-toggle-all-steps="0"><span class="chev">v</span><span>收起为精简流程（共 ${items.length} 步）</span></button>`
      : '';
    return collapseBtn + items.map((it, idx) => renderSingleItem(it, idx, ctx)).join('');
  }

  function renderDiffHtml(diffData) {
    if (diffData === undefined) {
      return '<div class="empty"><span class="spinner"></span><span>正在加载代码 Diff...</span></div>';
    }
    if (!diffData || !diffData.diff || !diffData.diff.trim()) {
      return '<div class="empty">暂无代码 Diff（可能尚未产生文件修改或非 Git 仓库）</div>';
    }
    const lines = diffData.diff.split(/\r?\n/);
    const html = lines.map((line) => {
      let cls = '';
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) cls = 'file';
      else if (line.startsWith('@@')) cls = 'hunk';
      else if (line.startsWith('+')) cls = 'add';
      else if (line.startsWith('-')) cls = 'del';
      return `<div class="diff-line ${cls}">${esc(line)}</div>`;
    }).join('');
    return `<div class="diff-view">${html}</div>`;
  }

  function renderSidebar() {
    const el = document.getElementById('sidebar');
    if (!el || state.surface === 'inline') return;

    const batchRunIds = new Set();
    for (const b of state.batches) {
      for (const t of b.tasks || []) {
        if (t.runId) batchRunIds.add(t.runId);
      }
    }
    const standaloneRuns = state.runs.filter((r) => !r.batchId && !batchRunIds.has(r.runId));

    let html = '';
    if (state.batches.length > 0) {
      html += '<div class="section-title">并行批次 (Batches)</div>';
      for (const b of state.batches) {
        const isSelBatch = state.selectedType === 'batch' && state.selectedBatchId === b.batchId;
        const doneCount = (b.tasks || []).filter((t) => t.status === 'completed').length;
        html += `
          <button class="nav-item ${isSelBatch ? 'selected' : ''}" data-select-batch="${esc(b.batchId)}">
            <div class="nav-row">
              <span class="nav-title"><span class="dot ${esc(b.status)}"></span>${esc(b.batchId)}</span>
              <span class="nav-meta">${doneCount}/${(b.tasks || []).length}</span>
            </div>
            <div class="nav-sub">${esc(statusLabel(b.status))} · ${formatDuration(b.durationMs)}</div>
          </button>
        `;
        if (isSelBatch && Array.isArray(b.tasks)) {
          html += '<div class="subtask-list">';
          for (const t of b.tasks) {
            const isSelTask = t.runId && state.selectedRunId === t.runId;
            html += `
              <button class="nav-item ${isSelTask ? 'selected' : ''}" data-select-batch-task="${esc(b.batchId)}" data-run-id="${esc(t.runId || '')}">
                <div class="nav-row">
                  <span class="nav-title"><span class="dot ${esc(t.status)}"></span>${esc(t.taskId)} / ${esc(t.agentId)}</span>
                  <span class="nav-meta">${formatDuration(t.durationMs)}</span>
                </div>
                ${t.lastStepText ? `<div class="nav-sub">${esc(t.lastStepText)}</div>` : ''}
              </button>
            `;
          }
          html += '</div>';
        }
      }
    }

    html += '<div class="section-title">单任务运行 (Runs)</div>';
    if (standaloneRuns.length === 0 && state.batches.length === 0) {
      html += '<div class="empty" style="padding:20px 10px">尚无委派记录</div>';
    } else {
      for (const r of standaloneRuns) {
        const isSel = state.selectedType === 'run' && state.selectedRunId === r.runId;
        const fileCount = (r.changedFiles?.length || 0) + (r.newUntrackedFiles?.length || 0);
        html += `
          <button class="nav-item ${isSel ? 'selected' : ''}" data-select-run="${esc(r.runId)}">
            <div class="nav-row">
              <span class="nav-title"><span class="dot ${esc(r.status)}"></span>${esc(r.agentId)} #${r.round}</span>
              <span class="nav-meta">${formatDuration(r.durationMs)}</span>
            </div>
            <div class="nav-sub">${esc(r.lastStepText || r.promptPreview || r.runId)}${fileCount ? ` · ${fileCount} 文件` : ''}</div>
          </button>
        `;
      }
    }
    el.innerHTML = html;
  }

  function renderContent() {
    const el = document.getElementById('content');
    if (!el) return;

    if (!state.hydrated) {
      el.innerHTML = '<div class="empty"><span class="spinner"></span><span>正在加载执行轨迹...</span></div>';
      return;
    }

    const btnLayout = document.getElementById('btnLayout');
    const activeBatch = state.selectedType === 'batch' ? getBatchById(state.selectedBatchId) : null;
    if (btnLayout) {
      if (activeBatch && state.surface !== 'inline') {
        btnLayout.style.display = 'inline-flex';
        btnLayout.className = `btn ${state.layout === 'swimlanes' ? 'active' : ''}`;
        btnLayout.textContent = state.layout === 'swimlanes' ? '切回主从视图' : '多列并行泳道';
      } else {
        btnLayout.style.display = 'none';
      }
    }

    if (activeBatch && state.layout === 'swimlanes' && state.surface !== 'inline') {
      const lanesHtml = (activeBatch.tasks || []).map((t) => {
        const run = t.runId ? getRunById(t.runId) : null;
        const evs = t.runId ? (state.eventsByRun.get(t.runId)?.events || []) : [];
        return `
          <div class="lane">
            <div class="lane-head">
              <div style="display:flex;align-items:center;gap:6px;min-width:0">
                <span class="dot ${esc(t.status)}"></span>
                <strong>${esc(t.taskId)}</strong>
                <span class="badge">${esc(t.agentId)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px">
                <span class="nav-meta">${formatDuration(t.durationMs)}</span>
                ${t.runId ? `<button class="btn" data-zoom-run="${esc(t.runId)}">详情</button>` : ''}
                ${t.status === 'running' && t.runId ? `<button class="btn danger" data-abort-run="${esc(t.runId)}">中止</button>` : ''}
              </div>
            </div>
            <div class="lane-body">${renderTimelineHtml(run || t, evs)}</div>
          </div>
        `;
      }).join('');

      el.innerHTML = `
        <div class="detail-header">
          <div class="detail-title-wrap">
            <div class="detail-title">
              <span class="dot ${esc(activeBatch.status)}"></span>
              <span>并行批次 ${esc(activeBatch.batchId)}</span>
              <span class="badge ${esc(activeBatch.status)}">${esc(statusLabel(activeBatch.status))}</span>
            </div>
            <div class="detail-sub">${esc(activeBatch.cwd || '')} · 并发 ${activeBatch.concurrency} · ${esc(activeBatch.isolation)}</div>
          </div>
          <div class="toolbar">
            ${activeBatch.status === 'running' ? `<button class="btn danger" data-abort-batch="${esc(activeBatch.batchId)}">中止全部</button>` : ''}
          </div>
        </div>
        <div class="swimlanes">${lanesHtml}</div>
      `;
      return;
    }

    let batchStripHtml = '';
    if (activeBatch) {
      const chips = (activeBatch.tasks || []).map((t) => {
        const sel = t.runId && t.runId === state.selectedRunId;
        return `
          <button class="task-chip ${sel ? 'selected' : ''}" data-select-batch-task="${esc(activeBatch.batchId)}" data-run-id="${esc(t.runId || '')}">
            <span class="dot ${esc(t.status)}"></span>
            <span>${esc(t.taskId)} (${esc(t.agentId)})</span>
            <span class="nav-meta">${formatDuration(t.durationMs)}</span>
          </button>
        `;
      }).join('');
      batchStripHtml = `<div class="batch-strip">${chips}</div>`;
    }

    const run = state.selectedRunId ? getRunById(state.selectedRunId) : null;
    if (!run) {
      const pendingId = state.pinnedBatchId || state.pinnedRunId;
      if (pendingId) {
        if (isWaitingForPinnedTarget()) {
          el.innerHTML = `
            ${batchStripHtml}
            <div class="detail-header">
              <div class="detail-title-wrap">
                <div class="detail-title">
                  <span class="dot running"></span>
                  <span>${esc(pendingId)}</span>
                  <span class="badge running">启动中</span>
                </div>
                <div class="detail-sub">等待后台委派任务写入状态...</div>
              </div>
            </div>
            <div class="empty"><span class="spinner"></span><span>等待任务 ${esc(pendingId)} 启动...</span></div>
          `;
        } else {
          el.innerHTML = `${batchStripHtml}<div class="empty"><span>未找到委派记录 ${esc(pendingId)}（可能尚未启动或已被清理）</span></div>`;
        }
        return;
      }
      el.innerHTML = `${batchStripHtml}<div class="empty"><span>选择一个委派任务以查看执行轨迹</span></div>`;
      return;
    }

    const evs = state.eventsByRun.get(run.runId)?.events || [];
    const { thinkCount, toolCount } = buildTimelineItems(evs, run.status);
    const statsParts = [];
    if (thinkCount) statsParts.push(`${thinkCount} 次思考`);
    if (toolCount) statsParts.push(`${toolCount} 次工具`);
    const statsText = statsParts.join(' · ');

    const cachedDiff = state.diffByRun.get(run.runId);
    const effectiveChanged = (run.changedFiles && run.changedFiles.length > 0)
      ? run.changedFiles
      : (cachedDiff?.changedFiles || []);
    const effectiveUntracked = (run.newUntrackedFiles && run.newUntrackedFiles.length > 0)
      ? run.newUntrackedFiles
      : (cachedDiff?.newUntrackedFiles || []);

    const allFiles = [
      ...effectiveChanged.map((f) => ({ path: f, isNew: false })),
      ...effectiveUntracked.map((f) => ({ path: f, isNew: true }))
    ];

    const filesBarHtml = allFiles.length > 0 ? `
      <div class="files-bar">
        <span style="font-size:11px;color:var(--text-3);font-weight:600">变更文件 (${allFiles.length}):</span>
        ${allFiles.map((f) =>
          `<button class="file-chip ${f.isNew ? 'new' : ''}" data-open-file="${esc(f.path)}" data-run-id="${esc(run.runId)}">${f.isNew ? '+' : 'M'} ${esc(f.path)}</button>`
        ).join('')}
      </div>
    ` : '';

    const prevScroll = el.querySelector('.timeline-scroll');
    const prevRunAttr = prevScroll ? prevScroll.getAttribute('data-run-id') : null;
    const sameRun = prevRunAttr === run.runId;
    const prevScrollTop = prevScroll ? prevScroll.scrollTop : 0;
    const wasNearBottom = !prevScroll || (prevScroll.scrollHeight - prevScroll.scrollTop - prevScroll.clientHeight < 64);

    const btnStyle = state.surface === 'inline' ? 'btn ghost' : 'btn';

    el.innerHTML = `
      ${batchStripHtml}
      <div class="detail-header">
        <div class="detail-title-wrap">
          <div class="detail-title">
            <span class="dot ${esc(run.status)}"></span>
            <span>${esc(run.taskId ? `${run.taskId} · ${run.agentId}` : run.agentId)}</span>
            <span class="badge ${esc(run.status)}">${esc(statusLabel(run.status))}</span>
            <span class="detail-stats"><span data-live-timer-run="${esc(run.runId)}">${formatDuration(run.durationMs)}</span>${statsText ? ` · ${esc(statsText)}` : ''}</span>
          </div>
          <div class="detail-sub" title="${esc(run.execCwd || run.cwd || '')}">${esc(run.execCwd || run.cwd || '')} · ${esc(run.isolation || 'workspace')}</div>
        </div>
        <div class="toolbar">
          <button class="${btnStyle} ${state.tab === 'timeline' ? 'active' : ''}" data-tab="timeline">执行流</button>
          <button class="${btnStyle} ${state.tab === 'diff' ? 'active' : ''}" data-tab="diff">Diff${allFiles.length ? ` (${allFiles.length})` : ''}</button>
          ${run.status === 'running' ? `<button class="btn danger" data-abort-run="${esc(run.runId)}">中止</button>` : ''}
        </div>
      </div>
      ${state.tab === 'diff'
        ? renderDiffHtml(state.diffByRun.get(run.runId))
        : `<div class="timeline-scroll" id="timelineScroll" data-run-id="${esc(run.runId)}">${renderTimelineHtml(run, evs)}</div>`
      }
      ${filesBarHtml}
    `;

    if (state.surface !== 'inline' && state.tab === 'timeline') {
      const nextScroll = document.getElementById('timelineScroll');
      if (nextScroll) {
        if (run.status === 'running' && (!sameRun || wasNearBottom)) {
          nextScroll.scrollTop = nextScroll.scrollHeight;
        } else if (sameRun) {
          nextScroll.scrollTop = prevScrollTop;
        } else {
          nextScroll.scrollTop = 0;
        }
      }
    }
  }

  function computeContentSignature() {
    const visibleIds = getVisibleRunIds();
    const run = state.selectedRunId ? getRunById(state.selectedRunId) : null;
    const batch = state.selectedBatchId ? getBatchById(state.selectedBatchId) : null;
    return JSON.stringify({
      hydrated: state.hydrated,
      surface: state.surface,
      selectedType: state.selectedType,
      selectedBatchId: state.selectedBatchId,
      selectedRunId: state.selectedRunId,
      pinnedBatchId: state.pinnedBatchId,
      pinnedRunId: state.pinnedRunId,
      waitingPinned: isWaitingForPinnedTarget(),
      layout: state.layout,
      tab: state.tab,
      showAllSteps: state.showAllSteps,
      runStatus: run?.status,
      runRound: run?.round,
      runFiles: (run?.changedFiles?.length || 0) + (run?.newUntrackedFiles?.length || 0),
      batchStatus: batch?.status,
      batchTasks: (batch?.tasks || []).map((t) => [t.taskId, t.runId, t.status]),
      events: visibleIds.map((id) => [id, state.eventsByRun.get(id)?.lastSeq || 0, state.eventsByRun.get(id)?.events?.length || 0]),
      diffSig: state.selectedRunId && state.diffByRun.has(state.selectedRunId)
        ? `${state.diffByRun.get(state.selectedRunId)?.diff?.length || 0}:${state.diffByRun.get(state.selectedRunId)?.live ? 1 : 0}:${state.diffByRun.get(state.selectedRunId)?.changedFiles?.length || 0}`
        : 'unloaded',
      expanded: Array.from(state.manualExpanded.entries())
    });
  }

  function renderAll(force = false) {
    const contentSig = computeContentSignature();
    if (!force && contentSig === lastContentSig) return;
    lastContentSig = contentSig;
    renderSidebar();
    renderContent();
  }

  async function ensureRunEventsLoaded(runId) {
    if (!runId) return;
    const run = getRunById(runId);
    let cache = state.eventsByRun.get(runId) || { events: [], lastSeq: 0 };
    if (run && isTerminalStatus(run.status) && cache.events.length > 0 && cache.lastSeq >= (run.eventCount || 0)) {
      return;
    }
    try {
      let hasMore = true;
      let pages = 0;
      while (hasMore && pages < 12) {
        pages += 1;
        cache = state.eventsByRun.get(runId) || { events: [], lastSeq: 0 };
        const res = await transport.getRunEvents(runId, cache.lastSeq);
        if (res && Array.isArray(res.events) && res.events.length > 0) {
          mergeEvents(runId, res.events, res.lastSeq, { skipRender: Boolean(res.hasMore) });
        }
        hasMore = Boolean(res && res.hasMore);
      }
      renderAll(true);
    } catch {}
  }

  async function loadRunDiff(runId, { force = false } = {}) {
    if (!runId || !getRunById(runId)) return;
    const run = getRunById(runId);
    const cached = state.diffByRun.get(runId);
    const lastFetched = state.diffFetchedAt.get(runId) || 0;
    const needsFinalRefresh = Boolean(cached && cached.live && run && isTerminalStatus(run.status));
    if (!force && !needsFinalRefresh && cached && (Date.now() - lastFetched < 2500)) {
      return;
    }
    try {
      state.diffFetchedAt.set(runId, Date.now());
      const res = await transport.getRunDiff(runId);
      if (res) {
        state.diffByRun.set(runId, res);
        renderAll(true);
      }
    } catch {}
  }

  function mergeEvents(runId, newEvents, lastSeq, { skipRender = false } = {}) {
    const cache = state.eventsByRun.get(runId) || { events: [], lastSeq: 0 };
    const seen = new Set(cache.events.map((e) => e.seq));
    let changed = false;
    for (const ev of newEvents) {
      if (!seen.has(ev.seq)) {
        cache.events.push(ev);
        seen.add(ev.seq);
        changed = true;
      }
    }
    if (changed) cache.events.sort((a, b) => a.seq - b.seq);
    if (typeof lastSeq === 'number' && lastSeq > cache.lastSeq) cache.lastSeq = lastSeq;
    state.eventsByRun.set(runId, cache);
    if (changed && !skipRender) renderAll(true);
  }

  function pickDefaultSelection() {
    if (state.pinnedBatchId) {
      state.selectedType = 'batch';
      state.selectedBatchId = state.pinnedBatchId;
      const b = getBatchById(state.pinnedBatchId);
      if (b) {
        if (!state.selectedRunId || !b.tasks.some((t) => t.runId === state.selectedRunId)) {
          const runningTask = b.tasks.find((t) => t.status === 'running' && t.runId);
          const anyTask = b.tasks.find((t) => t.runId);
          state.selectedRunId = runningTask?.runId || anyTask?.runId || null;
        }
      }
      return;
    }
    if (state.pinnedRunId) {
      state.selectedType = 'run';
      state.selectedBatchId = null;
      state.selectedRunId = state.pinnedRunId;
      return;
    }

    if (state.selectedType === 'batch' && state.selectedBatchId) {
      const b = getBatchById(state.selectedBatchId);
      if (b) {
        if (!state.selectedRunId || !b.tasks.some((t) => t.runId === state.selectedRunId)) {
          const runningTask = b.tasks.find((t) => t.status === 'running' && t.runId);
          const anyTask = b.tasks.find((t) => t.runId);
          state.selectedRunId = runningTask?.runId || anyTask?.runId || null;
        }
        return;
      }
    }
    if (state.selectedRunId && getRunById(state.selectedRunId)) return;

    const runningBatch = state.batches.find((b) => b.status === 'running');
    if (runningBatch) {
      state.selectedType = 'batch';
      state.selectedBatchId = runningBatch.batchId;
      state.selectedRunId = runningBatch.tasks.find((t) => t.runId)?.runId || null;
      return;
    }
    const runningRun = state.runs.find((r) => r.status === 'running');
    if (runningRun) {
      state.selectedType = 'run';
      state.selectedBatchId = null;
      state.selectedRunId = runningRun.runId;
      return;
    }
    if (state.batches.length > 0 && (!state.runs.length || Date.parse(state.batches[0].updatedAt || 0) >= Date.parse(state.runs[0].updatedAt || 0))) {
      state.selectedType = 'batch';
      state.selectedBatchId = state.batches[0].batchId;
      state.selectedRunId = state.batches[0].tasks.find((t) => t.runId)?.runId || null;
    } else if (state.runs.length > 0) {
      state.selectedType = 'run';
      state.selectedBatchId = null;
      state.selectedRunId = state.runs[0].runId;
    }
  }

  async function syncVisibleRuns() {
    for (const rid of getVisibleRunIds()) {
      if (!getRunById(rid)) continue;
      await ensureRunEventsLoaded(rid);
    }
    if (state.tab === 'diff' && state.selectedRunId && getRunById(state.selectedRunId)) {
      await loadRunDiff(state.selectedRunId);
    }
  }

  document.addEventListener('click', async (ev) => {
    const target = ev.target.closest('[data-toggle-key], [data-toggle-all-steps], [data-select-run], [data-select-batch], [data-select-batch-task], [data-zoom-run], [data-tab], [data-abort-run], [data-abort-batch], [data-open-file]');
    if (!target) return;

    if (target.hasAttribute('data-toggle-all-steps')) {
      state.showAllSteps = target.getAttribute('data-toggle-all-steps') === '1';
      renderAll(true);
      return;
    }

    if (target.hasAttribute('data-toggle-key')) {
      const key = target.getAttribute('data-toggle-key');
      const card = target.closest('.think-card, .tool-card, .msg-card');
      const currentlyOpen = Boolean(card && card.classList.contains('is-open'));
      state.manualExpanded.set(key, !currentlyOpen);
      renderAll(true);
      return;
    }

    if (target.hasAttribute('data-select-run')) {
      const rid = target.getAttribute('data-select-run');
      state.pinnedType = 'run';
      state.pinnedBatchId = null;
      state.pinnedRunId = rid;
      state.pinnedAt = Date.now();
      state.selectedType = 'run';
      state.selectedBatchId = null;
      state.selectedRunId = rid;
      state.tab = 'timeline';
      state.showAllSteps = false;
      renderAll(true);
      await syncVisibleRuns();
      transport.ensurePolling();
      return;
    }

    if (target.hasAttribute('data-select-batch')) {
      const bid = target.getAttribute('data-select-batch');
      state.pinnedType = 'batch';
      state.pinnedBatchId = bid;
      state.pinnedRunId = null;
      state.pinnedAt = Date.now();
      state.selectedType = 'batch';
      state.selectedBatchId = bid;
      const b = getBatchById(bid);
      state.selectedRunId = b?.tasks?.find((t) => t.runId)?.runId || null;
      state.tab = 'timeline';
      state.showAllSteps = false;
      renderAll(true);
      await syncVisibleRuns();
      transport.ensurePolling();
      return;
    }

    if (target.hasAttribute('data-select-batch-task')) {
      const bid = target.getAttribute('data-select-batch-task');
      const rid = target.getAttribute('data-run-id');
      state.pinnedType = 'batch';
      state.pinnedBatchId = bid;
      state.pinnedRunId = rid || null;
      state.pinnedAt = Date.now();
      state.selectedType = 'batch';
      state.selectedBatchId = bid;
      if (rid) state.selectedRunId = rid;
      state.layout = 'master';
      state.tab = 'timeline';
      state.showAllSteps = false;
      renderAll(true);
      await syncVisibleRuns();
      transport.ensurePolling();
      return;
    }

    if (target.hasAttribute('data-zoom-run')) {
      state.selectedRunId = target.getAttribute('data-zoom-run');
      state.layout = 'master';
      state.tab = 'timeline';
      renderAll(true);
      await syncVisibleRuns();
      return;
    }

    if (target.hasAttribute('data-tab')) {
      state.tab = target.getAttribute('data-tab');
      renderAll(true);
      if (state.tab === 'diff' && state.selectedRunId) {
        await loadRunDiff(state.selectedRunId, { force: true });
      }
      return;
    }

    if (target.hasAttribute('data-abort-run')) {
      const rid = target.getAttribute('data-abort-run');
      target.disabled = true;
      target.textContent = '中止中...';
      await transport.abortRun(rid);
      return;
    }

    if (target.hasAttribute('data-abort-batch')) {
      const bid = target.getAttribute('data-abort-batch');
      target.disabled = true;
      target.textContent = '中止中...';
      await transport.abortBatch(bid);
      return;
    }

    if (target.hasAttribute('data-open-file')) {
      const relPath = target.getAttribute('data-open-file');
      const rid = target.getAttribute('data-run-id') || state.selectedRunId;
      const run = getRunById(rid);
      if (transport.openFile && run && (run.execCwd || run.cwd)) {
        const base = (run.execCwd || run.cwd).replace(/[\\/]+$/, '');
        const sep = base.includes('\\') ? '\\' : '/';
        const abs = relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath)
          ? relPath
          : `${base}${sep}${relPath.replace(/[\\/]/g, sep)}`;
        const ok = await transport.openFile(abs);
        if (ok) return;
      }
      state.tab = 'diff';
      renderAll(true);
      if (rid) await loadRunDiff(rid, { force: true });
    }
  });

  document.getElementById('btnLayout')?.addEventListener('click', async () => {
    state.layout = state.layout === 'swimlanes' ? 'master' : 'swimlanes';
    renderAll(true);
    await syncVisibleRuns();
  });

  document.getElementById('btnRefresh')?.addEventListener('click', async () => {
    try {
      const ov = await transport.getOverview();
      if (ov) {
        state.hydrated = true;
        state.runs = ov.runs || [];
        state.batches = ov.batches || [];
        pickDefaultSelection();
        renderAll(true);
        await syncVisibleRuns();
        transport.ensurePolling();
      }
    } catch {}
  });

  setInterval(() => {
    for (const r of state.runs) {
      if (r.status === 'running' && r.startedAt) {
        r.durationMs = Math.max(0, Date.now() - Date.parse(r.startedAt));
        const formatted = formatDuration(r.durationMs);
        document.querySelectorAll(`[data-live-timer-run="${CSS.escape(r.runId)}"]`).forEach((node) => {
          node.textContent = formatted;
        });
      }
    }
  }, 1000);

  transport.connect({
    onOverview(data) {
      state.hydrated = true;
      const nextRuns = data.runs || [];
      const nextBatches = data.batches || [];
      const sig = JSON.stringify({
        r: nextRuns.map((r) => [r.runId, r.status, r.round, r.eventCount, r.changedFiles?.length || 0, r.newUntrackedFiles?.length || 0, r.lastStepText]),
        b: nextBatches.map((b) => [b.batchId, b.status, (b.tasks || []).map((t) => [t.taskId, t.runId, t.status])])
      });
      state.runs = nextRuns;
      state.batches = nextBatches;
      pickDefaultSelection();
      if (sig !== lastOverviewSig) {
        lastOverviewSig = sig;
        renderAll(true);
      }
      syncVisibleRuns();
    },
    onEvents(payload) {
      if (payload && payload.runId && Array.isArray(payload.events)) {
        mergeEvents(payload.runId, payload.events, payload.lastSeq);
      }
    },
    onFocus(focus, { skipRender = false } = {}) {
      if (!focus) return;
      if (focus.batchId) {
        state.pinnedType = 'batch';
        state.pinnedBatchId = focus.batchId;
        state.pinnedRunId = focus.runId || null;
        state.pinnedAt = Date.now();
        state.selectedType = 'batch';
        state.selectedBatchId = focus.batchId;
        const b = getBatchById(focus.batchId);
        state.selectedRunId = focus.runId || b?.tasks?.find((t) => t.runId)?.runId || null;
        state.tab = 'timeline';
      } else if (focus.runId) {
        state.pinnedType = 'run';
        state.pinnedBatchId = null;
        state.pinnedRunId = focus.runId;
        state.pinnedAt = Date.now();
        state.selectedType = 'run';
        state.selectedBatchId = null;
        state.selectedRunId = focus.runId;
        state.tab = 'timeline';
      }
      if (!skipRender) {
        renderAll(true);
        syncVisibleRuns();
      }
    }
  });
})();
