import {
  buildPromptArg,
  extractTextContent,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

function parseClaudeAgyOutput({ raw, initialSessionId, lastMessage: initialLastMessage }) {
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
  const agyTextChunks = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    sessionId =
      ev.session_id ||
      ev.sessionId ||
      ev.conversation_id ||
      ev.conversationId ||
      ev.result?.conversation_id ||
      ev.step_update?.conversation_id ||
      sessionId;
    if (typeof ev.result === 'string' && ev.result.trim()) {
      lastMessage = ev.result.trim();
    } else if (ev.result && typeof ev.result === 'object' && typeof ev.result.response === 'string' && ev.result.response.trim()) {
      lastMessage = ev.result.response.trim();
    } else if (typeof ev.response === 'string' && ev.response.trim()) {
      lastMessage = ev.response.trim();
    } else if (ev.event === 'step_update' && ev.step_update?.step_type === 'agent_response' && typeof ev.step_update.text_delta === 'string') {
      agyTextChunks.push(ev.step_update.text_delta);
    } else if (ev.type === 'assistant' && ev.message) {
      const text = extractTextContent(ev.message).trim();
      if (text) lastMessage = text;
    } else if (!ev.type && !ev.event) {
      const text = extractTextContent(ev).trim();
      if (text) lastMessage = text;
    }
  }
  if (!lastMessage && agyTextChunks.length) {
    lastMessage = agyTextChunks.join('').trim();
  }
  return { sessionId, lastMessage };
}

function extractClaudeAgyLiveEvents(ev) {
  const out = [];
  if (ev.event === 'init') {
    const sid = ev.conversation_id || ev.session_id || '';
    out.push({ kind: 'start', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
    return out;
  }
  if (ev.event === 'step_update' && ev.step_update && typeof ev.step_update === 'object') {
    const step = ev.step_update;
    const stype = step.step_type || '';
    const state = String(step.state || '').toUpperCase();
    if (stype === 'user_input' || stype === 'system_message' || stype === 'agent_response') {
      return out;
    }
    if (stype === 'thinking' || stype === 'reasoning') {
      const t = summarizeInline(step.text || step.thinking || step.summary, 140);
      if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
      return out;
    }
    const label = step.tool_name || step.name || stype || 'step';
    const hint = summarizeToolInput(step.tool_input || step.input || step.args || step.command || step.path || step.summary);
    if (state === 'ERROR' || state === 'FAILED') {
      const errText = summarizeInline(step.error || step.message || hint, 120);
      out.push({ kind: 'error', icon: '❌', text: `步骤失败 ${label}${errText ? `: ${errText}` : ''}` });
    } else if (state === 'ACTIVE' || state === 'RUNNING' || state === 'STARTED' || !state) {
      out.push({ kind: 'tool', icon: '🔧', text: `工具 ${label}${hint ? `: ${hint}` : ''}` });
    }
    return out;
  }
  if (ev.event === 'result' && ev.result && typeof ev.result === 'object') {
    const status = ev.result.status || 'SUCCESS';
    const resp = summarizeInline(ev.result.response || '', 140);
    if (status !== 'SUCCESS') {
      out.push({ kind: 'error', icon: '❌', text: `执行失败 (${status})${resp ? `: ${resp}` : ''}` });
    } else if (resp) {
      out.push({ kind: 'message', icon: '💬', text: resp });
    }
    return out;
  }

  if (ev.type === 'system' && ev.subtype === 'init') {
    const sid = ev.session_id || ev.sessionId || ev.conversation_id || ev.conversationId || '';
    out.push({ kind: 'start', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
  } else if (ev.type === 'assistant' && ev.message) {
    const content = ev.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'thinking') {
          const t = summarizeInline(block.thinking || block.text, 140);
          if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
        } else if (block?.type === 'tool_use') {
          const hint = summarizeToolInput(block.input || block.args);
          out.push({ kind: 'tool', icon: '🔧', text: `工具 ${block.name || 'tool'}${hint ? `: ${hint}` : ''}` });
        } else if (block?.type === 'text') {
          const t = summarizeInline(block.text, 140);
          if (t) out.push({ kind: 'message', icon: '💬', text: t });
        }
      }
    } else {
      const t = summarizeInline(extractTextContent(ev.message), 140);
      if (t) out.push({ kind: 'message', icon: '💬', text: t });
    }
  } else if (ev.type === 'tool_use' || ev.type === 'tool_call' || ev.type === 'tool_execution_start') {
    const name = ev.name || ev.tool_name || ev.toolName || 'tool';
    const hint = summarizeToolInput(ev.input || ev.args || ev.arguments);
    out.push({ kind: 'tool', icon: '🔧', text: `工具 ${name}${hint ? `: ${hint}` : ''}` });
  } else if (ev.type === 'tool_result' && (ev.is_error || ev.isError)) {
    const msg = summarizeInline(extractTextContent(ev.content || ev.error || ev.result), 120);
    out.push({ kind: 'error', icon: '❌', text: `工具报错${msg ? `: ${msg}` : ''}` });
  } else if (ev.type === 'thinking' || ev.type === 'reasoning') {
    const t = summarizeInline(ev.thinking || ev.text || ev.content, 140);
    if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
  } else if (ev.type === 'result') {
    const summary = summarizeInline(ev.result || ev.response || extractTextContent(ev), 140);
    if (ev.is_error || ev.isError) {
      out.push({ kind: 'error', icon: '❌', text: `执行失败${summary ? `: ${summary}` : ''}` });
    } else if (summary) {
      out.push({ kind: 'message', icon: '💬', text: summary });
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

  parseAdapterOutput: parseClaudeAgyOutput,
  extractLiveEvents: extractClaudeAgyLiveEvents
};

export const agyAdapter = {
  id: 'agy',
  label: 'agy',
  command: 'agy',
  description: 'Antigravity CLI (-p headless JSON mode with conversation resume)',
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
    const model = profile.model || null;
    const thinking = profile.thinking || null;
    const effort = profile.effort || null;
    const agent = profile.agent || null;
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];
    const effectivePerm = profile.permissionMode || permissionMode || 'workspace-write';

    const permFlags = effectivePerm === 'danger-full-access'
      ? ['--dangerously-skip-permissions']
      : ['--mode', 'auto'];
    const args = ['--output-format', 'stream-json', '--disable-slash-commands', ...permFlags];
    if (isResume && sessionId) {
      args.push('--resume', sessionId);
    }
    if (model) args.push('--model', model);
    const agyEffort = effort || thinking;
    if (agyEffort) args.push('--effort', agyEffort);
    if (agent) args.push('--agent', agent);
    if (extraArgs.length) args.push(...extraArgs);
    const agyPrompt = buildPromptArg(promptText, promptFile);
    args.push('-p', agyPrompt);
    return {
      args,
      stdinText: null,
      sessionId: sessionId || null,
      usesLastMessageFile: false
    };
  },

  parseAdapterOutput: parseClaudeAgyOutput,
  extractLiveEvents: extractClaudeAgyLiveEvents
};
