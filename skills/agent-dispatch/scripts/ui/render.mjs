import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const UI_DIR = __dirname;
export const UI_ASSET_FILES = ['render.mjs', 'shell.html', 'styles.css', 'app.js'];

let cached = null;

function resolveUiDir() {
  if (fs.existsSync(path.join(__dirname, 'shell.html'))) {
    return __dirname;
  }
  const fallback = path.resolve(__dirname, '../../../../skills/agent-dispatch/scripts/ui');
  if (fs.existsSync(path.join(fallback, 'shell.html'))) {
    return fallback;
  }
  return __dirname;
}

export function renderMonitorHtml({ surface = null, mcp = false } = {}) {
  let html;
  if (process.env.AGENT_DISPATCH_UI_HTML && fs.existsSync(process.env.AGENT_DISPATCH_UI_HTML)) {
    html = fs.readFileSync(process.env.AGENT_DISPATCH_UI_HTML, 'utf8');
  } else {
    const dir = resolveUiDir();
    const shellPath = path.join(dir, 'shell.html');
    const cssPath = path.join(dir, 'styles.css');
    const jsPath = path.join(dir, 'app.js');
    const sig = `${dir}:${fs.statSync(shellPath).mtimeMs}:${fs.statSync(cssPath).mtimeMs}:${fs.statSync(jsPath).mtimeMs}`;

    if (cached && cached.sig === sig) {
      html = cached.html;
    } else {
      const shell = fs.readFileSync(shellPath, 'utf8');
      const css = fs.readFileSync(cssPath, 'utf8');
      const js = fs.readFileSync(jsPath, 'utf8');
      html = shell
        .replace('/* __INLINE_CSS__ */', () => css)
        .replace('/* __INLINE_JS__ */', () => js);
      cached = { sig, html };
    }
  }

  if (!surface && !mcp) return html;
  const bootParts = [];
  if (surface) bootParts.push(`window.__AGENT_DISPATCH_SURFACE__=${JSON.stringify(surface)};`);
  if (mcp) bootParts.push('window.__AGENT_DISPATCH_MCP__=true;');
  return html.replace('</head>', `<script>${bootParts.join('')}</script></head>`);
}
