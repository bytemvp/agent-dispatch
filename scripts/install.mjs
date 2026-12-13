#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SOURCE_SKILL_DIR = path.join(REPO_ROOT, 'skills', 'agy-dispatch');

export const DEFAULT_RULE_CONTENT = `---
trigger: always_on
---
For non-trivial code implementation tasks in a workspace (excluding pure Q&A, single-line quick fixes, or when the user explicitly asks you to edit directly), load and follow the \`agy-dispatch\` skill: design the plan first, detect local coding agents, prompt the user to select an executor via \`ask_question\`, dispatch implementation, and independently review & verify the result.
`;

export function getDefaultTargetDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'skills', 'agy-dispatch');
}

export function getDefaultRulePath(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'rules', 'agy-dispatch.md');
}

export function getWorkspaceTargetDir(workspaceDir = process.cwd()) {
  return path.join(path.resolve(workspaceDir), '.agents', 'skills', 'agy-dispatch');
}

export function getWorkspaceRulePath(workspaceDir = process.cwd()) {
  return path.join(path.resolve(workspaceDir), '.agents', 'rules', 'agy-dispatch.md');
}

export function isEphemeralSourceDir(sourceDir = SOURCE_SKILL_DIR) {
  const normalized = path.resolve(sourceDir).replace(/\\/g, '/').toLowerCase();
  return normalized.includes('/_npx/') || normalized.includes('/node_modules/');
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function parseArgs(argv, { homeDir = os.homedir(), cwd = process.cwd() } = {}) {
  const opts = {
    target: null,
    workspace: null,
    uninstall: false,
    copy: undefined,
    link: false,
    force: false,
    withRule: false,
    removeRule: false,
    detect: true,
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--uninstall') {
      opts.uninstall = true;
    } else if (arg === '--copy') {
      opts.copy = true;
    } else if (arg === '--link') {
      opts.link = true;
      opts.copy = false;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--with-rule') {
      opts.withRule = true;
    } else if (arg === '--remove-rule') {
      opts.removeRule = true;
    } else if (arg === '--no-detect') {
      opts.detect = false;
    } else if (arg === '--workspace' || arg === '--project') {
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        opts.workspace = path.resolve(cwd, next);
        i += 1;
      } else {
        opts.workspace = path.resolve(cwd);
      }
    } else if (arg === '--target') {
      if (!argv[i + 1]) {
        throw new Error('Missing value for --target');
      }
      opts.target = path.resolve(cwd, argv[i + 1]);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.target && opts.workspace) {
    throw new Error('Cannot specify both --target and --workspace');
  }

  const scope = opts.workspace ? 'workspace' : (opts.target ? 'custom' : 'global');
  const resolvedTarget = opts.target
    || (opts.workspace ? getWorkspaceTargetDir(opts.workspace) : getDefaultTargetDir(homeDir));
  const resolvedRulePath = opts.workspace
    ? getWorkspaceRulePath(opts.workspace)
    : getDefaultRulePath(homeDir);

  return {
    ...opts,
    scope,
    target: resolvedTarget,
    rulePath: resolvedRulePath,
    detectCwd: opts.workspace || path.resolve(cwd)
  };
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
    return samePath(resolvedTarget, resolvedSource);
  } catch {
    return false;
  }
}

function isManagedSkillTarget(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return true;
    return fs.existsSync(path.join(targetPath, 'SKILL.md'));
  } catch {
    return false;
  }
}

function removeExisting(targetPath) {
  const stat = fs.lstatSync(targetPath);
  if (stat.isSymbolicLink()) {
    if (process.platform === 'win32') {
      // Directory junctions on Windows are removed via rmSync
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
  copy,
  force = false,
  autoUpdate
} = {}) {
  if (!fs.existsSync(path.join(sourceDir, 'SKILL.md'))) {
    throw new Error(`Source skill not found at ${sourceDir}`);
  }

  const ephemeral = isEphemeralSourceDir(sourceDir);
  const useCopy = copy !== undefined ? copy : ephemeral;
  const allowAutoUpdate = autoUpdate !== undefined ? autoUpdate : ephemeral;

  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  let existed = false;
  if (pathExistsOrSymlink(targetDir)) {
    existed = true;
    if (!useCopy && isLinkToSource(targetDir, sourceDir)) {
      return {
        action: 'already-linked',
        mode: process.platform === 'win32' ? 'junction' : 'symlink',
        sourceDir,
        targetDir,
        skillFile: path.join(targetDir, 'SKILL.md')
      };
    }
    const canReplace = force || (allowAutoUpdate && isManagedSkillTarget(targetDir));
    if (!canReplace) {
      throw new Error(`Target already exists at ${targetDir}. Re-run with --force or --uninstall first.`);
    }
    removeExisting(targetDir);
  }

  const action = existed ? 'updated' : 'installed';

  if (useCopy) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return {
      action,
      mode: ephemeral && copy === undefined ? 'copy-auto' : 'copy',
      sourceDir,
      targetDir,
      skillFile: path.join(targetDir, 'SKILL.md')
    };
  }

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    fs.symlinkSync(sourceDir, targetDir, linkType);
    return {
      action,
      mode: linkType,
      sourceDir,
      targetDir,
      skillFile: path.join(targetDir, 'SKILL.md')
    };
  } catch (err) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return {
      action,
      mode: 'copy-fallback',
      reason: err.message,
      sourceDir,
      targetDir,
      skillFile: path.join(targetDir, 'SKILL.md')
    };
  }
}

