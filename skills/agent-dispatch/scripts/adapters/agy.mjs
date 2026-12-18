import {
  extractClaudeStreamLiveEvents,
  parseJsonOrLines
} from './claude.mjs';
import {
  buildPromptArg,
  extractTextContent,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

function parseAgyOutput({ raw, initialSessionId, lastMessage: initialLastMessage }) {
  let sessionId = initialSessionId || null;
  let lastMessage = initialLastMessage || '';
  const events = parseJsonOrLines(raw);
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

function extractAgyLiveEvents(ev) {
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

  return extractClaudeStreamLiveEvents(ev);
}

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

  parseAdapterOutput: parseAgyOutput,
  extractLiveEvents: extractAgyLiveEvents
};
