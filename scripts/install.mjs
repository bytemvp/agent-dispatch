#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SOURCE_SKILL_DIR = path.join(REPO_ROOT, 'skills', 'agent-worker');

export function getDefaultTargetDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'skills', 'agent-worker');
}

function parseArgs(argv) {
  const opts = {
    target: getDefaultTargetDir(),
    uninstall: false,
    copy: false,
    force: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--uninstall') {
      opts.uninstall = true;
    } else if (arg === '--copy') {
      opts.copy = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--target' && argv[i + 1]) {
      opts.target = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function pathExistsOrSymlink(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}

function isLinkToSource(targetPath, sourcePath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (!stat.isSymbolicLink()) return false;
    const resolvedTarget = fs.realpathSync(targetPath);
    const resolvedSource = fs.realpathSync(sourcePath);
    return process.platform === 'win32'
      ? resolvedTarget.toLowerCase() === resolvedSource.toLowerCase()
      : resolvedTarget === resolvedSource;
  } catch {
    return false;
  }
}

function removeExisting(targetPath) {
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    if (process.platform === 'win32') {
      // Directory junctions on Windows are removed via rmdirSync/rmSync
      fs.rmSync(targetPath, { recursive: true, force: true });
    } else {
      fs.unlinkSync(targetPath);
    }
  } else {
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
}

export function installSkill({
  sourceDir = SOURCE_SKILL_DIR,
  targetDir = getDefaultTargetDir(),
  copy = false,
  force = false
} = {}) {
  if (!fs.existsSync(path.join(sourceDir, 'SKILL.md'))) {
    throw new Error(`Source skill not found at ${sourceDir}`);
  }

  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  if (pathExistsOrSymlink(targetDir)) {
    if (!copy && isLinkToSource(targetDir, sourceDir)) {
      return { action: 'already-linked', mode: process.platform === 'win32' ? 'junction' : 'symlink', sourceDir, targetDir };
    }
    if (!force) {
      throw new Error(`Target already exists at ${targetDir}. Re-run with --force or --uninstall first.`);
    }
    removeExisting(targetDir);
  }

  if (copy) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return { action: 'installed', mode: 'copy', sourceDir, targetDir };
  }

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    fs.symlinkSync(sourceDir, targetDir, linkType);
    return { action: 'installed', mode: linkType, sourceDir, targetDir };
  } catch (err) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return { action: 'installed', mode: 'copy-fallback', reason: err.message, sourceDir, targetDir };
  }
}

export function uninstallSkill({ targetDir = getDefaultTargetDir() } = {}) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('Usage: node scripts/install.mjs [--target <dir>] [--copy] [--force] [--uninstall]');
    return;
  }

  if (opts.uninstall) {
    const result = uninstallSkill({ targetDir: opts.target });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const result = installSkill({
    sourceDir: SOURCE_SKILL_DIR,
    targetDir: opts.target,
    copy: opts.copy,
    force: opts.force
  });
  console.log(JSON.stringify(result, null, 2));
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
})();

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
