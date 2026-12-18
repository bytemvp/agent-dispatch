import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const SKILL_NAME = 'agent-dispatch';
export const SOURCE_SKILL_DIR = path.join(REPO_ROOT, 'skills', SKILL_NAME);

export function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function pathKey(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function pathExistsOrSymlink(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function removeExisting(targetPath) {
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    if (process.platform === 'win32') {
      fs.rmSync(targetPath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(targetPath);
    }
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

export function isLinkToSource(targetPath, sourcePath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (!stat.isSymbolicLink()) return false;
    return samePath(fs.realpathSync(targetPath), fs.realpathSync(sourcePath));
  } catch {
    return false;
  }
}

export function isEphemeralSourceDir(sourceDir = SOURCE_SKILL_DIR) {
  const normalized = path.resolve(sourceDir).replace(/\\/g, '/').toLowerCase();
  return normalized.includes('/_npx/') || normalized.includes('/node_modules/');
}

export function getAppDataDir(homeDir, platform = process.platform, env = process.env) {
  const isDefaultHome = samePath(path.resolve(homeDir), path.resolve(os.homedir()));
  const useEnv = isDefaultHome || env !== process.env;
  if (platform === 'win32') {
    return (useEnv && env.APPDATA) || path.join(homeDir, 'AppData', 'Roaming');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support');
  }
  return (useEnv && env.XDG_CONFIG_HOME) || path.join(homeDir, '.config');
}

export function upsertFencedBlock(filePath, blockRe, blockContent) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, `${blockContent}\n`, 'utf8');
    return 'installed';
  }

  const current = fs.readFileSync(filePath, 'utf8');
  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const normalizedBlock = blockContent.replace(/\r?\n/g, eol);
  const match = blockRe.exec(current);

  if (match) {
    if (match[0] === normalizedBlock) return 'already-configured';
    const updated =
      current.slice(0, match.index) +
      normalizedBlock +
      current.slice(match.index + match[0].length);
    fs.writeFileSync(filePath, updated, 'utf8');
    return 'updated';
  }

  if (!current.trim()) {
    fs.writeFileSync(filePath, `${normalizedBlock}${eol}`, 'utf8');
    return 'installed';
  }

  const sep = current.endsWith(`${eol}${eol}`) ? '' : current.endsWith(eol) ? eol : `${eol}${eol}`;
  fs.writeFileSync(filePath, `${current}${sep}${normalizedBlock}${eol}`, 'utf8');
  return 'installed';
}

export function removeFencedBlock(filePath, blockRe) {
  if (!filePath || !pathExistsOrSymlink(filePath)) {
    return { action: 'not-installed', fileRemoved: false };
  }
  const current = fs.readFileSync(filePath, 'utf8');
  const match = blockRe.exec(current);
  if (!match) {
    return { action: 'not-installed', fileRemoved: false };
  }

  const eol = current.includes('\r\n') ? '\r\n' : '\n';
  const before = current.slice(0, match.index).replace(/[ \t]*(\r?\n)+$/, '');
  const after = current.slice(match.index + match[0].length).replace(/^(\r?\n)+/, '');

  if (!before && !after) {
    fs.rmSync(filePath, { force: true });
    return { action: 'uninstalled', fileRemoved: true };
  }

  const next = before && after ? `${before}${eol}${eol}${after}` : (before ? `${before}${eol}` : after);
  fs.writeFileSync(filePath, next, 'utf8');
  return { action: 'uninstalled', fileRemoved: false };
}
