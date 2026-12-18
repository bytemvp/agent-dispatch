import {
  buildPromptArg,
  extractTextContent,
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
      out.push({ kind: 'start', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
      return out;
    }

    if (ev.type === 'assistant' && ev.message) {
      const content = ev.message.content;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (block?.type === 'thinking') {
            const t = summarizeInline(block.thinking || block.text, 140);
            if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
          } else if (block?.type === 'tool_use') {
            const hint = summarizeToolInput(block.input || block.args || block.parameters);
            out.push({ kind: 'tool', icon: '🔧', text: `工具 ${block.name || block.tool_name || 'tool'}${hint ? `: ${hint}` : ''}` });
          } else if (block?.type === 'text') {
            const t = summarizeInline(block.text, 140);
            if (t) out.push({ kind: 'message', icon: '💬', text: t });
          }
        }
      } else {
        const t = summarizeInline(extractQwenEventText(ev.message), 140);
        if (t) out.push({ kind: 'message', icon: '💬', text: t });
      }
      return out;
    }

    if (ev.type === 'message' && ev.role === 'assistant') {
      const t = summarizeInline(ev.content ?? ev.text ?? ev.message, 140);
      if (t) out.push({ kind: 'message', icon: '💬', text: t });
      return out;
    }

    if (ev.type === 'tool_use' || ev.type === 'tool_call') {
      const name = ev.tool_name || ev.name || 'tool';
      const hint = summarizeToolInput(ev.parameters || ev.input || ev.args || ev.arguments);
      out.push({ kind: 'tool', icon: '🔧', text: `工具 ${name}${hint ? `: ${hint}` : ''}` });
    } else if (
      ev.type === 'tool_result' &&
      (ev.is_error || ev.isError || ev.status === 'error')
    ) {
      const msg = summarizeInline(
        extractTextContent(ev.content || ev.error || ev.result || ev.output),
        120
      );
      out.push({ kind: 'error', icon: '❌', text: `工具报错${msg ? `: ${msg}` : ''}` });
    } else if (ev.type === 'thinking' || ev.type === 'reasoning') {
      const t = summarizeInline(ev.thinking || ev.text || ev.content || ev.data?.content, 140);
      if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
    } else if (ev.type === 'error') {
      const t = summarizeInline(
        extractTextContent(ev.message || ev.error || ev.data?.message || ev.data || ev),
        140
      );
      if (t) out.push({ kind: 'error', icon: '❌', text: t });
    } else if (ev.type === 'result') {
      const isError = ev.is_error || ev.isError || ev.status === 'error';
      const text = summarizeInline(
        extractQwenResultText(ev) || extractTextContent(ev.error || ev.message || ev.data),
        140
      );
      if (isError) {
        out.push({ kind: 'error', icon: '❌', text: text || '执行失败' });
      } else if (text) {
        out.push({ kind: 'message', icon: '💬', text });
      }
    }
    return out;
  }
};
