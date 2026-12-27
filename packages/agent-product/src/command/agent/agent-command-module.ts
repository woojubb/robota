import { executeAgentCommand } from './agent-command.js';
import { registeredUnlockCommand } from '../key-custody/registered-unlock-command.js';

import type {
  IAgentJobHostContext,
  ICommandHostAgentJobs,
  ICommandModule,
  ISystemCommand,
} from '@robota-sdk/agent-framework';
import type { ICommand, ICommandSource } from '@robota-sdk/agent-interface/command';

function getAgentHostContext(context: ICommandHostAgentJobs): IAgentJobHostContext {
  const cap = context.getAgentJobCapability();
  if (!cap) throw new Error('Agent job capability is not available in this context.');
  return cap;
}

function createAgentSubcommands(): ICommand[] {
  return [
    { name: 'list', description: 'List available agents and active jobs', source: 'agent' },
    { name: 'run', description: 'Start one background agent job', source: 'agent' },
    {
      name: 'parallel',
      description: 'Run parallel jobs or compare one prompt in separate Git worktrees',
      source: 'agent',
    },
    {
      name: 'status',
      description: 'List groups or review results and worktrees without waiting',
      source: 'agent',
    },
    { name: 'wait', description: 'Wait for a background agent group summary', source: 'agent' },
    { name: 'read', description: 'Read an agent job log page', source: 'agent' },
    { name: 'send', description: 'Send follow-up input to an agent job', source: 'agent' },
    { name: 'stop', description: 'Cancel a running agent job', source: 'agent' },
    { name: 'close', description: 'Dismiss a terminal agent job', source: 'agent' },
    { name: 'open', description: 'Read an agent job log page (alias for read)', source: 'agent' },
  ];
}

export function createAgentCommandEntry(): ICommand {
  return {
    name: 'agent',
    displayName: 'Agent Jobs',
    description: 'Start and manage background subagent jobs',
    // Model-invocable: delegating work to subagents is the model's own decision, and each job runs
    // under the session's permissions, so starting one widens nothing.
    modelDescription: [
      'Start and manage background subagent jobs.',
      'Natural-language arguments start one background agent job.',
      'When the user explicitly asks to create, run, spawn, delegate to, or use agents/subagents, start the requested agent command immediately and do not ask a follow-up question unless execution is impossible or unsafe.',
      'If the target item is unspecified, include target selection inside the agent prompt instead of delaying execution.',
      'The parallel form starts multiple background agent jobs as a wait_all group and returns a consolidated group summary unless --detach is present.',
      'For distinct assignments, use parallel --isolation worktree LABEL:"PROMPT" LABEL=AGENT:"PROMPT" in a Git repository to keep the edits separate.',
      'When asked to compare independent attempts at one task in a Git repository, use parallel --compare AGENT AGENT ... -- PROMPT. Each run requests its own worktree. No changes are merged automatically.',
      'To check progress without waiting, use status to find group IDs or status GROUP_ID to compare results in launch order, see retained worktrees and find commands to read live logs.',
      'list, wait, read, send, stop, close, and open manage existing agent jobs.',
      'Returns the started job id (or group summary), the job list, or the requested log page.',
    ].join(' '),
    source: 'agent',
    modelInvocable: true,
    argumentHint:
      'PROMPT | AGENT_NAME PROMPT | list | parallel [--wait|--detach] [--isolation worktree] LABEL:"PROMPT" [LABEL=AGENT_NAME:"PROMPT"] | parallel --compare [--detach] AGENT AGENT ... -- PROMPT | status [GROUP_ID] | wait GROUP_ID | read AGENT_ID [OFFSET] | send AGENT_ID PROMPT | stop AGENT_ID | close AGENT_ID',
    safety: 'background-agent',
    subcommands: createAgentSubcommands(),
  };
}

export function createAgentSystemCommand(): ISystemCommand {
  const entry = createAgentCommandEntry();
  return {
    name: entry.name,
    semanticRole: 'subagentSpawn',
    ...(entry.displayName !== undefined ? { displayName: entry.displayName } : {}),
    description: entry.description,
    requiresPermission: false,
    execute: (context, args) => {
      const unlockCommand = registeredUnlockCommand(context);
      return executeAgentCommand(
        getAgentHostContext(context),
        args,
        unlockCommand === undefined ? {} : { unlockCommand },
      );
    },
    ...(entry.modelInvocable !== undefined ? { modelInvocable: entry.modelInvocable } : {}),
    ...(entry.modelDescription !== undefined ? { modelDescription: entry.modelDescription } : {}),
    ...(entry.userInvocable !== undefined ? { userInvocable: entry.userInvocable } : {}),
    ...(entry.argumentHint !== undefined ? { argumentHint: entry.argumentHint } : {}),
    ...(entry.safety !== undefined ? { safety: entry.safety } : {}),
    ...(entry.subcommands !== undefined ? { subcommands: entry.subcommands } : {}),
  };
}

export class AgentCommandSource implements ICommandSource {
  readonly name = 'agent';

  getCommands(): ICommand[] {
    return [createAgentCommandEntry()];
  }
}

export function createAgentCommandModule(): ICommandModule {
  return {
    name: 'agent-command-agent',
    commandSources: [new AgentCommandSource()],
    systemCommands: [createAgentSystemCommand()],
    sessionRequirements: ['runtime'],
  };
}
