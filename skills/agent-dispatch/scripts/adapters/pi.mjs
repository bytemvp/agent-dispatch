import crypto from 'node:crypto';

import {
  extractTextContent,
  parseJsonLines,
  summarizeInline,
  summarizeToolInput
} from './shared.mjs';

export function parsePiOutput({ raw, initialSessionId, lastMessage: initialLastMessage }) {
  let sessionId = initialSessionId || null;
  let lastMessage = initialLastMessage || '';
  const events = parseJsonLines(raw);
  for (const ev of events) {
    if (ev.type === 'session' && ev.id) {
      sessionId = ev.id;
    } else if (ev.sessionId || ev.session_id) {
      sessionId = ev.sessionId || ev.session_id;
    }
    if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
      const text = extractTextContent(ev.message);
      if (text) lastMessage = text;
    } else if (ev.type === 'agent_end' && Array.isArray(ev.messages)) {
      for (let i = ev.messages.length - 1; i >= 0; i -= 1) {
        if (ev.messages[i]?.role === 'assistant') {
          const text = extractTextContent(ev.messages[i]);
          if (text) {
            lastMessage = text;
            break;
          }
        }
      }
    } else if (typeof ev.result === 'string' && ev.result.trim()) {
      lastMessage = ev.result.trim();
    }
  }
  return { sessionId, lastMessage };
}

export function extractPiLiveEvents(ev) {
  const out = [];
  if (ev.type === 'agent_start') {
    out.push({ kind: 'start', icon: '🚀', text: '开始执行任务' });
  } else if (ev.type === 'tool_execution_start') {
    const name = ev.toolName || ev.name || 'tool';
    const hint = summarizeToolInput(ev.args || ev.input);
    out.push({ kind: 'tool', icon: '🔧', text: `工具 ${name}${hint ? `: ${hint}` : ''}` });
  } else if (ev.type === 'tool_execution_end' && ev.isError) {
    const name = ev.toolName || ev.name || 'tool';
    const msg = summarizeInline(extractTextContent(ev.result || ev.error), 110);
    out.push({ kind: 'error', icon: '❌', text: `工具失败 ${name}${msg ? `: ${msg}` : ''}` });
  } else if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
    const content = ev.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === 'thinking') {
          const t = summarizeInline(block.thinking || block.text, 140);
          if (t) out.push({ kind: 'thinking', icon: '💭', text: t });
        } else if (block?.type === 'text') {
          const t = summarizeInline(block.text, 140);
          if (t) out.push({ kind: 'message', icon: '💬', text: t });
        }
      }
    } else {
      const t = summarizeInline(extractTextContent(ev.message), 140);
      if (t) out.push({ kind: 'message', icon: '💬', text: t });
    }
  }
  return out;
}

export const piAdapter = {
  id: 'pi',
  label: 'pi',
  command: 'pi',
  description: 'pi coding assistant (headless JSON mode with deterministic session resume)',
  supportsResume: true,

  buildInvocation({
    agentEntry,
    promptFile,
    isResume = false,
    sessionId = null
  }) {
    const profile = agentEntry.profile || {};
    const model = profile.model || null;
    const provider = profile.provider || null;
    const thinking = profile.thinking || null;
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];

    const shortInstruction = isResume
      ? 'Address all review findings in the attached feedback file and re-verify your changes.'
      : 'Execute all instructions in the attached prompt file and verify your changes.';

    const activeSessionId = sessionId || crypto.randomUUID();
    const args = [
      '-p',
      '--mode',
      'json',
      '--session-id',
      activeSessionId,
      '--approve',
      '--exclude-tools',
      'ask_question'
    ];
    if (provider) args.push('--provider', provider);
    if (model) args.push('--model', model);
    if (thinking) args.push('--thinking', thinking);
    if (extraArgs.length) args.push(...extraArgs);
    args.push('--', `@${promptFile}`, shortInstruction);
    return {
      args,
      stdinText: null,
      sessionId: activeSessionId,
      usesLastMessageFile: false
    };
  },

  parseAdapterOutput: parsePiOutput,
  extractLiveEvents: extractPiLiveEvents
};
