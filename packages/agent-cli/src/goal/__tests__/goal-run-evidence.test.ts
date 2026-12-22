import { describe, expect, it } from 'vitest';

import { collectGoalRunEvidence, renderGoalEvidence } from '../goal-run-evidence.js';

import type { IHeadlessGoalRun } from '@robota-sdk/agent-framework';
import type { IGoalState } from '@robota-sdk/agent-interface/session';

const SETTING = {
  agent: 'agent 1.2.3',
  permissionMode: 'acceptEdits',
  workspace: 'restricted',
} as const;

const goal: IGoalState = {
  id: 'g',
  objective: 'fix the parser',
  status: 'satisfied',
  stopReason: 'satisfied',
  iterations: 2,
  maxIterations: 5,
  startedAt: '2026-01-02T00:00:00.000Z',
  progress: [
    { iteration: 1, signal: 'satisfied', reason: 'done' },
    { iteration: 2, signal: 'satisfied', reason: 'really done' },
  ],
  requirements: { checks: ['pnpm test'], commit: true },
  startedFrom: { commit: 'aaa', tree: 'ta', committed: true },
  verification: {
    iteration: 2,
    passed: true,
    source: { commit: 'bbb', tree: 'tb', committed: true },
    checks: [{ command: 'pnpm test | tee `log`', exitCode: 0, durationMs: 61_500, output: '' }],
  },
};

const entry = (type: string, data: unknown, at = '2026-01-02T01:00:00.000Z') => ({
  id: `${type}-${Math.random()}`,
  timestamp: new Date(at),
  category: 'event' as const,
  type,
  data,
});
const toolEnd = (toolName: string, result: string, at?: string) =>
  entry('tool-end', { toolName, result, isRunning: false }, at);

const run = {
  sessionId: 's1',
  goal,
  reply: 'I fixed the parser.',
  history: [
    toolEnd('Bash', 'success', '2026-01-01T00:00:00.000Z'),
    toolEnd('Bash', 'success'),
    toolEnd('Bash', 'denied'),
    toolEnd('Edit', 'error'),
  ],
} as unknown as IHeadlessGoalRun;

describe('collectGoalRunEvidence', () => {
  it('counts this goal’s tool calls by how they ended, and nothing before it', () => {
    expect(collectGoalRunEvidence(run, SETTING)).toMatchObject({
      ...SETTING,
      toolCalls: {
        Bash: { calls: 2, failed: 0, denied: 1 },
        Edit: { calls: 1, failed: 1, denied: 0 },
      },
      usage: { totalTokens: 0, cost: { status: 'unknown' } },
    });
  });
});

describe('renderGoalEvidence', () => {
  const evidence = collectGoalRunEvidence(run, SETTING);

  it('keeps the agent’s account apart from what the host recorded, and states the limits', () => {
    const text = renderGoalEvidence(run, evidence);
    const [account, recorded] = text.split('## Recorded by the host');
    expect(account).toContain('I fixed the parser.');
    expect(recorded).toContain('`aaa` → `bbb`, tree `tb`');
    expect(recorded).toContain('agent 1.2.3 recorded');
    expect(recorded).toContain('exit 0 | 61.5s |');
    expect(recorded).toContain('reported the goal done 2 times');
    expect(recorded).toContain('1 tool call(s) were refused');
    expect(recorded).toContain('was not trusted');
  });

  it('keeps a command with table and code characters inside its cell', () => {
    expect(renderGoalEvidence(run, evidence)).toContain(
      '| `` pnpm test \\| tee `log` `` | exit 0 |',
    );
  });

  it.each([
    ['nothing was verified', { ...goal, verification: undefined }],
    [
      'the verified work is not committed',
      {
        ...goal,
        verification: {
          ...goal.verification!,
          source: { commit: 'bbb', tree: 'other', committed: false },
        },
      },
    ],
  ])('has nothing to publish when %s', (_, unverified) => {
    expect(() => renderGoalEvidence({ ...run, goal: unverified as IGoalState }, evidence)).toThrow(
      /without a verified commit/,
    );
  });
});
