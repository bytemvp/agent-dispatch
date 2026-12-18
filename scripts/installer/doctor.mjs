import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { SOURCE_SKILL_DIR, pathExistsOrSymlink } from './fs-utils.mjs';
import { MCP_CLIENT_TARGETS, isMcpClientConfigured } from './mcp-clients.mjs';
import {
  AGENT_TARGETS,
  detectHerdrInstalled,
  getAntigravityPluginDir,
  getHerdrModDir,
  hasRuleInstalled
} from './targets.mjs';

export async function runWorkerDetect({ skillDir = SOURCE_SKILL_DIR, cwd = process.cwd() } = {}) {
  const runnerPath = path.join(skillDir, 'scripts', 'dispatch.mjs');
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

export async function runDoctor({
  homeDir = os.homedir(),
  cwd = process.cwd(),
  platform = process.platform,
  env = process.env
} = {}) {
  const workspaceDir = path.resolve(cwd);

  const hosts = AGENT_TARGETS.map((def) => {
    const globalDir = def.globalSkillDir(homeDir);
    const projectDir = def.projectSkillDir(workspaceDir);
    const globalRule = def.globalRule(homeDir);
    const projectRule = def.projectRule(workspaceDir);
    return {
      id: def.id,
      label: def.label,
      detected: def.alwaysInclude || def.detect(homeDir),
      installedGlobal: pathExistsOrSymlink(globalDir),
      installedProject: pathExistsOrSymlink(projectDir),
      ruleGlobal: hasRuleInstalled(globalRule),
      ruleProject: hasRuleInstalled(projectRule),
      globalSkillDir: globalDir
    };
  });

  const agDir = getAntigravityPluginDir(homeDir);
  const herdrDir = getHerdrModDir(homeDir, platform, env);
  const plugins = [
    {
      id: 'antigravity',
      detected: hosts.find((h) => h.id === 'antigravity')?.detected || false,
      installed: pathExistsOrSymlink(agDir),
      targetDir: agDir
    },
    {
      id: 'herdr',
      detected: detectHerdrInstalled(homeDir, platform, env),
      installed: pathExistsOrSymlink(herdrDir),
      targetDir: herdrDir
    }
  ];

  const mcpClients = MCP_CLIENT_TARGETS.map((c) => ({
    id: c.id,
    label: c.label,
    detected: c.detect(homeDir, platform, env),
    configured: isMcpClientConfigured(c, { homeDir, platform, env }),
    configPath: c.configPath(homeDir, platform, env)
  }));

  let workers = null;
  try {
    workers = await runWorkerDetect({ skillDir: SOURCE_SKILL_DIR, cwd: workspaceDir });
  } catch (err) {
    workers = { error: err.message };
  }

  return {
    ok: true,
    homeDir,
    cwd: workspaceDir,
    hosts,
    agents: hosts,
    plugins,
    mcpClients,
    workers
  };
}
