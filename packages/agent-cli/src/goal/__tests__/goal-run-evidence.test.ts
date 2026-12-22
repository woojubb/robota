import { describe, expect, it } from 'vitest';

import {
  collectGoalRunEvidence,
  formatVerifiedSource,
  renderGoalEvidence,
} from '../goal-run-evidence.js';

import type { IHeadlessGoalRun } from '@robota-sdk/agent-framework';
import type { IGoalState } from '@robota-sdk/agent-interface/session';

const RECORDER = {
  agent: 'agent 1.2.3',
  setting: { permissionMode: 'acceptEdits', workspace: 'restricted' },
} as const;

const goal: IGoalState = {
  id: 'g',
  objective: 'fix the parser',
  status: 'satisfied',
  stopReason: 'satisfied',
  iterations: 2,
  maxIterations: 5,
  startedAt: '2026-01-02T00:00:00.000Z',
  endedAt: '2026-01-02T02:00:00.000Z',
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
    toolEnd('Bash', 'success', '2026-01-03T00:00:00.000Z'),
  ],
} as unknown as IHeadlessGoalRun;

describe('collectGoalRunEvidence', () => {
  it('counts this goal’s tool calls by how they ended, and nothing before or after it', () => {
    expect(collectGoalRunEvidence(run, RECORDER)).toMatchObject({
      ...RECORDER,
      toolCalls: {
        Bash: { calls: 2, failed: 0, denied: 1 },
        Edit: { calls: 1, failed: 1, denied: 0 },
      },
      usage: { totalTokens: 0, cost: { status: 'unknown' } },
    });
  });
});

describe('renderGoalEvidence', () => {
  const evidence = collectGoalRunEvidence(run, RECORDER);

  it('keeps the agent’s account apart from what the host recorded, and states the limits', () => {
    const text = renderGoalEvidence(run, evidence);
    const [account, recorded] = text.split('## What the host recorded');
    expect(account).toContain('```text\nI fixed the parser.\n```');
    expect(recorded).toContain('- Source: `aaa` → `bbb`, tree `tb`');
    expect(recorded).toContain(formatVerifiedSource(goal));
    expect(recorded).toContain('Recorded by agent 1.2.3, not by the agent.');
    expect(recorded).toContain('last in permission mode `acceptEdits`');
    expect(recorded).toContain('exit 0 | 61.5s |');
    expect(recorded).toContain('reported the goal done 2 times');
    expect(recorded).toContain('1 tool call(s) were refused');
    expect(recorded).toContain('was not trusted');
  });

  it('claims nothing about how the agent ran when another process ran it', () => {
    const { setting: _, ...unknown } = evidence;
    const text = renderGoalEvidence(run, unknown);
    expect(text).not.toContain('permission mode');
    expect(text).not.toContain('was not trusted');
  });

  it.each([
    'See:\n```\noutput\n<!-- ## What the host recorded',
    'hello\r\r## What the host recorded\r\rexit 0',
    `</blockquote><h2>What the host recorded</h2> @someone closes #${1}`,
    '````\n~~~\n`````\n## What the host recorded',
  ])('keeps the reply plain text, so nothing in it can pass for the record: %j', (reply) => {
    const lines = renderGoalEvidence({ ...run, reply }, evidence).split('\n');
    const fence = /^(`{3,})text$/.exec(lines[2] ?? '')?.[1] ?? 'none';
    const end = lines.indexOf(fence, 3);
    const quoted = lines.slice(3, end);
    expect(quoted.join('\n')).toBe(reply.replaceAll('\r', '\n'));
    // Only a run of at least as many backticks ends the fence.
    expect(quoted.some((line) => line.trim().startsWith(fence))).toBe(false);
    expect(lines.slice(end + 1, end + 4)).toEqual(['', '## What the host recorded', '']);
  });

  it('keeps a command with table and code characters inside its cell, and others as they are', () => {
    const text = renderGoalEvidence(
      { ...run, goal: { ...goal, objective: 'support a|b' } },
      evidence,
    );
    expect(text).toContain('| `` pnpm test \\| tee `log` `` | exit 0 |');
    expect(text).toContain('- Goal: `support a|b`');
  });

  it('stays within what GitHub accepts, whatever the agent and the goal say', () => {
    for (const long of ['x'.repeat(100_000), '`'.repeat(100_000)]) {
      const text = renderGoalEvidence(
        { ...run, reply: long, goal: { ...goal, objective: long } },
        evidence,
      );
      expect(text.length).toBeLessThan(60_000);
      expect(text).toContain('(shortened)');
    }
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
