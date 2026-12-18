#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  SKILL_NAME,
  SOURCE_SKILL_DIR,
  pathExistsOrSymlink
} from './installer/fs-utils.mjs';
import {
  MCP_CLIENT_MAP,
  VALID_MCP_CLIENT_IDS,
  detectMcpClients,
  installMcpClientConfig,
  parseMcpClientList,
  uninstallMcpClientConfig
} from './installer/mcp-clients.mjs';
import {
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
  VALID_AGENT_IDS,
  detectHerdrInstalled,
  getAntigravityPluginDir,
  getHerdrModDir
} from './installer/targets.mjs';
import { runDoctor, runWorkerDetect } from './installer/doctor.mjs';

const __filename = fileURLToPath(import.meta.url);

export const DISPATCH_SUBCOMMANDS = new Set([
  'ui',
  'mcp',
  'detect',
  'abort',
  'events',
  'run',
  'run-batch',
  'diff',
  'worktree-apply',
  'worktree-clean',
  'batch-apply',
  'batch-clean'
]);

const SETUP_SUBCOMMANDS = new Set(['install', 'uninstall', 'doctor', 'export']);

export function parseArgs(argv, {
  homeDir = os.homedir(),
  cwd = process.cwd(),
  platform = process.platform,
  env = process.env
} = {}) {
  const args = [...argv];
  let command = 'install';

  if (args.length > 0 && !args[0].startsWith('-')) {
    if (DISPATCH_SUBCOMMANDS.has(args[0])) {
      return { command: 'dispatch', dispatchArgs: args, help: false };
    }
    if (SETUP_SUBCOMMANDS.has(args[0])) {
      command = args.shift();
    } else {
      throw new Error(`Unknown command: ${args[0]}. Run "agent-dispatch --help" for usage.`);
    }
  }

  const opts = {
    command,
    target: null,
    workspace: null,
    agents: [],
    mcpClients: [],
    uninstall: command === 'uninstall',
    copy: undefined,
    link: false,
    force: false,
    withRule: false,
    removeRule: false,
    withMcp: false,
    removeMcp: false,
    exportPlugin: null,
    plugin: true,
    detect: true,
    doctor: command === 'doctor',
    listAgents: false,
    help: false
  };

  if (command === 'export') {
    const ecosystem = args[0];
    const outDir = args[1];
    if (!ecosystem || ecosystem === '-h' || ecosystem === '--help') {
      opts.help = true;
      return opts;
    }
    if (!outDir || ecosystem.startsWith('-') || outDir.startsWith('-')) {
      throw new Error(`Usage: agent-dispatch export <${VALID_ECOSYSTEMS.join('|')}> <target-dir> [--force]`);
    }
    opts.exportPlugin = { ecosystem: ecosystem.toLowerCase(), targetDir: path.resolve(cwd, outDir) };
    for (let i = 2; i < args.length; i += 1) {
      if (args[i] === '--force') opts.force = true;
      else if (args[i] === '-h' || args[i] === '--help') opts.help = true;
      else throw new Error(`Unknown argument for export: ${args[i]}`);
    }
    return opts;
  }

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--uninstall') {
      opts.uninstall = true;
      opts.command = 'uninstall';
    } else if (arg === '--copy') {
      opts.copy = true;
    } else if (arg === '--link') {
      opts.link = true;
      opts.copy = false;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--rule' || arg === '--with-rule') {
      opts.withRule = true;
    } else if (arg === '--remove-rule') {
      opts.removeRule = true;
    } else if (arg === '--mcp') {
      opts.withMcp = true;
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        opts.mcpClients.push(next);
        i += 1;
      }
    } else if (arg === '--with-mcp') {
      opts.withMcp = true;
    } else if (arg === '--remove-mcp') {
      opts.removeMcp = true;
    } else if (arg === '--mcp-client' || arg === '--mcp-clients') {
      if (!args[i + 1] || args[i + 1].startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts.mcpClients.push(args[i + 1]);
      i += 1;
    } else if (arg === '--no-plugin') {
      opts.plugin = false;
    } else if (arg === '--export-plugin') {
      const ecosystem = args[i + 1];
      const outDir = args[i + 2];
      if (!ecosystem || ecosystem.startsWith('-') || !outDir || outDir.startsWith('-')) {
        throw new Error(`Usage: --export-plugin <${VALID_ECOSYSTEMS.join('|')}> <target-dir>`);
      }
      opts.command = 'export';
      opts.exportPlugin = { ecosystem: ecosystem.toLowerCase(), targetDir: path.resolve(cwd, outDir) };
      i += 2;
    } else if (arg === '--no-detect') {
      opts.detect = false;
    } else if (arg === '--list-agents') {
      opts.listAgents = true;
      opts.doctor = true;
    } else if (arg === '--agent' || arg === '--agents') {
      if (!args[i + 1] || args[i + 1].startsWith('-')) {
        throw new Error(`Missing value for ${arg}`);
      }
      opts.agents.push(args[i + 1]);
      i += 1;
    } else if (arg === '--project' || arg === '--workspace') {
      const next = args[i + 1];
      if (next && !next.startsWith('-')) {
        opts.workspace = path.resolve(cwd, next);
        i += 1;
      } else {
        opts.workspace = path.resolve(cwd);
      }
    } else if (arg === '--target') {
      if (!args[i + 1]) throw new Error('Missing value for --target');
      opts.target = path.resolve(cwd, args[i + 1]);
      i += 1;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (opts.target && opts.workspace) throw new Error('Cannot specify both --target and --project');
  if (opts.target && opts.agents.length > 0) throw new Error('Cannot specify both --target and --agent');

  const plan = resolveInstallPlan(opts, { homeDir });
  const pluginTargets = [];

  const shouldManageAgPlugin =
    plan.scope === 'global' &&
    opts.plugin !== false &&
    (plan.selectedAgents.includes('antigravity') ||
      (opts.uninstall && opts.agents.length === 0 && pathExistsOrSymlink(getAntigravityPluginDir(homeDir))));
  if (shouldManageAgPlugin) {
    pluginTargets.push({ id: 'antigravity', targetDir: getAntigravityPluginDir(homeDir) });
  }

  const shouldManageHerdrMod =
    plan.scope === 'global' &&
    opts.plugin !== false &&
    opts.agents.length === 0 &&
    (detectHerdrInstalled(homeDir, platform, env) ||
      (opts.uninstall && pathExistsOrSymlink(getHerdrModDir(homeDir, platform, env))));
  if (shouldManageHerdrMod) {
    pluginTargets.push({ id: 'herdr', targetDir: getHerdrModDir(homeDir, platform, env) });
  }

  if (opts.mcpClients.length > 0 && !opts.removeMcp && !opts.uninstall) {
    opts.withMcp = true;
  }
  const selectedMcpClients = (opts.withMcp || opts.removeMcp)
    ? (opts.mcpClients.length > 0
        ? parseMcpClientList(opts.mcpClients)
        : detectMcpClients({ homeDir, platform, env }))
    : [];
  const mcpTargets = selectedMcpClients.map((id) => {
    const def = MCP_CLIENT_MAP.get(id);
    return {
      id: def.id,
      label: def.label,
      kind: def.kind,
      containerKey: def.containerKey || null,
      includeType: Boolean(def.includeType),
      configPath: def.configPath(homeDir, platform, env)
    };
  });

  return {
    ...opts,
    scope: plan.scope,
    selectedAgents: plan.selectedAgents,
    skillTargets: plan.skillTargets,
    ruleTargets: plan.ruleTargets,
    pluginTargets,
    selectedMcpClients,
    mcpTargets,
    target: plan.skillTargets[0]?.targetDir || null,
    detectCwd: opts.workspace || path.resolve(cwd)
  };
}

export function printHelp() {
  console.log(`Usage:
  npx @bytemvp/agent-dispatch [command] [options]

Setup Commands:
  install (default)       Install skill + detected native plugins (Antigravity / Herdr)
  uninstall               Remove installed skill + native plugins
  doctor                  Show installed hosts, plugins, MCP configs, and worker CLIs
  export <eco> <dir>      Export standalone plugin (${VALID_ECOSYSTEMS.join(', ')})

Runtime Commands (pass-through to dispatch.mjs):
  ui                      Start / open local Web Monitor (+ Streamable HTTP /mcp)
  mcp                     Start universal stdio MCP App server
  detect                  Detect available local worker CLIs (JSON)
  abort                   Abort an active run (--run-id) or batch (--batch-id)

Common Options (for install / uninstall):
  --project [dir]         Install/uninstall in project directory (.agents/skills/${SKILL_NAME})
  --agent <list|all>      Target specific host(s): ${VALID_AGENT_IDS.join(', ')}
  --mcp [clients]         Also configure/remove desktop MCP (${VALID_MCP_CLIENT_IDS.join(', ')})
  --rule                  Also configure/remove always-on trigger rule
  --no-plugin             Skip native plugins (Antigravity plugin / Herdr mod)
  --link                  Use symlink/junction instead of copying files
  --force                 Overwrite existing unmanaged target directory
  -h, --help              Show this help message`);
}

function runPluginAction(pluginTargets, { uninstall, force }) {
  return pluginTargets.map((pt) => {
    if (uninstall) {
      const res = pt.id === 'herdr'
        ? uninstallHerdrMod({ targetDir: pt.targetDir })
        : uninstallAntigravityPlugin({ targetDir: pt.targetDir });
      return { id: pt.id, ...res };
    }
    const res = pt.id === 'herdr'
      ? installHerdrMod({ targetDir: pt.targetDir, force })
      : installAntigravityPlugin({ targetDir: pt.targetDir, force });
    return { id: pt.id, ...res };
  });
}

export async function runCli(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);

  if (opts.help) {
    printHelp();
    return;
  }

  if (opts.command === 'dispatch') {
    const dispatchPath = path.join(SOURCE_SKILL_DIR, 'scripts', 'dispatch.mjs');
    const mod = await import(pathToFileURL(dispatchPath).href);
    await mod.runDispatchCli(opts.dispatchArgs);
    return;
  }

  if (opts.exportPlugin) {
    const exported = installEcosystemPlugin({
      ecosystem: opts.exportPlugin.ecosystem,
      targetDir: opts.exportPlugin.targetDir,
      force: opts.force
    });
    console.log(JSON.stringify({ ok: true, ...exported }, null, 2));
    return;
  }

  if (opts.doctor) {
    const report = await runDoctor({ cwd: opts.detectCwd || process.cwd() });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  // Standalone removal flags (--remove-rule / --remove-mcp without uninstall)
  if (opts.removeRule && !opts.uninstall && !opts.withRule) {
    const rules = opts.ruleTargets.map((rt) => ({
      agents: rt.agents,
      ...uninstallRule({ rulePath: rt.rulePath, kind: rt.kind, reason: rt.reason })
    }));
    console.log(JSON.stringify({ ok: true, action: 'remove-rule', scope: opts.scope, selectedAgents: opts.selectedAgents, rules }, null, 2));
    return;
  }

  if (opts.removeMcp && !opts.uninstall && !opts.withMcp) {
    const mcp = opts.mcpTargets.map((mt) =>
      uninstallMcpClientConfig({ id: mt.id, configPath: mt.configPath, kind: mt.kind, containerKey: mt.containerKey })
    );
    console.log(JSON.stringify({ ok: true, action: 'remove-mcp', selectedMcpClients: opts.selectedMcpClients, mcp }, null, 2));
    return;
  }

  if (opts.uninstall) {
    const targets = opts.skillTargets.map((st) => ({
      agents: st.agents,
      ...uninstallSkill({ targetDir: st.targetDir })
    }));
    const plugins = runPluginAction(opts.pluginTargets, { uninstall: true, force: opts.force });
    const out = {
      ok: true,
      action: 'uninstall',
      scope: opts.scope,
      selectedAgents: opts.selectedAgents,
      targets,
      ...(plugins.length > 0 ? { plugins } : {})
    };
    if (opts.withRule || opts.removeRule) {
      out.rules = opts.ruleTargets.map((rt) => ({
        agents: rt.agents,
        ...uninstallRule({ rulePath: rt.rulePath, kind: rt.kind, reason: rt.reason })
      }));
    }
    if (opts.withMcp || opts.removeMcp) {
      out.mcp = opts.mcpTargets.map((mt) =>
        uninstallMcpClientConfig({ id: mt.id, configPath: mt.configPath, kind: mt.kind, containerKey: mt.containerKey })
      );
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const targets = opts.skillTargets.map((st) => ({
    agents: st.agents,
    ...installSkill({ targetDir: st.targetDir, copy: opts.copy, force: opts.force })
  }));
  const plugins = runPluginAction(opts.pluginTargets, { uninstall: false, force: opts.force });
  const out = {
    ok: true,
    action: 'install',
    scope: opts.scope,
    selectedAgents: opts.selectedAgents,
    targets,
    ...(plugins.length > 0 ? { plugins } : {})
  };

  if (opts.withRule) {
    out.rules = opts.ruleTargets.map((rt) => ({
      agents: rt.agents,
      ...installRule({ rulePath: rt.rulePath, kind: rt.kind, content: rt.content, reason: rt.reason })
    }));
  } else if (opts.removeRule) {
    out.rules = opts.ruleTargets.map((rt) => ({
      agents: rt.agents,
      ...uninstallRule({ rulePath: rt.rulePath, kind: rt.kind, reason: rt.reason })
    }));
  }

  if (opts.withMcp) {
    const primarySkillDir = targets[0]?.targetDir || SOURCE_SKILL_DIR;
    const mcpServerPath = path.join(primarySkillDir, 'scripts', 'mcp-server.mjs');
    out.mcp = opts.mcpTargets.map((mt) =>
      installMcpClientConfig({
        id: mt.id,
        configPath: mt.configPath,
        kind: mt.kind,
        containerKey: mt.containerKey,
        includeType: mt.includeType,
        mcpServerPath
      })
    );
  } else if (opts.removeMcp) {
    out.mcp = opts.mcpTargets.map((mt) =>
      uninstallMcpClientConfig({ id: mt.id, configPath: mt.configPath, kind: mt.kind, containerKey: mt.containerKey })
    );
  }

  if (opts.detect && targets[0]?.targetDir) {
    try {
      out.detected = await runWorkerDetect({ skillDir: targets[0].targetDir, cwd: opts.detectCwd });
    } catch (err) {
      out.detected = { error: err.message };
    }
  }

  console.log(JSON.stringify(out, null, 2));
}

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
