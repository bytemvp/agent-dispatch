import fs from 'node:fs';
import path from 'node:path';

import {
  REPO_ROOT,
  SKILL_NAME,
  SOURCE_SKILL_DIR,
  pathExistsOrSymlink,
  removeExisting
} from './fs-utils.mjs';
import { getAntigravityPluginDir, getHerdrModDir } from './targets.mjs';

export const SOURCE_ANTIGRAVITY_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'antigravity');
export const SOURCE_CLAUDE_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'claude-code');
export const SOURCE_CURSOR_PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'cursor');
export const SOURCE_HERDR_MOD_DIR = path.join(REPO_ROOT, 'plugins', 'herdr');

const ECOSYSTEM_SPECS = {
  antigravity: {
    sourceDir: SOURCE_ANTIGRAVITY_PLUGIN_DIR,
    manifest: 'plugin.json',
    includeMcpServer: true,
    includeSkill: false,
    defaultTargetDir: (homeDir) => getAntigravityPluginDir(homeDir)
  },
  'claude-code': {
    sourceDir: SOURCE_CLAUDE_PLUGIN_DIR,
    manifest: path.join('.claude-plugin', 'plugin.json'),
    includeMcpServer: true,
    includeSkill: true
  },
  cursor: {
    sourceDir: SOURCE_CURSOR_PLUGIN_DIR,
    manifest: path.join('.cursor-plugin', 'plugin.json'),
    includeMcpServer: true,
    includeSkill: true
  },
  herdr: {
    sourceDir: SOURCE_HERDR_MOD_DIR,
    manifest: 'mod.toml',
    includeMcpServer: false,
    includeSkill: false,
    defaultTargetDir: (homeDir, platform, env) => getHerdrModDir(homeDir, platform, env)
  }
};

export const VALID_ECOSYSTEMS = Object.keys(ECOSYSTEM_SPECS);

function materializeStandaloneServer(serverDir, sourceSkillDir) {
  fs.mkdirSync(serverDir, { recursive: true });
  const scriptsDir = path.join(sourceSkillDir, 'scripts');
  for (const file of ['mcp-server.mjs', 'event-store.mjs']) {
    const src = path.join(scriptsDir, file);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(serverDir, file));
    }
  }
  const uiSrc = path.join(scriptsDir, 'ui');
  if (fs.existsSync(uiSrc)) {
    fs.cpSync(uiSrc, path.join(serverDir, 'ui'), { recursive: true, force: true });
  }
  // Clean up legacy server/shared directory if upgrading from an older installation
  const legacyShared = path.join(serverDir, 'shared');
  if (fs.existsSync(legacyShared)) {
    fs.rmSync(legacyShared, { recursive: true, force: true });
  }
}

export function installEcosystemPlugin({
  ecosystem,
  targetDir,
  sourceDir = null,
  sourceSkillDir = SOURCE_SKILL_DIR,
  force = false
}) {
  const spec = ECOSYSTEM_SPECS[ecosystem];
  if (!spec) {
    throw new Error(`Unknown plugin ecosystem "${ecosystem}". Valid values: ${VALID_ECOSYSTEMS.join(', ')}`);
  }

  const resolvedSource = sourceDir || spec.sourceDir;
  if (!fs.existsSync(path.join(resolvedSource, spec.manifest))) {
    throw new Error(`Source ${ecosystem} plugin not found at ${resolvedSource}`);
  }
  const resolvedTarget = targetDir || (spec.defaultTargetDir ? spec.defaultTargetDir() : null);
  if (!resolvedTarget) {
    throw new Error(`Missing targetDir for "${ecosystem}" plugin export`);
  }

  fs.mkdirSync(path.dirname(resolvedTarget), { recursive: true });
  let existed = false;
  if (pathExistsOrSymlink(resolvedTarget)) {
    existed = true;
    const isSymlink = fs.lstatSync(resolvedTarget).isSymbolicLink();
    const isManaged = isSymlink || fs.existsSync(path.join(resolvedTarget, spec.manifest));
    if (!force && !isManaged) {
      throw new Error(`Plugin target already exists at ${resolvedTarget}. Re-run with --force or uninstall first.`);
    }
    if (isSymlink) removeExisting(resolvedTarget);
  }

  fs.cpSync(resolvedSource, resolvedTarget, { recursive: true, force: true });

  if (spec.includeMcpServer) {
    materializeStandaloneServer(path.join(resolvedTarget, 'server'), sourceSkillDir);
  }
  if (spec.includeSkill) {
    fs.cpSync(sourceSkillDir, path.join(resolvedTarget, 'skills', SKILL_NAME), { recursive: true, force: true });
  }

  const manifestFile = path.join(resolvedTarget, spec.manifest);
  return {
    ecosystem,
    action: existed ? 'updated' : 'installed',
    mode: 'copy',
    sourceDir: resolvedSource,
    targetDir: resolvedTarget,
    manifestFile,
    ...(ecosystem === 'antigravity' ? { pluginFile: manifestFile } : {}),
    ...(ecosystem === 'herdr' ? { modFile: manifestFile } : {})
  };
}

function uninstallTarget(targetDir) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

export function installAntigravityPlugin({
  sourcePluginDir = SOURCE_ANTIGRAVITY_PLUGIN_DIR,
  sourceSkillDir = SOURCE_SKILL_DIR,
  targetDir = getAntigravityPluginDir(),
  force = false
} = {}) {
  return installEcosystemPlugin({
    ecosystem: 'antigravity',
    sourceDir: sourcePluginDir,
    sourceSkillDir,
    targetDir,
    force
  });
}

export function uninstallAntigravityPlugin({ targetDir = getAntigravityPluginDir() } = {}) {
  return uninstallTarget(targetDir);
}

export function installHerdrMod({
  sourceDir = SOURCE_HERDR_MOD_DIR,
  targetDir = getHerdrModDir(),
  force = false
} = {}) {
  return installEcosystemPlugin({
    ecosystem: 'herdr',
    sourceDir,
    targetDir,
    force
  });
}

export function uninstallHerdrMod({ targetDir = getHerdrModDir() } = {}) {
  return uninstallTarget(targetDir);
}
