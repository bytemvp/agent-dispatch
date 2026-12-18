import fs from 'node:fs';

import { piAdapter } from './pi.mjs';
import { ompAdapter } from './omp.mjs';
import { codexAdapter } from './codex.mjs';
import { claudeAdapter } from './claude.mjs';
import { opencodeAdapter } from './opencode.mjs';
import { agyAdapter } from './agy.mjs';
import { copilotAdapter } from './copilot.mjs';
import { qwenAdapter } from './qwen.mjs';
import { customAdapter } from './custom.mjs';
import { summarizeInline } from './shared.mjs';

const ORDERED_ADAPTERS = [
  piAdapter,
  ompAdapter,
  codexAdapter,
  claudeAdapter,
  opencodeAdapter,
  agyAdapter,
  copilotAdapter,
  qwenAdapter
];

export const BUILTIN_ADAPTERS = ORDERED_ADAPTERS.map((adapter) => ({
  id: adapter.id,
  label: adapter.label,
  command: adapter.command,
  description: adapter.description,
  supportsResume: adapter.supportsResume
}));

export const ADAPTER_MAP = new Map(
  [...ORDERED_ADAPTERS, customAdapter].map((adapter) => [adapter.id, adapter])
);

export function buildInvocation(ctx) {
  const adapterId = ctx.agentEntry?.adapter;
  const handler = ADAPTER_MAP.get(adapterId);
  if (!handler) {
    throw new Error(`Unsupported adapter: ${adapterId}`);
  }
  return handler.buildInvocation(ctx);
}

export function parseAdapterOutput({
  adapter,
  stdout,
  lastMessageFile,
  initialSessionId = null,
  customConfig = null
}) {
  const raw = (stdout || '').trim();
  let sessionId = initialSessionId || null;
  let lastMessage = '';

  if (lastMessageFile && fs.existsSync(lastMessageFile)) {
    lastMessage = fs.readFileSync(lastMessageFile, 'utf8').trim();
  }

  const handler = ADAPTER_MAP.get(adapter);
  if (handler) {
    const parsed = handler.parseAdapterOutput({
      raw,
      initialSessionId: sessionId,
      lastMessage,
      customConfig
    });
    sessionId = parsed.sessionId ?? sessionId;
    lastMessage = parsed.lastMessage || lastMessage;
  }

  if (!lastMessage) {
    lastMessage = raw;
  }

  return { sessionId, lastMessage };
}

export function extractLiveEvents(adapter, rawLine) {
  const trimmed = (rawLine || '').trim();
  if (!trimmed) return [];

  let ev = null;
  if (trimmed.startsWith('{')) {
    try {
      ev = JSON.parse(trimmed);
    } catch {
      ev = null;
    }
  }

  if (!ev || typeof ev !== 'object') {
    if (adapter === 'custom') {
      return [{ kind: 'info', icon: '📝', text: summarizeInline(trimmed, 140) }];
    }
    return [];
  }

  const handler = ADAPTER_MAP.get(adapter);
  if (!handler) return [];
  return handler.extractLiveEvents(ev) || [];
}