export function installRule({ rulePath = getDefaultRulePath() } = {}) {
  fs.mkdirSync(path.dirname(rulePath), { recursive: true });
  const existed = fs.existsSync(rulePath);
  if (existed) {
    const current = fs.readFileSync(rulePath, 'utf8');
    if (current === DEFAULT_RULE_CONTENT) {
      return { action: 'already-configured', rulePath };
    }
  }
  fs.writeFileSync(rulePath, DEFAULT_RULE_CONTENT, 'utf8');
  return { action: existed ? 'updated' : 'installed', rulePath };
}

export function uninstallRule({ rulePath = getDefaultRulePath() } = {}) {
  if (!pathExistsOrSymlink(rulePath)) {
    return { action: 'not-installed', rulePath };
  }
  fs.rmSync(rulePath, { force: true });
  return { action: 'uninstalled', rulePath };
}

export function uninstallSkill({ targetDir = getDefaultTargetDir() } = {}) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

async function runPostInstallDetect({ targetDir, cwd }) {
  const runnerPath = path.join(targetDir, 'scripts', 'dispatch.mjs');
  const mod = await import(pathToFileURL(runnerPath).href);
  const detected = mod.detectAgents({ cwd });
  return {
    available: detected.agents.map((a) => ({
      id: a.id,
      label: a.label,
      kind: a.kind || null,
      adapter: a.adapter || null,
      resolvedPath: a.resolvedPath || null
    })),
    unavailable: detected.unavailable.map((u) => u.id),
    isGitRepo: detected.isGitRepo
  };
}

function printHelp() {
  console.log(`Usage:
  npx -y -p https://codeload.github.com/bytemvp/agy-dispatch/tar.gz/refs/heads/main agy-dispatch [options]
  npx -y --allow-git=all github:bytemvp/agy-dispatch [options]
  node scripts/install.mjs [options]

Options:
  --project [dir]    Install into <dir>/.agents/skills/agy-dispatch (default: cwd; alias: --workspace)
  --target <dir>     Install into a custom directory
  --with-rule        Also install always_on rule (global or workspace)
  --remove-rule      Remove the installed always_on rule
  --copy             Copy skill files instead of symlinking (auto-enabled under npx)
  --link             Force symlink/junction mode
  --force            Overwrite existing target directory
  --no-detect        Skip post-install local coding agent detection
  --uninstall        Uninstall the skill (combine with --with-rule/--remove-rule to also remove rule)
  -h, --help         Show this help message`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.uninstall) {
    const result = uninstallSkill({ targetDir: opts.target });
    let rule = null;
    if (opts.withRule || opts.removeRule) {
      rule = uninstallRule({ rulePath: opts.rulePath });
    }
    console.log(JSON.stringify({ ok: true, scope: opts.scope, ...result, ...(rule ? { rule } : {}) }, null, 2));
    return;
  }

  const result = installSkill({
    sourceDir: SOURCE_SKILL_DIR,
    targetDir: opts.target,
    copy: opts.copy,
    force: opts.force
  });

  let rule = null;
  if (opts.withRule) {
    rule = installRule({ rulePath: opts.rulePath });
  } else if (opts.removeRule) {
    rule = uninstallRule({ rulePath: opts.rulePath });
  }

  let detected = null;
  if (opts.detect) {
    try {
      detected = await runPostInstallDetect({ targetDir: result.targetDir, cwd: opts.detectCwd });
    } catch (err) {
      detected = { error: err.message };
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        scope: opts.scope,
        ...result,
        ...(rule ? { rule } : {}),
        ...(detected ? { detected } : {})
      },
      null,
      2
    )
  );
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return samePath(fs.realpathSync(process.argv[1]), fs.realpathSync(__filename));
  } catch {
    return samePath(path.resolve(process.argv[1]), __filename);
  }
})();

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
