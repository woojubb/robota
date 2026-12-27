import {
  formatBackgroundWorktree,
  resolveModelListSelection,
  summarizeBackgroundJobGroup,
} from '@robota-sdk/agent-framework';

import {
  parseComparison,
  parseParallelRequests,
  parseRunRequest,
  tokenizeArgs,
} from './agent-command-parser.js';
import { formatBackgroundLogPage } from '../background/log-page-text.js';

import type { IAgentRunRequest } from './agent-command-parser.js';
import type { IAgentJobHostContext } from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type {
  IBackgroundJobGroupState,
  IBackgroundJobGroupSummary,
  ISubagentJobState,
} from '@robota-sdk/agent-interface/execution';

function formatError<TError>(error: TError): string {
  return error instanceof Error ? error.message : String(error);
}

function getAvailableAgentNames(session: IAgentJobHostContext): ReadonlySet<string> {
  return new Set(session.listAgentDefinitions().map((agent) => agent.name));
}

function validateAgentType(
  session: IAgentJobHostContext,
  agentType: string,
): ICommandResult | undefined {
  const agents = session.listAgentDefinitions();
  if (agents.some((agent) => agent.name === agentType)) return undefined;
  return {
    message: `Unknown agent type: ${agentType}\nAvailable agents: ${agents.map((agent) => agent.name).join(', ')}`,
    success: false,
  };
}

async function spawnAgentJob(
  session: IAgentJobHostContext,
  request: IAgentRunRequest,
): Promise<ICommandResult | { state: ISubagentJobState }> {
  const invalid = validateAgentType(session, request.agentType);
  if (invalid) return invalid;
  try {
    return { state: await session.spawnAgentJob(request) };
  } catch (error) {
    return { message: formatError(error), success: false };
  }
}

function executeOpenSwitcher(): ICommandResult {
  return { message: '', uiIntents: [{ type: 'show-agent-switcher' }], success: true };
}

/**
 * `/agent <name>` with nothing after the name sets the session's default agent type —
 * the one `/agent <prompt>` falls back to, and the one the agent switcher shows checked. Distinct
 * from `executeRun`, which a name FOLLOWED by a prompt still reaches (a prompt makes it a run, not
 * a selection).
 */
function executeSelectDefaultAgent(
  session: IAgentJobHostContext,
  agentType: string,
): ICommandResult {
  session.setDefaultAgentType(agentType);
  return {
    message: `Default agent: ${agentType}`,
    success: true,
    data: { agentType },
  };
}

async function executeList(session: IAgentJobHostContext): Promise<ICommandResult> {
  const agents = session.listAgentDefinitions();
  const jobs = session.listAgentJobs();
  const lines = [
    'Available agents:',
    ...agents.map((agent) => `  ${agent.name} - ${agent.description}`),
    '',
    jobs.length === 0 ? 'No active agent jobs.' : 'Agent jobs:',
    ...jobs.map((job) => `  ${formatAgentJobLine(job)}`),
  ];
  return {
    message: lines.join('\n'),
    success: true,
    data: { agents: agents.length, jobs: jobs.length },
  };
}

function formatAgentJobLine(job: ISubagentJobState): string {
  const metadata = formatBackgroundWorktree(job);
  return `${job.id} [${job.status}${metadata}] ${job.label} - ${job.promptPreview}`;
}

async function executeRun(
  session: IAgentJobHostContext,
  tokens: readonly string[],
): Promise<ICommandResult> {
  const request = parseRunRequest(tokens, getAvailableAgentNames(session));
  if (!request) {
    return {
      message: 'Usage: agent run [AGENT_NAME] [--agent AGENT_NAME] PROMPT',
      success: false,
    };
  }

  const spawned = await spawnAgentJob(session, request);
  if ('success' in spawned) return spawned;
  const { state } = spawned;

  return {
    message: `Started agent job: ${state.id}`,
    success: true,
    data: { agentId: state.id, status: state.status },
  };
}

