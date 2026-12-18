import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderMonitorHtml } from '../../skills/agent-dispatch/scripts/ui/render.mjs';
import {
  SOURCE_SKILL_DIR,
  isEphemeralSourceDir,
  isLinkToSource,
  pathExistsOrSymlink,
  pathKey,
  removeExisting,
  removeFencedBlock,
  upsertFencedBlock
} from './fs-utils.mjs';
import {
  AGENT_TARGETS,
  AGENT_TARGET_MAP,
  ANTIGRAVITY_RULE_CONTENT,
  MANAGED_RULE_BLOCK,
  detectHostAgents,
  getDefaultTargetDir,
  hasRuleInstalled,
  parseAgentList
} from './targets.mjs';

const MANAGED_BLOCK_RE = /<!-- agent-dispatch:start -->[\s\S]*?<!-- agent-dispatch:end -->/m;

function isManagedSkillTarget(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) return true;
    return fs.existsSync(path.join(targetPath, 'SKILL.md'));
  } catch {
    return false;
  }
}

export function resolveInstallPlan(opts, { homeDir = os.homedir() } = {}) {
  if (opts.target) {
    return {
      scope: 'custom',
      selectedAgents: ['custom'],
      skillTargets: [{ id: 'custom', agents: ['custom'], targetDir: opts.target }],
      ruleTargets: [
        {
          id: 'custom',
          agents: ['custom'],
          kind: 'block',
          rulePath: path.join(homeDir, '.agents', 'AGENTS.md'),
          content: MANAGED_RULE_BLOCK
        }
      ]
    };
  }

  const scope = opts.workspace ? 'workspace' : 'global';

  if (opts.uninstall && opts.agents.length === 0) {
    const skillByPath = new Map();
    const ruleByPath = new Map();
    const selectedSet = new Set();

    for (const def of AGENT_TARGETS) {
      const skillDir = scope === 'workspace' ? def.projectSkillDir(opts.workspace) : def.globalSkillDir(homeDir);
      if (pathExistsOrSymlink(skillDir)) {
        selectedSet.add(def.id);
        const sKey = pathKey(skillDir);
        if (!skillByPath.has(sKey)) {
          skillByPath.set(sKey, { id: def.id, agents: [def.id], targetDir: skillDir });
        } else {
          skillByPath.get(sKey).agents.push(def.id);
        }
      }

      if (opts.withRule || opts.removeRule) {
        const ruleSpec = scope === 'workspace' ? def.projectRule(opts.workspace) : def.globalRule(homeDir);
        if (hasRuleInstalled(ruleSpec)) {
          selectedSet.add(def.id);
          const rKey = pathKey(ruleSpec.path);
          if (!ruleByPath.has(rKey)) {
            ruleByPath.set(rKey, {
              id: def.id,
              agents: [def.id],
              kind: ruleSpec.kind,
              rulePath: ruleSpec.path,
              content: ruleSpec.content
            });
          } else {
            ruleByPath.get(rKey).agents.push(def.id);
          }
        }
      }
    }

    const defaultDef = AGENT_TARGET_MAP.get('agents');
    if (skillByPath.size === 0) {
      const defaultSkillDir = scope === 'workspace' ? defaultDef.projectSkillDir(opts.workspace) : defaultDef.globalSkillDir(homeDir);
      skillByPath.set(pathKey(defaultSkillDir), { id: 'agents', agents: ['agents'], targetDir: defaultSkillDir });
    }
    if ((opts.withRule || opts.removeRule) && ruleByPath.size === 0) {
      const defaultRule = scope === 'workspace' ? defaultDef.projectRule(opts.workspace) : defaultDef.globalRule(homeDir);
      ruleByPath.set(pathKey(defaultRule.path), {
        id: 'agents',
        agents: ['agents'],
        kind: defaultRule.kind,
        rulePath: defaultRule.path,
        content: defaultRule.content
      });
    }

    return {
      scope,
      selectedAgents: selectedSet.size > 0 ? Array.from(selectedSet) : ['agents'],
      skillTargets: Array.from(skillByPath.values()),
      ruleTargets: Array.from(ruleByPath.values())
    };
  }

  const selectedIds = opts.agents.length > 0
    ? parseAgentList(opts.agents)
    : (scope === 'workspace' ? ['agents'] : detectHostAgents(homeDir));

  const skillByPath = new Map();
  const ruleByPath = new Map();
  const unsupportedRules = [];

  const includesGlobalAgents = scope === 'global' && selectedIds.includes('agents');
  const sharedGlobalAgentsSkillDir = AGENT_TARGET_MAP.get('agents').globalSkillDir(homeDir);

  for (const id of selectedIds) {
    const def = AGENT_TARGET_MAP.get(id);
    const skillDir = scope === 'workspace'
      ? def.projectSkillDir(opts.workspace)
      : (includesGlobalAgents && def.sharesGlobalAgentsDir ? sharedGlobalAgentsSkillDir : def.globalSkillDir(homeDir));
    const sKey = pathKey(skillDir);
    if (!skillByPath.has(sKey)) {
      skillByPath.set(sKey, { id, agents: [id], targetDir: skillDir });
    } else {
      skillByPath.get(sKey).agents.push(id);
    }

    const ruleSpec = scope === 'workspace' ? def.projectRule(opts.workspace) : def.globalRule(homeDir);
    if (ruleSpec.kind === 'unsupported') {
      unsupportedRules.push({ id, agents: [id], kind: 'unsupported', reason: ruleSpec.reason });
    } else {
      const rKey = pathKey(ruleSpec.path);
      if (!ruleByPath.has(rKey)) {
        ruleByPath.set(rKey, {
          id,
          agents: [id],
          kind: ruleSpec.kind,
          rulePath: ruleSpec.path,
          content: ruleSpec.content
        });
      } else {
        ruleByPath.get(rKey).agents.push(id);
      }
    }
  }

  return {
    scope,
    selectedAgents: selectedIds,
    skillTargets: Array.from(skillByPath.values()),
    ruleTargets: [...Array.from(ruleByPath.values()), ...unsupportedRules]
  };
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
  const useCopy = copy !== undefined ? copy : true;
  const allowAutoUpdate = autoUpdate !== undefined ? autoUpdate : useCopy;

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
      throw new Error(`Target already exists at ${targetDir}. Re-run with --force or uninstall first.`);
    }
    removeExisting(targetDir);
  }

  const action = existed ? 'updated' : 'installed';

  const writeLegacyUiCompat = (dir) => {
    const uiDir = path.join(dir, 'scripts', 'ui');
    if (!fs.existsSync(path.join(uiDir, 'shell.html'))) return;
    try {
      fs.writeFileSync(path.join(uiDir, 'app.html'), renderMonitorHtml(), 'utf8');
    } catch {
      // non-fatal compatibility artifact
    }
  };

  if (useCopy) {
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    writeLegacyUiCompat(targetDir);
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
    writeLegacyUiCompat(targetDir);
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

export function uninstallSkill({ targetDir = getDefaultTargetDir() } = {}) {
  if (!pathExistsOrSymlink(targetDir)) {
    return { action: 'not-installed', targetDir };
  }
  removeExisting(targetDir);
  return { action: 'uninstalled', targetDir };
}

export function installRule({
  rulePath,
  kind = 'block',
  content = kind === 'file' ? ANTIGRAVITY_RULE_CONTENT : MANAGED_RULE_BLOCK,
  reason = null
} = {}) {
  if (kind === 'unsupported') return { action: 'skipped', kind, reason };
  if (!rulePath) throw new Error('Missing rulePath');

  if (kind === 'file') {
    fs.mkdirSync(path.dirname(rulePath), { recursive: true });
    const existed = fs.existsSync(rulePath);
    if (existed && fs.readFileSync(rulePath, 'utf8') === content) {
      return { action: 'already-configured', kind, rulePath };
    }
    fs.writeFileSync(rulePath, content, 'utf8');
    return { action: existed ? 'updated' : 'installed', kind, rulePath };
  }

  const action = upsertFencedBlock(rulePath, MANAGED_BLOCK_RE, content);
  return { action, kind, rulePath };
}

export function uninstallRule({ rulePath, kind = 'block', reason = null } = {}) {
  if (kind === 'unsupported') return { action: 'skipped', kind, reason };
  if (!rulePath || !pathExistsOrSymlink(rulePath)) {
    return { action: 'not-installed', kind, rulePath };
  }
  if (kind === 'file') {
    fs.rmSync(rulePath, { force: true });
    return { action: 'uninstalled', kind, rulePath, fileRemoved: true };
  }
  const res = removeFencedBlock(rulePath, MANAGED_BLOCK_RE);
  return { ...res, kind, rulePath };
}
