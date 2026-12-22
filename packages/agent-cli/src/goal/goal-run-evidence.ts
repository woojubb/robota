/**
 * What this host recorded about a goal run, as data and as the words a reviewer reads. Everything
 * here comes from the session's own record of the run; the agent's account of it is quoted as such.
 */
import {
  decodeUsageObservation,
  formatUsageCost,
  summarizeUsageBySource,
} from '@robota-sdk/agent-session-analytics';

import type { IHeadlessGoalRun } from '@robota-sdk/agent-framework';
import type { IUsageBySourceReport } from '@robota-sdk/agent-session-analytics';
import type { IGoalState } from '@robota-sdk/agent-interface/session';

const MS_PER_SECOND = 1_000;

export interface IGoalRunEvidence {
  /** The product and version that ran the goal. */
  readonly agent: string;
  /** Every `provider/model` that answered, in the order first heard. */
  readonly models: readonly string[];
  readonly permissionMode: string;
  /** Restricted: the project's own settings, hooks, plugins, skills and MCP servers were off. */
  readonly workspace: 'trusted' | 'restricted';
  readonly toolCalls: Readonly<Record<string, IToolCallCount>>;
  readonly usage: Pick<
    IUsageBySourceReport,
    'promptTokens' | 'completionTokens' | 'totalTokens' | 'cost'
  >;
}

export interface IToolCallCount {
  readonly calls: number;
  readonly failed: number;
  /** Refused by the permission rules, so the tool never ran. */
  readonly denied: number;
}

export function collectGoalRunEvidence(
  run: IHeadlessGoalRun,
  setting: Pick<IGoalRunEvidence, 'agent' | 'permissionMode' | 'workspace'>,
): IGoalRunEvidence {
  const startedAt = Date.parse(run.goal.startedAt);
  // A resumed session's record also holds what came before this goal.
  const history = run.history.filter((entry) => entry.timestamp.getTime() >= startedAt);
  const toolCalls: Record<string, IToolCallCount> = {};
  const models = new Set<string>();
  for (const entry of history) {
    if (entry.type === 'tool-end') {
      const { toolName, result } = entry.data as { toolName: string; result: string };
      const count = toolCalls[toolName] ?? { calls: 0, failed: 0, denied: 0 };
      toolCalls[toolName] = {
        calls: count.calls + 1,
        failed: count.failed + (result === 'error' ? 1 : 0),
        denied: count.denied + (result === 'denied' ? 1 : 0),
      };
      continue;
    }
    const observed = decodeUsageObservation(entry.data);
    if (observed === undefined) continue;
    for (const { providerId, modelId } of observed.modelShares ?? [observed]) {
      if (modelId !== undefined) models.add(providerId ? `${providerId}/${modelId}` : modelId);
    }
  }
  const { promptTokens, completionTokens, totalTokens, cost } = summarizeUsageBySource({
    id: run.sessionId,
    history,
  });
  return {
    ...setting,
    models: [...models],
    toolCalls,
    usage: { promptTokens, completionTokens, totalTokens, cost },
  };
}

function countTools(toolCalls: IGoalRunEvidence['toolCalls']): { text: string; denied: number } {
  const entries = Object.entries(toolCalls);
  return {
    text: entries.map(([name, { calls }]) => `${calls} ${name}`).join(', ') || 'none',
    denied: entries.reduce((sum, [, { denied }]) => sum + denied, 0),
  };
}

export function formatRunUsage({ usage, models }: IGoalRunEvidence): string {
  return `${models.join(', ') || 'unknown model'}: ${usage.totalTokens} tokens, cost ${formatUsageCost(usage.cost)}`;
}

/** A code span that survives whatever the text holds, in a table cell too. */
function code(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length));
  const fence = '`'.repeat(longest + 1);
  const pad = longest > 0 ? ' ' : '';
  return `${fence}${pad}${text.replaceAll('|', '\\|').replace(/\s+/g, ' ')}${pad}${fence}`;
}

/** The pull request text: the agent's account first, then what the host can vouch for, and its limits. */
export function renderGoalEvidence(
  run: Pick<IHeadlessGoalRun, 'sessionId' | 'reply'> & { readonly goal: IGoalState },
  evidence: IGoalRunEvidence,
): string {
  const { goal } = run;
  const { verification, startedFrom } = goal;
  const source = verification?.source;
  if (verification?.passed !== true || source?.committed !== true) {
    throw new Error(
      'This goal ended without a verified commit, so there is no evidence to publish.',
    );
  }
  const tools = countTools(evidence.toolCalls);
  const claims = goal.progress.filter((entry) => entry.signal === 'satisfied').length;
  const limits = [
    'Only these checks were run, on the agent’s own computer. The agent could change what they run, so read the tests and scripts in this diff too.',
    'Nobody has reviewed this change.',
    ...(claims > 1
      ? [
          `The agent reported the goal done ${claims} times; only the last report passed the checks.`,
        ]
      : []),
    ...(tools.denied > 0
      ? [`${tools.denied} tool call(s) were refused by the permission rules.`]
      : []),
    ...(evidence.workspace === 'restricted'
      ? ['The workspace was not trusted, so its own settings, hooks and skills were not used.']
      : []),
  ];
  return [
    run.reply.trim() || '(The agent wrote no summary.)',
    '',
    '## Recorded by the host',
    '',
    `The text above is the agent’s own account. ${evidence.agent} recorded what follows.`,
    '',
    `- Goal: ${code(goal.objective)}`,
    `- Source: ${startedFrom ? `${code(startedFrom.commit)} → ` : ''}${code(source.commit)}, tree ${code(source.tree)}`,
    `- Run: session ${code(run.sessionId)}, ${goal.iterations} iteration(s), permission mode ${code(evidence.permissionMode)}`,
    `- Model: ${formatRunUsage(evidence)}`,
    `- Tool calls: ${tools.text}`,
    '',
    '| Check on that commit | Result | Time |',
    '| --- | --- | --- |',
    ...verification.checks.map(
      ({ command, exitCode, durationMs }) =>
        `| ${code(command)} | exit ${exitCode} | ${(durationMs / MS_PER_SECOND).toFixed(1)}s |`,
    ),
    '',
    'Limits:',
    '',
    ...limits.map((limit) => `- ${limit}`),
    '',
  ].join('\n');
}