async function executeParallel(
  session: IAgentJobHostContext,
  tokens: readonly string[],
  args: string,
): Promise<ICommandResult> {
  const comparison = tokens[0] === '--compare' ? parseComparison(args) : undefined;
  if (!comparison && tokens.includes('--wait') && tokens.includes('--detach')) {
    return { message: 'Choose either --wait or --detach.', success: false };
  }
  const wait = comparison?.wait ?? (tokens.includes('--wait') || !tokens.includes('--detach'));
  const jobs =
    comparison?.jobs ??
    parseParallelRequests(tokens, getAvailableAgentNames(session), (model) => {
      const catalog = session.listModels?.();
      return (
        catalog !== undefined &&
        (catalog.currentModel === model || resolveModelListSelection(catalog, model) !== undefined)
      );
    });

  if (jobs.length === 0) {
    return {
      message: comparison
        ? 'Usage: agent parallel --compare [--wait|--detach] AGENT AGENT ... -- PROMPT'
        : 'Usage: agent parallel [--wait|--detach] [--isolation worktree] LABEL:"PROMPT" [LABEL=AGENT_NAME:"PROMPT"]',
      success: false,
    };
  }

  const invalid = jobs
    .map((job) => validateAgentType(session, job.agentType))
    .find((result): result is ICommandResult => result !== undefined);
  if (invalid) return invalid;

  const attempts = await Promise.allSettled(jobs.map(async (job) => session.spawnAgentJob(job)));
  const states: ISubagentJobState[] = [];
  const failures: string[] = [];
  for (const [index, attempt] of attempts.entries()) {
    if (attempt.status === 'fulfilled') states.push(attempt.value);
    else failures.push(jobs[index].label + ': ' + formatError(attempt.reason));
  }
  const agentIds = states.map((state) => state.id);
  let groupId: string | undefined;
  try {
    if (agentIds.length) {
      const group = session.createBackgroundJobGroup({
        waitPolicy: 'wait_all',
        taskIds: agentIds,
        label: comparison ? 'agent comparison' : 'agent parallel',
      });
      groupId = group.id;
      if (wait && !failures.length) {
        return reviewGroup(session, await session.waitBackgroundJobGroup(group.id));
      }
    }
  } catch (error) {
    // Registration or collection can fail after a worker has started writing.
    failures.push(formatError(error));
  }
  return {
    message: [
      ...failures,
      ...(agentIds.length ? ['Started agent jobs:'] : []),
      ...states.map((state) => state.label + ': ' + state.id + ' — /agent read ' + state.id),
      ...(groupId ? ['/agent status ' + groupId, '/agent wait ' + groupId] : []),
    ].join('\n'),
    success: failures.length === 0,
    data: { agentIds, ...(groupId && { groupId }) },
  };
}

function groupHeader(summary: IBackgroundJobGroupSummary): string {
  return `Background job group ${summary.groupId}: ${summary.status} (${summary.completed}/${summary.total} completed, ${summary.failed} failed, ${summary.cancelled} cancelled, ${summary.pending} pending)`;
}

function reviewGroup(
  session: IAgentJobHostContext,
  group: IBackgroundJobGroupState,
): ICommandResult {
  // Restored terminal tasks are read-only. Offer log reads only for jobs still
  // held by the live manager, while retaining their saved results in the summary.
  const live = new Set(
    session
      .listAgentJobs()
      .filter((job) => job.parentSessionId === group.parentSessionId)
      .map((job) => job.id),
  );
  const summary = summarizeBackgroundJobGroup(group, {
    getTask: session.getBackgroundTask?.bind(session),
    canReadLog: (id) => live.has(id),
  });
  return {
    message: [groupHeader(summary), ...summary.lines].join('\n'),
    success: true,
    data: { groupId: group.id, agentIds: group.taskIds, summary },
  };
}

function executeStatus(session: IAgentJobHostContext, tokens: readonly string[]): ICommandResult {
  if (tokens.length > 1) return { message: 'Usage: agent status [GROUP_ID]', success: false };
  const groups = session.listBackgroundJobGroups?.();
  if (!groups)
    return { message: 'This host has no group directory. Use /agent list.', success: false };
  const [id] = tokens;
  if (id) {
    const group = groups.find((item) => item.id === id);
    if (!group)
      return { message: 'Unknown group. Use /agent status to list groups.', success: false };
    return reviewGroup(session, group);
  }
  return {
    message: groups.length
      ? groups
          .map((group) =>
            [
              group.label ?? group.id,
              groupHeader(summarizeBackgroundJobGroup(group)),
              '/agent status ' + group.id,
            ].join(' — '),
          )
          .join('\n')
      : 'No groups yet. Use /agent parallel to start one.',
    success: true,
    data: { groupIds: groups.map((group) => group.id) },
  };
}

