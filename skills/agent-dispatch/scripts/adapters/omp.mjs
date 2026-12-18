import crypto from 'node:crypto';

import { extractPiLiveEvents, parsePiOutput } from './pi.mjs';

export const ompAdapter = {
  id: 'omp',
  label: 'omp',
  command: 'omp',
  description: 'omp coding agent (headless JSON mode with deterministic session resume)',
  supportsResume: true,

  buildInvocation({
    agentEntry,
    promptFile,
    permissionMode = 'workspace-write',
    isResume = false,
    sessionId = null
  }) {
    const profile = agentEntry.profile || {};
    const model = profile.model || null;
    const provider = profile.provider || null;
    const thinking = profile.thinking || null;
    const preset = profile.preset || null;
    const ompProfile = profile.ompProfile || null;
    const extraArgs = Array.isArray(profile.extraArgs) ? profile.extraArgs.map(String) : [];
    const effectivePerm = profile.permissionMode || permissionMode || 'workspace-write';

    const shortInstruction = isResume
      ? 'Address all review findings in the attached feedback file and re-verify your changes.'
      : 'Execute all instructions in the attached prompt file and verify your changes.';

    const activeSessionId = (sessionId || crypto.randomUUID()).toLowerCase();
    const permFlags = effectivePerm === 'danger-full-access'
      ? ['--approval-mode', 'yolo']
      : ['--auto-approve'];
    const args = [
      '-p',
      '--mode',
      'json',
      '--no-pty',
      '--session-id',
      activeSessionId,
      ...permFlags
    ];
    if (provider) args.push('--provider', provider);
    if (model) args.push('--model', model);
    if (thinking) args.push('--thinking', thinking);
    if (preset) args.push('--preset', preset);
    if (ompProfile) args.push('--profile', ompProfile);
    if (extraArgs.length) args.push(...extraArgs);
    args.push(`@${promptFile}`, shortInstruction);
    return {
      args,
      stdinText: null,
      sessionId: activeSessionId,
      usesLastMessageFile: false
    };
  },

  parseAdapterOutput: parsePiOutput,
  extractLiveEvents: extractPiLiveEvents
};
