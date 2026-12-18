#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseArgs, printHelp, runCli } from './cli.mjs';
import { runDoctor, runWorkerDetect } from './installer/doctor.mjs';
import { SKILL_NAME, isEphemeralSourceDir } from './installer/fs-utils.mjs';
import {
  MCP_CLIENT_TARGETS,
  MCP_TOML_END_MARKER,
  MCP_TOML_START_MARKER,
  VALID_MCP_CLIENT_IDS,
  detectMcpClients,
  installMcpClientConfig,
  uninstallMcpClientConfig
} from './installer/mcp-clients.mjs';
import {
  SOURCE_ANTIGRAVITY_PLUGIN_DIR,
  SOURCE_CLAUDE_PLUGIN_DIR,
  SOURCE_CURSOR_PLUGIN_DIR,
  SOURCE_HERDR_MOD_DIR,
  VALID_ECOSYSTEMS,
  installAntigravityPlugin,
  installEcosystemPlugin,
  installHerdrMod,
  uninstallAntigravityPlugin,
  uninstallHerdrMod
} from './installer/plugins.mjs';
import {
  installRule,
  installSkill,
  resolveInstallPlan,
  uninstallRule,
  uninstallSkill
} from './installer/skills.mjs';
import {
  AGENT_TARGETS,
  ANTIGRAVITY_RULE_CONTENT,
  CURSOR_RULE_CONTENT,
  GENERIC_RULE_TEXT,
  MANAGED_RULE_BLOCK,
  RULE_END_MARKER,
  RULE_START_MARKER,
  VALID_AGENT_IDS,
  detectHerdrInstalled,
  detectHostAgents,
  getAntigravityPluginDir,
  getDefaultTargetDir,
  getHerdrModDir,
  getWorkspaceTargetDir
} from './installer/targets.mjs';

export {
  AGENT_TARGETS,
  ANTIGRAVITY_RULE_CONTENT,
  CURSOR_RULE_CONTENT,
  GENERIC_RULE_TEXT,
  MANAGED_RULE_BLOCK,
  MCP_CLIENT_TARGETS,
  MCP_TOML_END_MARKER,
  MCP_TOML_START_MARKER,
  RULE_END_MARKER,
  RULE_START_MARKER,
  SKILL_NAME,
  SOURCE_ANTIGRAVITY_PLUGIN_DIR,
  SOURCE_CLAUDE_PLUGIN_DIR,
  SOURCE_CURSOR_PLUGIN_DIR,
  SOURCE_HERDR_MOD_DIR,
  VALID_AGENT_IDS,
  VALID_ECOSYSTEMS,
  VALID_MCP_CLIENT_IDS,
  detectHerdrInstalled,
  detectHostAgents,
  detectMcpClients,
  getAntigravityPluginDir,
  getDefaultTargetDir,
  getHerdrModDir,
  getWorkspaceTargetDir,
  installAntigravityPlugin,
  installEcosystemPlugin,
  installHerdrMod,
  installMcpClientConfig,
  installRule,
  installSkill,
  isEphemeralSourceDir,
  parseArgs,
  printHelp,
  resolveInstallPlan,
  runCli,
  runDoctor,
  runWorkerDetect,
  uninstallAntigravityPlugin,
  uninstallHerdrMod,
  uninstallMcpClientConfig,
  uninstallRule,
  uninstallSkill
};

const __filename = fileURLToPath(import.meta.url);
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
  runCli().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}
