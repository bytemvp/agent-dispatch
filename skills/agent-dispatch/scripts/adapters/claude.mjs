import {
  extractFullText,
  extractTextContent,
  formatDetail,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

export function parseJsonOrLines(raw) {
  try {
    const single = JSON.parse(raw);
    if (single && typeof single === 'object') {
      return Array.isArray(single) ? single : [single];
    }
  } catch {
    // Fall back to JSONL stream
  }
  return parseJsonLines(raw);
}

export function parseClaudeStreamOutput({ raw, initialSessionId, lastMessage: initialLastMessage }) {
  let sessionId = initialSessionId || null;
  let lastMessage = initialLastMessage || '';
  const events = parseJsonOrLines(raw);

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    sessionId =
      ev.session_id ||
      ev.sessionId ||
      ev.conversation_id ||
      ev.conversationId ||
      sessionId;
    if (typeof ev.result === 'string' && ev.result.trim()) {
      lastMessage = ev.result.trim();
    } else if (ev.result && typeof ev.result === 'object' && typeof ev.result.response === 'string' && ev.result.response.trim()) {
      lastMessage = ev.result.response.trim();
    } else if (typeof ev.response === 'string' && ev.response.trim()) {
      lastMessage = ev.response.trim();
    } else if (ev.type === 'assistant' && ev.message) {
      const text = extractTextContent(ev.message).trim();
      if (text) lastMessage = text;
    } else if (!ev.type && !ev.event) {
      const text = extractTextContent(ev).trim();
      if (text) lastMessage = text;
    }
  }

  return { sessionId, lastMessage };
}

export function extractClaudeStreamLiveEvents(ev) {
  const out = [];
  if (ev.type === 'system' && ev.subtype === 'init') {
    const sid = ev.session_id || ev.sessionId || ev.conversation_id || ev.conversationId || '';
    out.push({ kind: 'start', phase: 'instant', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
  } else if (ev.type === 'assistant' && ev.message) {
    const content = ev.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'thinking') {
          const fullText = extractFullText(block.thinking || block.text);
          const t = summarizeInline(fullText, 140);
          if (t) out.push({ kind: 'thinking', phase: 'end', callId: block.id || null, icon: '💭', text: t, fullText });
        } else if (block?.type === 'tool_use') {
          const toolName = block.name || 'tool';
          const rawInput = block.input || block.args;
          const hint = summarizeToolInput(rawInput);
          out.push({
            kind: 'tool',
            phase: 'start',
            callId: block.id || null,
            toolName,
            toolInput: formatDetail(rawInput),
            icon: '🔧',
            text: `工具 ${toolName}${hint ? `: ${hint}` : ''}`
          });
        } else if (block?.type === 'text') {
          const fullText = extractFullText(block.text);
          const t = summarizeInline(fullText, 140);
          if (t) out.push({ kind: 'message', phase: 'end', icon: '💬', text: t, fullText });
        }
      }
    } else {
      const fullText = extractFullText(ev.message);
      const t = summarizeInline(fullText, 140);
      if (t) out.push({ kind: 'message', phase: 'end', icon: '💬', text: t, fullText });
    }
  } else if (ev.type === 'user' && Array.isArray(ev.message?.content)) {
    for (const block of ev.message.content) {
      if (block?.type === 'tool_result') {
        const isError = Boolean(block.is_error || block.isError);
        const output = formatDetail(extractTextContent(block.content) || block.content);
        const msg = summarizeInline(output, 120);
        out.push({
          kind: isError ? 'error' : 'tool',
          phase: 'end',
          callId: block.tool_use_id || block.id || null,
          toolOutput: output,
          isError,
          quietStderr: !isError,
          icon: isError ? '❌' : '✅',
          text: isError ? `工具报错${msg ? `: ${msg}` : ''}` : `工具完成${msg ? `: ${msg}` : ''}`
        });
      }
    }
  } else if (ev.type === 'tool_use' || ev.type === 'tool_call' || ev.type === 'tool_execution_start') {
    const name = ev.name || ev.tool_name || ev.toolName || 'tool';
    const rawInput = ev.input || ev.args || ev.arguments;
    const hint = summarizeToolInput(rawInput);
    out.push({
      kind: 'tool',
      phase: 'start',
      callId: ev.id || ev.tool_use_id || ev.call_id || null,
      toolName: name,
      toolInput: formatDetail(rawInput),
      icon: '🔧',
      text: `工具 ${name}${hint ? `: ${hint}` : ''}`
    });
  } else if (ev.type === 'tool_result') {
    const isError = Boolean(ev.is_error || ev.isError);
    const output = formatDetail(extractTextContent(ev.content || ev.error || ev.result) || ev.content || ev.result);
    const msg = summarizeInline(output, 120);
    out.push({
      kind: isError ? 'error' : 'tool',
      phase: 'end',
      callId: ev.tool_use_id || ev.call_id || ev.id || null,
      toolName: ev.name || ev.tool_name || null,
      toolOutput: output,
      isError,
      quietStderr: !isError,
      icon: isError ? '❌' : '✅',
      text: isError ? `工具报错${msg ? `: ${msg}` : ''}` : `工具完成${msg ? `: ${msg}` : ''}`
    });
  } else if (ev.type === 'thinking' || ev.type === 'reasoning') {
    const fullText = extractFullText(ev.thinking || ev.text || ev.content);
    const t = summarizeInline(fullText, 140);
    if (t) out.push({ kind: 'thinking', phase: 'end', icon: '💭', text: t, fullText });
  } else if (ev.type === 'result') {
    const fullText = extractFullText(ev.result || ev.response || ev);
    const summary = summarizeInline(fullText, 140);
    if (ev.is_error || ev.isError) {
      out.push({ kind: 'error', phase: 'end', isError: true, icon: '❌', text: `执行失败${summary ? `: ${summary}` : ''}`, fullText });
    } else if (summary) {
      out.push({ kind: 'message', phase: 'end', icon: '💬', text: summary, fullText });
    }
  }
  return out;
}

export const claudeAdapter = {
  id: 'claude',
  label: 'claude',
  command: 'claude',
  description: 'Claude Code CLI (-p headless mode with session resume)',
  supportsResume: true,

  buildInvocation({
    agentEntry,
    promptText,
    permissionMode = 'workspace-write',
    isResume = false,
    sessionId = null
  }) {
    const profile = agentEntry.profile || {};
    const model = profile.model || null;
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];
    const effectivePerm = profile.permissionMode || permissionMode || 'workspace-write';

    const permFlags = effectivePerm === 'danger-full-access'
      ? ['--dangerously-skip-permissions']
      : ['--permission-mode', 'acceptEdits'];
    const args = ['-p'];
    if (isResume && sessionId) {
      args.push('--resume', sessionId);
    }
    args.push('--output-format', 'stream-json', '--verbose', ...permFlags);
    if (model) args.push('--model', model);
    if (extraArgs.length) args.push(...extraArgs);
    return {
      args,
      stdinText: promptText,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  },

  parseAdapterOutput: parseClaudeStreamOutput,
  extractLiveEvents: extractClaudeStreamLiveEvents
};
