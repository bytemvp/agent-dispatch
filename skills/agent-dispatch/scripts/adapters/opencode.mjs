import {
  extractFullText,
  extractTextContent,
  formatDetail,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

export const opencodeAdapter = {
  id: 'opencode',
  label: 'opencode',
  command: 'opencode',
  description: 'OpenCode CLI (opencode run with file attachment and session resume)',
  supportsResume: true,

  buildInvocation({
    agentEntry,
    promptFile,
    permissionMode = 'workspace-write',
    isResume = false,
    sessionId = null
  }) {
    const profile = agentEntry.profile || {};
    const model = profile.model || null;
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];

    const shortInstruction = isResume
      ? 'Address all review findings in the attached feedback file and re-verify your changes.'
      : 'Execute all instructions in the attached prompt file and verify your changes.';

    const args = ['run'];
    if (isResume && sessionId) {
      args.push('--session', sessionId);
    }
    args.push('--format', 'json');
    if (model) args.push('--model', model);
    args.push('-f', promptFile);
    if (extraArgs.length) args.push(...extraArgs);
    args.push(shortInstruction);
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
    const chunks = [];
    for (const ev of events) {
      if (ev.sessionID || ev.session_id || ev.sessionId) {
        sessionId = ev.sessionID || ev.session_id || ev.sessionId;
      }
      if (ev.type === 'text' && ev.part?.text) {
        chunks.push(ev.part.text);
      } else if (ev.message?.role === 'assistant') {
        const text = extractTextContent(ev.message);
        if (text) chunks.push(text);
      }
    }
    if (chunks.length) lastMessage = chunks.join('\n').trim();
    return { sessionId, lastMessage };
  },

  extractLiveEvents(ev) {
    const out = [];
    if (ev.type === 'step_start') {
      out.push({ kind: 'start', phase: 'instant', icon: '🚀', text: '开始新步骤' });
    } else if (ev.type === 'tool_use') {
      const name = ev.part?.tool || ev.tool || ev.name || 'tool';
      const rawInput = ev.part?.state?.input || ev.part?.input || ev.input;
      const status = ev.part?.state?.status;
      const callId = ev.part?.callID || ev.part?.id || ev.id || null;
      const hint = summarizeToolInput(rawInput);
      if (status === 'completed' || status === 'error') {
        const isError = status === 'error';
        const output = formatDetail(ev.part?.state?.output || ev.part?.state?.error || ev.output);
        out.push({
          kind: isError ? 'error' : 'tool',
          phase: 'end',
          callId,
          toolName: name,
          toolInput: formatDetail(rawInput),
          toolOutput: output,
          isError,
          quietStderr: !isError,
          icon: isError ? '❌' : '✅',
          text: isError ? `工具失败 ${name}` : `工具完成 ${name}`
        });
      } else {
        out.push({
          kind: 'tool',
          phase: 'start',
          callId,
          toolName: name,
          toolInput: formatDetail(rawInput),
          icon: '🔧',
          text: `工具 ${name}${hint ? `: ${hint}` : ''}`
        });
      }
    } else if (ev.type === 'reasoning') {
      const fullText = extractFullText(ev.part?.text || ev.text);
      const t = summarizeInline(fullText, 140);
      if (t) out.push({ kind: 'thinking', phase: 'end', callId: ev.part?.id || null, icon: '💭', text: t, fullText });
    } else if (ev.type === 'text') {
      const fullText = extractFullText(ev.part?.text || ev.text);
      const t = summarizeInline(fullText, 140);
      if (t) out.push({ kind: 'message', phase: 'end', icon: '💬', text: t, fullText });
    }
    return out;
  }
};
