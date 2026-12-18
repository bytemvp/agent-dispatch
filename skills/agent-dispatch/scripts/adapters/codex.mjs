import {
  extractTextContent,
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
      args.push('-s', 'workspace-write');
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
      out.push({ kind: 'start', icon: '🚀', text: `会话已启动${ev.thread_id ? ` (${ev.thread_id})` : ''}` });
    } else if (ev.type === 'item.started' && ev.item) {
      const item = ev.item;
      if (item.type === 'command_execution' && item.command) {
        out.push({ kind: 'command', icon: '🔧', text: `执行命令: ${summarizeInline(item.command, 120)}` });
      } else if ((item.type === 'mcp_tool_call' || item.type === 'tool_call') && (item.name || item.tool)) {
        const hint = summarizeToolInput(item.arguments || item.input);
        out.push({ kind: 'tool', icon: '🔧', text: `调用工具 ${item.name || item.tool}${hint ? `: ${hint}` : ''}` });
      }
    } else if (ev.type === 'item.completed' && ev.item) {
      const item = ev.item;
      if (item.type === 'reasoning') {
        const text = summarizeInline(item.text || extractTextContent(item), 140);
        if (text) out.push({ kind: 'thinking', icon: '💭', text });
      } else if (item.type === 'command_execution' && item.command) {
        const code = typeof item.exit_code === 'number' ? item.exit_code : 0;
        out.push({
          kind: code === 0 ? 'command' : 'error',
          icon: code === 0 ? '✅' : '❌',
          text: `命令${code === 0 ? '完成' : '失败'} (exit ${code}): ${summarizeInline(item.command, 100)}`
        });
      } else if (item.type === 'file_change') {
        const changes = Array.isArray(item.changes)
          ? item.changes.map((c) => `${c.kind ? `${c.kind} ` : ''}${c.path || ''}`.trim()).filter(Boolean)
          : (item.path ? [item.path] : []);
        out.push({
          kind: 'file',
          icon: '✏️',
          text: `文件变更: ${summarizeInline(changes.join(', ') || '已更新文件', 120)}`
        });
      } else if (item.type === 'agent_message') {
        const text = summarizeInline(item.text || extractTextContent(item), 140);
        if (text) out.push({ kind: 'message', icon: '💬', text });
      }
    } else if (ev.type === 'turn.failed' || ev.type === 'error') {
      const msg = summarizeInline(ev.message || ev.error?.message || JSON.stringify(ev), 140);
      if (msg) out.push({ kind: 'error', icon: '❌', text: msg });
    }
    return out;
  }
};
