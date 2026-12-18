import {
  extractClaudeStreamLiveEvents,
  parseJsonOrLines
} from './claude.mjs';
import {
  buildPromptArg,
  extractFullText,
  extractTextContent,
  formatDetail,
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
    out.push({ kind: 'start', phase: 'instant', icon: '🚀', text: `会话已启动${sid ? ` (${sid})` : ''}` });
    return out;
  }
  if (ev.event === 'step_update' && ev.step_update && typeof ev.step_update === 'object') {
    const step = ev.step_update;
    const stype = step.step_type || '';
    const state = String(step.state || '').toUpperCase();
    const callId = step.step_index != null ? `agy-step-${step.step_index}` : null;
    if (stype === 'user_input' || stype === 'system_message' || stype === 'agent_response') {
      return out;
    }
    if (stype === 'thinking' || stype === 'reasoning') {
      const fullText = extractFullText(step.text_delta || step.text || step.thinking || step.summary);
      const t = summarizeInline(fullText, 140);
      const isDelta = Boolean(step.text_delta && state !== 'DONE' && state !== 'COMPLETED');
      if (t) {
        out.push({
          kind: 'thinking',
          phase: isDelta ? 'delta' : 'end',
          callId,
          quietStderr: isDelta,
          icon: '💭',
          text: t,
          fullText
        });
      }
      return out;
    }
    const label = step.tool_name || step.name || stype || 'step';
    const rawInput = step.tool_input || step.input || step.args || step.command || step.path || step.summary;
    const hint = summarizeToolInput(rawInput);
    if (state === 'ERROR' || state === 'FAILED') {
      const errFull = formatDetail(step.error || step.message || rawInput);
      const errText = summarizeInline(errFull, 120);
      out.push({
        kind: 'error',
        phase: 'end',
        callId,
        toolName: label,
        toolInput: formatDetail(rawInput),
        toolOutput: errFull,
        isError: true,
        icon: '❌',
        text: `步骤失败 ${label}${errText ? `: ${errText}` : ''}`
      });
    } else if (state === 'DONE' || state === 'COMPLETED') {
      const outDetail = formatDetail(step.output || step.result || step.summary);
      out.push({
        kind: 'tool',
        phase: 'end',
        callId,
        toolName: label,
        toolInput: formatDetail(rawInput),
        toolOutput: outDetail,
        isError: false,
        quietStderr: true,
        icon: '✅',
        text: `步骤完成 ${label}`
      });
    } else if (state === 'ACTIVE' || state === 'RUNNING' || state === 'STARTED' || !state) {
      out.push({
        kind: 'tool',
        phase: 'start',
        callId,
        toolName: label,
        toolInput: formatDetail(rawInput),
        icon: '🔧',
        text: `工具 ${label}${hint ? `: ${hint}` : ''}`
      });
    }
    return out;
  }
  if (ev.event === 'result' && ev.result && typeof ev.result === 'object') {
    const status = ev.result.status || 'SUCCESS';
    const fullText = extractFullText(ev.result.response || '');
    const resp = summarizeInline(fullText, 140);
    if (status !== 'SUCCESS') {
      out.push({ kind: 'error', phase: 'end', isError: true, icon: '❌', text: `执行失败 (${status})${resp ? `: ${resp}` : ''}`, fullText });
    } else if (resp) {
      out.push({ kind: 'message', phase: 'end', icon: '💬', text: resp, fullText });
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
