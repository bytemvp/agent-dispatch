export function extractTextContent(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map(extractTextContent).filter(Boolean).join('\n');
  }
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.content === 'string') return value.content;
    if (Array.isArray(value.content)) return extractTextContent(value.content);
    if (value.message) return extractTextContent(value.message);
  }
  return '';
}

export function parseJsonLines(raw) {
  const events = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      // Ignore non-JSON lines emitted by CLIs
    }
  }
  return events;
}

export function summarizeInline(text, maxLen = 140) {
  if (!text) return '';
  const cleaned = String(text).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export function extractFullText(value, maxChars = 65536) {
  const raw = typeof value === 'string' ? value : extractTextContent(value);
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}\n… [truncated, ${trimmed.length} chars]`;
}

export function formatDetail(value, maxChars = 16384) {
  if (value === null || value === undefined) return '';
  let text = '';
  if (typeof value === 'string') {
    text = value.trim();
  } else {
    try {
      text = JSON.stringify(value, null, 2);
    } catch {
      text = String(value);
    }
  }
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… [truncated, ${text.length} chars]`;
}

export function summarizeToolInput(input) {
  if (input === null || input === undefined) return '';
  if (typeof input === 'string') return summarizeInline(input, 110);
  if (typeof input !== 'object') return summarizeInline(String(input), 110);

  const priorityKeys = [
    'command',
    'cmd',
    'CommandLine',
    'file_path',
    'filePath',
    'path',
    'Path',
    'target',
    'pattern',
    'query',
    'url',
    'description'
  ];
  for (const key of priorityKeys) {
    if (typeof input[key] === 'string' && input[key].trim()) {
      return summarizeInline(input[key], 110);
    }
  }
  try {
    return summarizeInline(JSON.stringify(input), 110);
  } catch {
    return '';
  }
}

export function substituteTemplate(str, vars) {
  return String(str).replace(/\{(promptFile|prompt|sessionId|cwd|lastMessageFile)\}/g, (_, key) => vars[key] ?? '');
}

export function buildPromptArg(promptText, promptFile, maxInlineLength = 16000) {
  if (String(promptText ?? '').length <= maxInlineLength) return promptText;
  return `Read and execute all instructions in "${promptFile}" and verify your changes.`;
}
