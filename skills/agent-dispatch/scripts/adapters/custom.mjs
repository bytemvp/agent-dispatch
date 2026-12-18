import {
  extractFullText,
  extractTextContent,
  parseJsonLines,
  substituteTemplate,
  summarizeInline
} from './shared.mjs';

export const customAdapter = {
  id: 'custom',

  buildInvocation({
    agentEntry,
    promptText,
    promptFile,
    lastMessageFile,
    cwd,
    isResume = false,
    sessionId = null
  }) {
    const custom = agentEntry.custom || {};
    const vars = {
      promptFile,
      prompt: promptText,
      sessionId: sessionId || '',
      cwd,
      lastMessageFile
    };
    const template = isResume && sessionId && Array.isArray(custom.resumeArgs) && custom.resumeArgs.length
      ? custom.resumeArgs
      : (Array.isArray(custom.args) ? custom.args : []);
    const args = template.map((arg) => substituteTemplate(arg, vars));
    const transport = custom.promptTransport || 'stdin';
    return {
      args,
      stdinText: transport === 'stdin' ? promptText : null,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  },

  parseAdapterOutput({ raw, initialSessionId, lastMessage: initialLastMessage, customConfig = null }) {
    let sessionId = initialSessionId || null;
    let lastMessage = initialLastMessage || '';
    const pattern = customConfig?.sessionIdRegex;
    if (pattern) {
      const match = raw.match(new RegExp(pattern));
      if (match && match[1]) sessionId = match[1];
    } else {
      const events = parseJsonLines(raw);
      for (const ev of events) {
        if (ev.sessionId || ev.session_id || ev.thread_id) {
          sessionId = ev.sessionId || ev.session_id || ev.thread_id;
        }
        const text = ev.result || ev.response || extractTextContent(ev);
        if (text) lastMessage = text;
      }
    }
    return { sessionId, lastMessage };
  },

  extractLiveEvents(ev) {
    const fullText = extractFullText(ev.message || ev.result || ev.response || ev);
    const genericText = summarizeInline(fullText, 140);
    if (genericText) {
      return [{ kind: 'info', phase: 'instant', icon: '📝', text: genericText, fullText }];
    }
    return [];
  }
};
