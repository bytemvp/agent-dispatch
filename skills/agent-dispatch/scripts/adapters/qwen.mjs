import {
  buildPromptArg,
  extractFullText,
  extractTextContent,
  formatDetail,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

function extractQwenEventText(value) {
  return extractTextContent(value).trim();
}

function extractQwenResultText(ev) {
  if (typeof ev.result === 'string') return ev.result.trim();
  if (ev.result && typeof ev.result === 'object' && typeof ev.result.response === 'string') {
    return ev.result.response.trim();
  }
  if (typeof ev.response === 'string') return ev.response.trim();
  if (typeof ev.payload?.response === 'string') return ev.payload.response.trim();
  return '';
}

export const qwenAdapter = {
  id: 'qwen',
  label: 'qwen',
  command: 'qwen',
  description: 'Qwen Code CLI (-p stream-json headless mode with session resume)',
  supportsResume: true,

  buildInvocation({
    agentEntry,
    promptText,
    promptFile,
    permissionMode = 'workspace-write',
    isResume = false,
    sessionId = null
  }) {
    const profile = agentEntry.profile || {};
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];
    const effectivePerm = profile.permissionMode || permissionMode || 'workspace-write';

    const permFlags = effectivePerm === 'danger-full-access'
      ? ['--yolo']
      : ['--approval-mode', 'auto-edit'];
    const args = ['--output-format', 'stream-json', ...permFlags];
    if (isResume && sessionId) {
      args.push('--resume', sessionId);
    }
    if (profile.model) args.push('-m', profile.model);
    if (extraArgs.length) args.push(...extraArgs);
    const qwenPrompt = buildPromptArg(promptText, promptFile);
    args.push('-p', qwenPrompt);
    return {
      args,
      stdinText: null,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  },

  parseAdapterOutput({ raw, initialSessionId, lastMessage: initialLastMessage }) {
    let sessionId = initialSessionId || null;
    let lastMessage = initialLastMessage || '';
    let events = [];
    try {
      const single = JSON.parse(raw);
      if (single && typeof single === 'object') {
        events = Array.isArray(single) ? single : [single];
      }
    } catch {
      events = parseJsonLines(raw);
    }

    const deltaChunks = [];
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      sessionId = ev.session_id || ev.sessionId || ev.payload?.session_id || sessionId;
      if (ev.type === 'result') {
        const text = extractQwenResultText(ev);
        if (text) lastMessage = text;
      } else if (ev.type === 'assistant' && ev.message) {
        const text = extractQwenEventText(ev.message);
        if (text) lastMessage = text;
      } else if (ev.type === 'message' && ev.role === 'assistant') {
        const rawText = typeof ev.content === 'string'
          ? ev.content
          : typeof ev.text === 'string'
            ? ev.text
            : extractTextContent(ev.message);
        if (!rawText) continue;
        if (ev.delta === true) {
          deltaChunks.push(rawText);
        } else {
          const text = rawText.trim();
          if (text) lastMessage = text;
        }
      }
    }
    if (!lastMessage && deltaChunks.length) {
      lastMessage = deltaChunks.join('').trim();
    }
    return { sessionId, lastMessage };
  },

  extractLiveEvents(ev) {
    const out = [];
    const sid = ev.session_id || ev.sessionId || ev.payload?.session_id || '';

    if ((ev.type === 'system' && ev.subtype === 'init') || ev.type === 'init') {
      out.push({ kind: 'start', phase: 'instant', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
      return out;
    }

    if (ev.type === 'assistant' && ev.message) {
      const content = ev.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'thinking') {
            const fullText = extractFullText(block.thinking || block.text);
            const t = summarizeInline(fullText, 140);
            if (t) out.push({ kind: 'thinking', phase: 'end', icon: '💭', text: t, fullText });
          } else if (block?.type === 'tool_use') {
            const toolName = block.name || block.tool_name || 'tool';
            const rawInput = block.input || block.args || block.parameters;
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
        const fullText = extractQwenEventText(ev.message);
        const t = summarizeInline(fullText, 140);
        if (t) out.push({ kind: 'message', phase: 'end', icon: '💬', text: t, fullText });
      }
      return out;
    }

    if (ev.type === 'message' && ev.role === 'assistant') {
      const fullText = extractFullText(ev.content ?? ev.text ?? ev.message);
      const t = summarizeInline(fullText, 140);
      if (t) out.push({ kind: 'message', phase: ev.delta ? 'delta' : 'end', icon: '💬', text: t, fullText });
      return out;
    }

    if (ev.type === 'tool_use' || ev.type === 'tool_call') {
      const name = ev.tool_name || ev.name || 'tool';
      const rawInput = ev.parameters || ev.input || ev.args || ev.arguments;
      const hint = summarizeToolInput(rawInput);
      out.push({
        kind: 'tool',
        phase: 'start',
        callId: ev.tool_id || ev.id || ev.call_id || null,
        toolName: name,
        toolInput: formatDetail(rawInput),
        icon: '🔧',
        text: `工具 ${name}${hint ? `: ${hint}` : ''}`
      });
    } else if (ev.type === 'tool_result') {
      const isError = Boolean(ev.is_error || ev.isError || ev.status === 'error');
      const output = formatDetail(
        extractTextContent(ev.content || ev.error || ev.result || ev.output) || ev.output || ev.result
      );
      const msg = summarizeInline(output, 120);
      out.push({
        kind: isError ? 'error' : 'tool',
        phase: 'end',
        callId: ev.tool_id || ev.tool_use_id || ev.call_id || ev.id || null,
        toolName: ev.tool_name || ev.name || null,
        toolOutput: output,
        isError,
        quietStderr: !isError,
        icon: isError ? '❌' : '✅',
        text: isError ? `工具报错${msg ? `: ${msg}` : ''}` : `工具完成${msg ? `: ${msg}` : ''}`
      });
    } else if (ev.type === 'thinking' || ev.type === 'reasoning') {
      const fullText = extractFullText(ev.thinking || ev.text || ev.content || ev.data?.content);
      const t = summarizeInline(fullText, 140);
      if (t) out.push({ kind: 'thinking', phase: 'end', icon: '💭', text: t, fullText });
    } else if (ev.type === 'error') {
      const fullText = formatDetail(extractTextContent(ev.message || ev.error || ev.data?.message || ev.data || ev) || ev);
      const t = summarizeInline(fullText, 140);
      if (t) out.push({ kind: 'error', phase: 'instant', isError: true, icon: '❌', text: t, fullText });
    } else if (ev.type === 'result') {
      const isError = ev.is_error || ev.isError || ev.status === 'error';
      const fullText = extractQwenResultText(ev) || extractTextContent(ev.error || ev.message || ev.data);
      const text = summarizeInline(fullText, 140);
      if (isError) {
        out.push({ kind: 'error', phase: 'end', isError: true, icon: '❌', text: text || '执行失败', fullText });
      } else if (text) {
        out.push({ kind: 'message', phase: 'end', icon: '💬', text, fullText });
      }
    }
    return out;
  }
};