async function executeWait(
  session: IAgentJobHostContext,
  tokens: readonly string[],
): Promise<ICommandResult> {
  const [groupId] = tokens;
  if (!groupId) return { message: 'Usage: agent wait GROUP_ID', success: false };
  return reviewGroup(session, await session.waitBackgroundJobGroup(groupId));
}

async function executeRead(
  session: IAgentJobHostContext,
  tokens: readonly string[],
  unlockCommand: string | undefined,
): Promise<ICommandResult> {
  const [agentId, offset] = tokens;
  if (!agentId) return { message: 'Usage: agent read AGENT_ID [OFFSET]', success: false };
  const cursor = offset ? { offset: Number.parseInt(offset, 10) } : undefined;
  const page = await session.readBackgroundTaskLog(agentId, cursor);
  return {
    message: formatBackgroundLogPage(agentId, page, unlockCommand),
    success: true,
    data: { agentId, nextOffset: page.nextCursor?.offset },
  };
}

async function executeSend(
  session: IAgentJobHostContext,
  tokens: readonly string[],
): Promise<ICommandResult> {
  const [agentId, ...promptParts] = tokens;
  const prompt = promptParts.join(' ').trim();
  if (!agentId || !prompt) {
    return { message: 'Usage: agent send AGENT_ID PROMPT', success: false };
  }
  await session.sendAgentJob(agentId, prompt);
  return { message: `Sent input to agent job: ${agentId}`, success: true, data: { agentId } };
}

async function executeStop(
  session: IAgentJobHostContext,
  tokens: readonly string[],
): Promise<ICommandResult> {
  const [agentId, ...reasonParts] = tokens;
  if (!agentId) return { message: 'Usage: agent stop AGENT_ID [REASON]', success: false };
  await session.cancelAgentJob(agentId, reasonParts.join(' ') || undefined);
  return { message: `Agent job stopped: ${agentId}`, success: true, data: { agentId } };
}

async function executeClose(
  session: IAgentJobHostContext,
  tokens: readonly string[],
): Promise<ICommandResult> {
  const [agentId] = tokens;
  if (!agentId) return { message: 'Usage: agent close AGENT_ID', success: false };
  await session.closeAgentJob(agentId);
  return { message: `Agent job closed: ${agentId}`, success: true, data: { agentId } };
}

export async function executeAgentCommand(
  session: IAgentJobHostContext,
  args: string,
  /** `/unlock` where the host registered it, so a locked log page names it. */
  options: { readonly unlockCommand?: string } = {},
): Promise<ICommandResult> {
  try {
    const trimmed = args.trim();
    if (!trimmed) return executeOpenSwitcher();
    const {
      tokens: [action = 'list', ...tokens],
      unclosed,
    } = tokenizeArgs(trimmed);
    if (action === 'parallel' && tokens[0] !== '--compare' && unclosed) {
      return {
        message: 'Close the quoted assignment before starting parallel jobs.',
        success: false,
      };
    }
    if (action === 'list' && tokens.length === 0) return executeList(session);
    if (action === 'run') return await executeRun(session, tokens);
    if (action === 'parallel') return await executeParallel(session, tokens, trimmed);
    if (action === 'status') return executeStatus(session, tokens);
    if (action === 'wait') return await executeWait(session, tokens);
    if (action === 'read' || action === 'open') {
      return executeRead(session, tokens, options.unlockCommand);
    }
    if (action === 'send') return executeSend(session, tokens);
    if (action === 'stop' || action === 'cancel') return executeStop(session, tokens);
    if (action === 'close') return executeClose(session, tokens);
    // `/agent <name>` alone (a known agent, nothing after it) selects a default rather than failing
    // the "run" parse for want of a prompt — the same one-token shape the switcher sends.
    if (tokens.length === 0 && getAvailableAgentNames(session).has(action)) {
      return executeSelectDefaultAgent(session, action);
    }
    return await executeRun(session, [action, ...tokens]);
  } catch (error) {
    return { message: formatError(error), success: false };
  }
}
