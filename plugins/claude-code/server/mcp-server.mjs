#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const SHARED_SERVER = path.join(__dirname, 'shared', 'mcp-server.mjs');
const REPO_SERVER = path.resolve(__dirname, '../../../skills/agent-dispatch/scripts/mcp-server.mjs');
const SERVER_PATH = fs.existsSync(SHARED_SERVER) ? SHARED_SERVER : REPO_SERVER;

const mod = await import(pathToFileURL(SERVER_PATH).href);

export const {
  INLINE_UI_URI,
  MONITOR_UI_URI,
  MCP_APP_MIME,
  TOOLS,
  RESOURCES,
  loadUiHtml,
  handleToolCall,
  handleJsonRpcMessage,
  startStdioServer
} = mod;

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  const eq = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  try {
    return eq(fs.realpathSync(process.argv[1]), fs.realpathSync(__filename));
  } catch {
    return eq(path.resolve(process.argv[1]), __filename);
  }
})();

if (isEntrypoint) {
  startStdioServer();
}
