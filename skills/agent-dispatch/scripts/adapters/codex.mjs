import {
  extractFullText,
  extractTextContent,
  formatDetail,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

export const codexAdapter = {
  id: 'codex',
  label: 'codex',
  command: 'codex',
  description: 'OpenAI Codex CLI (codex exec with workspace-write sandbox and thread resume)',
  supportsResume: true,

  buildInvocation({
    agentEntry,
    promptText,
    lastMessageFile,
    permissionMode = 'workspace-write',
    isResume = false,
    sessionId = null
  }) {
    const profile = agentEntry.profile || {};
    const model = profile.model || null;
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];
    const effectivePerm = profile.permissionMode || permissionMode || 'workspace-write';

    if (isResume && sessionId) {
      const args = ['exec', 'resume'];
      if (effectivePerm === 'danger-full-access') {
        args.push('--dangerously-bypass-approvals-and-sandbox');
      } else {
        args.push('-c', 'approval_policy=never');
      }
      args.push('--json', '-o', lastMessageFile, '--skip-git-repo-check');
      if (model) args.push('-m', model);
      if (extraArgs.length) args.push(...extraArgs);
      args.push(sessionId, '-');
      return {
        args,
        stdinText: promptText,
        sessionId,
        usesLastMessageFile: true
      };
    }

    const args = ['exec'];
    if (effectivePerm === 'danger-full-access') {
      args.push('--dangerously-bypass-approvals-and-sandbox');
    } else {
      args.push('-s', 'workspace-write', '-c', 'approval_policy=never');
    }
    args.push('--json', '-o', lastMessageFile, '--skip-git-repo-check');
    if (model) args.push('-m', model);
    if (extraArgs.length) args.push(...extraArgs);
    args.push('-');
    return {
      args,
      stdinText: promptText,
      sessionId: null,
      usesLastMessageFile: true
    };
  },

  parseAdapterOutput({ raw, initialSessionId, lastMessage: initialLastMessage }) {
    let sessionId = initialSessionId || null;
    let lastMessage = initialLastMessage || '';
    const events = parseJsonLines(raw);
    for (const ev of events) {
      if (ev.thread_id || ev.session_id) {
        sessionId = ev.thread_id || ev.session_id;
      }
      if (!lastMessage && ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
        const text = extractTextContent(ev.item.text || ev.item);
        if (text) lastMessage = text;
      }
    }
    return { sessionId, lastMessage };
  },

  extractLiveEvents(ev) {
    const out = [];
    if (ev.type === 'thread.started') {
      out.push({ kind: 'start', phase: 'instant', icon: '🚀', text: `会话已启动${ev.thread_id ? ` (${ev.thread_id})` : ''}` });
    } else if (ev.type === 'item.started' && ev.item) {
      const item = ev.item;
      const callId = item.id || null;
      if (item.type === 'command_execution' && item.command) {
        out.push({
          kind: 'command',
          phase: 'start',
          callId,
          toolName: 'shell',
          toolInput: formatDetail(item.command),
          icon: '🔧',
          text: `执行命令: ${summarizeInline(item.command, 120)}`
        });
      } else if ((item.type === 'mcp_tool_call' || item.type === 'tool_call') && (item.name || item.tool)) {
        const toolName = item.name || item.tool;
        const rawInput = item.arguments || item.input;
        const hint = summarizeToolInput(rawInput);
        out.push({
          kind: 'tool',
          phase: 'start',
          callId,
          toolName,
          toolInput: formatDetail(rawInput),
          icon: '🔧',
          text: `调用工具 ${toolName}${hint ? `: ${hint}` : ''}`
        });
      }
    } else if (ev.type === 'item.completed' && ev.item) {
      const item = ev.item;
      const callId = item.id || null;
      if (item.type === 'reasoning') {
        const fullText = extractFullText(item.text || item);
        const text = summarizeInline(fullText, 140);
        if (text) out.push({ kind: 'thinking', phase: 'end', callId, icon: '💭', text, fullText });
      } else if (item.type === 'command_execution' && item.command) {
        const code = typeof item.exit_code === 'number' ? item.exit_code : 0;
        const output = formatDetail(item.aggregated_output ?? item.output ?? item.stdout ?? item.stderr);
        out.push({
          kind: code === 0 ? 'command' : 'error',
          phase: 'end',
          callId,
          toolName: 'shell',
          toolInput: formatDetail(item.command),
          toolOutput: output,
          exitCode: code,
          isError: code !== 0,
          icon: code === 0 ? '✅' : '❌',
          text: `命令${code === 0 ? '完成' : '失败'} (exit ${code}): ${summarizeInline(item.command, 100)}`
        });
      } else if ((item.type === 'mcp_tool_call' || item.type === 'tool_call') && (item.name || item.tool)) {
        const toolName = item.name || item.tool;
        const isError = Boolean(item.error || item.status === 'failed');
        const output = formatDetail(item.error || item.result || item.output);
        out.push({
          kind: isError ? 'error' : 'tool',
          phase: 'end',
          callId,
          toolName,
          toolInput: formatDetail(item.arguments || item.input),
          toolOutput: output,
          isError,
          quietStderr: !isError,
          icon: isError ? '❌' : '✅',
          text: `工具${isError ? '失败' : '完成'} ${toolName}`
        });
      } else if (item.type === 'file_change') {
        const files = Array.isArray(item.changes)
          ? item.changes.map((c) => ({ kind: c.kind || 'update', path: c.path || '' })).filter((c) => c.path)
          : (item.path ? [{ kind: 'update', path: item.path }] : []);
        const changes = files.map((c) => `${c.kind ? `${c.kind} ` : ''}${c.path}`.trim());
        out.push({
          kind: 'file',
          phase: 'end',
          callId,
          files,
          icon: '✏️',
          text: `文件变更: ${summarizeInline(changes.join(', ') || '已更新文件', 120)}`
        });
      } else if (item.type === 'agent_message') {
        const fullText = extractFullText(item.text || item);
        const text = summarizeInline(fullText, 140);
        if (text) out.push({ kind: 'message', phase: 'end', callId, icon: '💬', text, fullText });
      }
    } else if (ev.type === 'turn.failed' || ev.type === 'error') {
      const fullText = formatDetail(ev.message || ev.error?.message || ev);
      const msg = summarizeInline(fullText, 140);
      if (msg) out.push({ kind: 'error', phase: 'instant', isError: true, icon: '❌', text: msg, fullText });
    }
    return out;
  }
};
