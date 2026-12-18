import {
  buildPromptArg,
  extractFullText,
  extractTextContent,
  formatDetail,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

function extractCopilotEventText(value) {
  return extractTextContent(value).trim();
}

function extractCopilotError(ev) {
  return summarizeInline(
    extractTextContent(
      ev.data?.error ||
        ev.data?.message ||
        ev.error ||
        ev.message ||
        ev.data?.content ||
        ev.data
    ),
    140
  );
}

export const copilotAdapter = {
  id: 'copilot',
  label: 'copilot',
  command: 'copilot',
  description: 'GitHub Copilot CLI (-p headless JSONL autopilot mode with session resume)',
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
      : ['--allow-tool', 'write'];
    const args = ['--output-format', 'json', '--autopilot', ...permFlags];
    if (isResume && sessionId) {
      args.push('--resume', sessionId);
    }
    if (profile.model) args.push('--model', profile.model);
    if (profile.agent) args.push('--agent', profile.agent);
    if (extraArgs.length) args.push(...extraArgs);
    const copilotPrompt = buildPromptArg(promptText, promptFile);
    args.push('-p', copilotPrompt);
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
    const events = parseJsonLines(raw);
    for (const ev of events) {
      if (!ev || typeof ev !== 'object') continue;
      sessionId = ev.sessionId || ev.session_id || ev.data?.sessionId || ev.data?.session_id || sessionId;
      if (ev.type === 'assistant.message') {
        const text = extractCopilotEventText(
          ev.data?.content || ev.content || ev.data || ev.message || ev
        );
        if (text) lastMessage = text;
      } else if (ev.type === 'result' || ev.type === 'session.task_complete') {
        const text = extractCopilotEventText(
          ev.result || ev.response || ev.data?.result || ev.data?.content || ev.data
        );
        if (text) lastMessage = text;
      } else if (typeof ev.result === 'string' && ev.result.trim()) {
        lastMessage = ev.result.trim();
      }
    }
    return { sessionId, lastMessage };
  },

  extractLiveEvents(ev) {
    const out = [];
    const sessionId = ev.sessionId || ev.session_id || ev.data?.sessionId || ev.data?.session_id || '';
    const callId = ev.data?.toolCallId || ev.data?.callId || ev.toolCallId || ev.id || null;

    if (ev.type === 'session.start') {
      out.push({ kind: 'start', phase: 'instant', icon: '🚀', text: `会话已启动${sessionId ? ` (${sessionId})` : ''}` });
    } else if (ev.type === 'assistant.reasoning' || ev.type === 'thinking' || ev.type === 'reasoning') {
      const fullText = extractFullText(ev.data?.content || ev.data?.text || ev.text || ev.content);
      const text = summarizeInline(fullText, 140);
      if (text) out.push({ kind: 'thinking', phase: 'end', icon: '💭', text, fullText });
    } else if (ev.type === 'tool.execution_start') {
      const name = ev.data?.toolName || ev.toolName || ev.name || 'tool';
      const rawInput = ev.data?.arguments || ev.arguments || ev.data?.input || ev.input;
      const hint = summarizeToolInput(rawInput);
      out.push({
        kind: 'tool',
        phase: 'start',
        callId,
        toolName: name,
        toolInput: formatDetail(rawInput),
        icon: '🔧',
        text: `工具 ${name}${hint ? `: ${hint}` : ''}`
      });
    } else if (ev.type === 'tool.execution_complete') {
      const name = ev.data?.toolName || ev.toolName || ev.name || 'tool';
      const isError = Boolean(ev.data?.success === false || ev.success === false || ev.isError || ev.data?.error);
      const output = formatDetail(
        extractTextContent(ev.data?.error || ev.error || ev.data?.result || ev.data?.content) ||
          ev.data?.result ||
          ev.data?.error
      );
      const err = summarizeInline(output, 110);
      out.push({
        kind: isError ? 'error' : 'tool',
        phase: 'end',
        callId,
        toolName: name,
        toolOutput: output,
        isError,
        quietStderr: !isError,
        icon: isError ? '❌' : '✅',
        text: isError ? `工具失败 ${name}${err ? `: ${err}` : ''}` : `工具完成 ${name}`
      });
    } else if (ev.type === 'assistant.message') {
      const fullText = extractCopilotEventText(ev.data?.content || ev.content || ev.data);
      const text = summarizeInline(fullText, 140);
      if (text) out.push({ kind: 'message', phase: 'end', icon: '💬', text, fullText });
    } else if (ev.type === 'session.error' || ev.type === 'error') {
      const text = extractCopilotError(ev);
      if (text) out.push({ kind: 'error', phase: 'instant', isError: true, icon: '❌', text, fullText: formatDetail(ev.data?.error || ev.error || ev.message || ev) });
    } else if (ev.type === 'result' || ev.type === 'session.task_complete') {
      const isError =
        ev.isError ||
        ev.is_error ||
        ev.status === 'error' ||
        ev.data?.success === false ||
        ev.success === false ||
        Boolean(ev.data?.error);
      const fullText = extractCopilotEventText(
        ev.result || ev.response || ev.data?.result || ev.data?.content || ev.data
      );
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
