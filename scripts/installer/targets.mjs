import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { SKILL_NAME, getAppDataDir, samePath } from './fs-utils.mjs';

export const RULE_START_MARKER = '<!-- agent-dispatch:start -->';
export const RULE_END_MARKER = '<!-- agent-dispatch:end -->';

export const GENERIC_RULE_TEXT =
  'For non-trivial code implementation tasks in a workspace (excluding pure Q&A, single-line quick fixes, or when the user explicitly asks you to edit directly), load and follow the `agent-dispatch` skill: design the implementation plan first, detect local coding agents, prompt the user to select an executor, dispatch implementation, and independently review & verify the result.';

export const MANAGED_RULE_BLOCK = `${RULE_START_MARKER}
## agent-dispatch
${GENERIC_RULE_TEXT}
${RULE_END_MARKER}`;

export const ANTIGRAVITY_RULE_CONTENT = `---
trigger: always_on
---
${GENERIC_RULE_TEXT}
`;

export const CURSOR_RULE_CONTENT = `---
description: Plan, dispatch implementation to a user-selected local coding agent, and independently review & verify the result.
alwaysApply: true
---
${GENERIC_RULE_TEXT}
`;

const TARGET_SPECS = [
  {
    id: 'agents',
    label: 'Cross-Agent Standard (~/.agents)',
    alwaysInclude: true,
    globalSkill: ['.agents', 'skills', SKILL_NAME],
    projectSkill: ['.agents', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.agents', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  },
  {
    id: 'claude',
    label: 'Claude Code (~/.claude)',
    detectPaths: [['.claude']],
    globalSkill: ['.claude', 'skills', SKILL_NAME],
    projectSkill: ['.claude', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.claude', 'CLAUDE.md'] },
    projectRule: { kind: 'block', segments: ['CLAUDE.md'] }
  },
  {
    id: 'codex',
    label: 'Codex CLI (~/.codex)',
    detectPaths: [['.codex']],
    globalSkill: ['.codex', 'skills', SKILL_NAME],
    projectSkill: ['.agents', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.codex', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  },
  {
    id: 'antigravity',
    label: 'Antigravity (~/.gemini/config)',
    detectPaths: [['.gemini', 'config'], ['.gemini', 'antigravity']],
    globalSkill: ['.gemini', 'config', 'skills', SKILL_NAME],
    projectSkill: ['.agents', 'skills', SKILL_NAME],
    globalRule: { kind: 'file', segments: ['.gemini', 'config', 'rules', `${SKILL_NAME}.md`], content: ANTIGRAVITY_RULE_CONTENT },
    projectRule: { kind: 'file', segments: ['.agents', 'rules', `${SKILL_NAME}.md`], content: ANTIGRAVITY_RULE_CONTENT }
  },
  {
    id: 'opencode',
    label: 'OpenCode (~/.config/opencode)',
    detectPaths: [['.config', 'opencode']],
    globalSkill: ['.config', 'opencode', 'skills', SKILL_NAME],
    projectSkill: ['.opencode', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.config', 'opencode', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  },
  {
    id: 'pi',
    label: 'pi (~/.pi/agent)',
    sharesGlobalAgentsDir: true,
    detectPaths: [['.pi']],
    globalSkill: ['.pi', 'agent', 'skills', SKILL_NAME],
    projectSkill: ['.pi', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.pi', 'agent', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  },
  {
    id: 'omp',
    label: 'omp (~/.omp/agent)',
    sharesGlobalAgentsDir: true,
    detectPaths: [['.omp']],
    globalSkill: ['.omp', 'agent', 'skills', SKILL_NAME],
    projectSkill: ['.omp', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.omp', 'agent', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI (~/.copilot)',
    detectPaths: [['.copilot']],
    globalSkill: ['.copilot', 'skills', SKILL_NAME],
    projectSkill: ['.github', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.copilot', 'copilot-instructions.md'] },
    projectRule: { kind: 'block', segments: ['.github', 'copilot-instructions.md'] }
  },
  {
    id: 'qwen',
    label: 'Qwen Code (~/.qwen)',
    detectPaths: [['.qwen']],
    globalSkill: ['.qwen', 'skills', SKILL_NAME],
    projectSkill: ['.qwen', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.qwen', 'QWEN.md'] },
    projectRule: { kind: 'block', segments: ['QWEN.md'] }
  },
  {
    id: 'cursor',
    label: 'Cursor (~/.cursor)',
    detectPaths: [['.cursor']],
    globalSkill: ['.cursor', 'skills', SKILL_NAME],
    projectSkill: ['.cursor', 'skills', SKILL_NAME],
    globalRule: {
      kind: 'unsupported',
      reason: 'Cursor global rules are managed in Cursor Settings UI; use --project --agent cursor for .cursor/rules/agent-dispatch.mdc'
    },
    projectRule: { kind: 'file', segments: ['.cursor', 'rules', `${SKILL_NAME}.mdc`], content: CURSOR_RULE_CONTENT }
  },
  {
    id: 'workbuddy',
    label: 'WorkBuddy (~/.workbuddy-ai)',
    detectPaths: [['.workbuddy-ai']],
    globalSkill: ['.workbuddy-ai', 'skills', SKILL_NAME],
    projectSkill: ['.workbuddy', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.workbuddy-ai', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  },
  {
    id: 'codebuddy',
    label: 'CodeBuddy (~/.codebuddy)',
    detectPaths: [['.codebuddy']],
    globalSkill: ['.codebuddy', 'skills', SKILL_NAME],
    projectSkill: ['.codebuddy', 'skills', SKILL_NAME],
    globalRule: { kind: 'block', segments: ['.codebuddy', 'AGENTS.md'] },
    projectRule: { kind: 'block', segments: ['AGENTS.md'] }
  }
];

function materializeRule(spec, baseDir) {
  if (spec.kind === 'unsupported') return spec;
  return {
    kind: spec.kind,
    path: path.join(baseDir, ...spec.segments),
    content: spec.content || MANAGED_RULE_BLOCK
  };
}

export const AGENT_TARGETS = TARGET_SPECS.map((spec) => ({
  id: spec.id,
  label: spec.label,
  alwaysInclude: Boolean(spec.alwaysInclude),
  sharesGlobalAgentsDir: Boolean(spec.sharesGlobalAgentsDir),
  detect: (homeDir) =>
    spec.alwaysInclude ? true : (spec.detectPaths || []).some((segs) => fs.existsSync(path.join(homeDir, ...segs))),
  globalSkillDir: (homeDir) => path.join(homeDir, ...spec.globalSkill),
  projectSkillDir: (wsDir) => path.join(wsDir, ...spec.projectSkill),
  globalRule: (homeDir) => materializeRule(spec.globalRule, homeDir),
  projectRule: (wsDir) => materializeRule(spec.projectRule, wsDir)
}));

export const AGENT_TARGET_MAP = new Map(AGENT_TARGETS.map((t) => [t.id, t]));
export const VALID_AGENT_IDS = AGENT_TARGETS.map((t) => t.id);

export function getDefaultTargetDir(homeDir = os.homedir()) {
  return AGENT_TARGET_MAP.get('agents').globalSkillDir(homeDir);
}

export function getWorkspaceTargetDir(workspaceDir = process.cwd()) {
  return AGENT_TARGET_MAP.get('agents').projectSkillDir(path.resolve(workspaceDir));
}

export function getAntigravityPluginDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'config', 'plugins', SKILL_NAME);
}

export function getHerdrModDir(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const isDefaultHome = samePath(path.resolve(homeDir), path.resolve(os.homedir()));
  const base = platform === 'darwin'
    ? ((isDefaultHome ? env.XDG_CONFIG_HOME : (env !== process.env ? env.XDG_CONFIG_HOME : null)) || path.join(homeDir, '.config'))
    : getAppDataDir(homeDir, platform, env);
  return path.join(base, 'herdr', 'gpui-mods', SKILL_NAME);
}

export function detectHerdrInstalled(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const herdrConfigRoot = path.dirname(path.dirname(getHerdrModDir(homeDir, platform, env)));
  const isDefaultHome = samePath(path.resolve(homeDir), path.resolve(os.homedir()));
  const inHerdrEnv = (isDefaultHome || env !== process.env) && (env.HERDR_ENV === '1' || Boolean(env.HC_TERMINAL_ID));
  return fs.existsSync(herdrConfigRoot) || inHerdrEnv;
}

export function detectHostAgents(homeDir = os.homedir()) {
  return AGENT_TARGETS.filter((t) => t.alwaysInclude || t.detect(homeDir)).map((t) => t.id);
}

export function parseAgentList(rawList) {
  const tokens = [];
  for (const item of rawList) {
    for (const part of String(item).split(',')) {
      const id = part.trim().toLowerCase();
      if (id) tokens.push(id);
    }
  }
  if (tokens.includes('all')) return [...VALID_AGENT_IDS];
  const unique = [];
  for (const id of tokens) {
    if (!AGENT_TARGET_MAP.has(id)) {
      throw new Error(`Unknown agent target "${id}". Valid values: all, ${VALID_AGENT_IDS.join(', ')}`);
    }
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}

export function hasRuleInstalled(ruleSpec) {
  if (!ruleSpec || ruleSpec.kind === 'unsupported' || !ruleSpec.path) return false;
  if (!fs.existsSync(ruleSpec.path)) return false;
  if (ruleSpec.kind === 'file') return true;
  try {
    const text = fs.readFileSync(ruleSpec.path, 'utf8');
    return text.includes(RULE_START_MARKER) && text.includes(RULE_END_MARKER);
  } catch {
    return false;
  }
}
