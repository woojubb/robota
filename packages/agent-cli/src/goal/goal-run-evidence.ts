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
/** GitHub refuses a longer pull request text whole, so what the agent and the goal say is shortened. */
const REPLY_LIMIT = 15_000;
const OBJECTIVE_LIMIT = 1_000;

export interface IGoalRunEvidence {
  /** The product and version that ran the goal. */
  readonly agent: string;
  /** Every `provider/model` that answered, in the order first heard. */
  readonly models: readonly string[];
  /** How this process ran the agent; absent when the goal had ended before it, in another run. */
  readonly setting?: {
    readonly permissionMode: string;
    /** Restricted: the project's own settings, hooks, plugins, skills and MCP servers were off. */
    readonly workspace: 'trusted' | 'restricted';
  };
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
  recorder: Pick<IGoalRunEvidence, 'agent' | 'setting'>,
): IGoalRunEvidence {
  const from = Date.parse(run.goal.startedAt);
  const to = Date.parse(run.goal.endedAt ?? '');
  // A session's record also holds what came before this goal, and after it ended.
  const history = run.history.filter(
    ({ timestamp }) => timestamp.getTime() >= from && !(timestamp.getTime() > to),
  );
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
    ...recorder,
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

function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)} … (shortened)`;
}

const longestTicks = (text: string): number =>
  Math.max(0, ...[...text.matchAll(/`+/g)].map(([ticks]) => ticks.length));

/** A code span that survives whatever the text holds. */
function code(text: string): string {
  const line = text.replace(/\s+/g, ' ');
  const longest = longestTicks(line);
  const fence = '`'.repeat(longest + 1);
  const pad = longest > 0 ? ' ' : '';
  return `${fence}${pad}${line}${pad}${fence}`;
}

/**
 * As plain text in a fence of its own: the reply may hold what the agent read somewhere, and no
 * heading, HTML, mention or closing keyword in it may act, or pass for what the host says.
 */
function quote(text: string): string {
  const lines = shorten(text.replace(/\r\n?/g, '\n'), REPLY_LIMIT);
  const fence = '`'.repeat(Math.max(2, longestTicks(lines)) + 1);
  return `${fence}text\n${lines}\n${fence}`;
}

/** The line of the pull request text that names what was verified, the same whoever renders it. */
export function formatVerifiedSource({ startedFrom, verification }: IGoalState): string {
  const { commit = '', tree = '' } = verification?.source ?? {};
  return `- Source: ${startedFrom ? `${code(startedFrom.commit)} → ` : ''}${code(commit)}, tree ${code(tree)}`;
}

/** The pull request text: the agent's account, then what the host can vouch for, and its limits. */
export function renderGoalEvidence(
  run: Pick<IHeadlessGoalRun, 'sessionId' | 'reply'> & { readonly goal: IGoalState },
  evidence: IGoalRunEvidence,
): string {
  const { goal } = run;
  const { verification } = goal;
  if (verification?.passed !== true || verification.source?.committed !== true) {
    throw new Error(
      'This goal ended without a verified commit, so there is no evidence to publish.',
    );
  }
  const { setting } = evidence;
  const tools = countTools(evidence.toolCalls);
  const claims = goal.progress.filter((entry) => entry.signal === 'satisfied').length;
  const limits = [
    'Only these checks were run. The agent could change what they run, so read the tests and scripts in this diff too.',
    'They ran in the agent’s working directory, where files the repository ignores, such as installed dependencies and build output, can differ from a fresh checkout.',
    'Nobody has reviewed this change.',
    ...(claims > 1
      ? [`The agent reported the goal done ${claims} times; only the last report passed.`]
      : []),
    ...(tools.denied > 0
      ? [`${tools.denied} tool call(s) were refused by the permission rules.`]
      : []),
    ...(setting?.workspace === 'restricted'
      ? ['The workspace was not trusted, so its own settings, hooks and skills were not used.']
      : []),
  ];
  return [
    '## What the agent says',
    '',
    quote(run.reply.trim() || '(No summary was recorded.)'),
    '',
    '## What the host recorded',
    '',
    `Recorded by ${evidence.agent}, not by the agent.`,
    '',
    `- Goal: ${code(shorten(goal.objective, OBJECTIVE_LIMIT))}`,
    formatVerifiedSource(goal),
    `- Run: session ${code(run.sessionId)}, ${goal.iterations} iteration(s)` +
      (setting ? `, last in permission mode ${code(setting.permissionMode)}` : ''),
    `- Model: ${formatRunUsage(evidence)}`,
    `- Tool calls: ${tools.text}`,
    '',
    '| Check | Result | Time |',
    '| --- | --- | --- |',
    ...verification.checks.map(
      ({ command, exitCode, durationMs }) =>
        `| ${code(command).replaceAll('|', '\\|')} | exit ${exitCode} | ${(durationMs / MS_PER_SECOND).toFixed(1)}s |`,
    ),
    '',
    'Limits:',
    '',
    ...limits.map((limit) => `- ${limit}`),
    '',
  ].join('\n');
}
