/**
 * Token-usage assertions through the functional harness.
 *
 * Drives a REAL InteractiveSession with a scripted provider that reports attested token usage, then asserts
 * the per-source usage breakdown and a budget — the mechanism that turns wrong/excessive token usage
 * into a failing test.
 */
import { summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import { afterEach, describe, expect, it } from 'vitest';

import { createHeadlessRunner } from '../../transport-host/headless/headless-runner.js';
import { scriptedSession, type ScriptedSessionHarness } from '../index.js';

import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';
import type { IUsageObservation } from '@robota-sdk/agent-interface/analytics';

const TEST_TIMEOUT = 20_000;

let harness: ScriptedSessionHarness | undefined;

afterEach(async () => {
  await harness?.dispose();
  harness = undefined;
});

describe('Token-usage assertions via the scripted-session harness', () => {
  it(
    'reports per-source usage and supports a budget assertion',
    async () => {
      harness = scriptedSession({
        turns: [
          {
            text: 'first answer',
            usage: { inputTokens: 100, outputTokens: 40, provenance: 'complete' },
          },
          {
            text: 'second answer',
            usage: { inputTokens: 60, outputTokens: 20, provenance: 'complete' },
          },
        ],
      });

      await harness.submit('one');
      await harness.submit('two');

      const report = summarizeUsageBySource(harness.sessionLog());
      // 140 + 80, all attributed to the main thread (no sub-sources in this run).
      expect(report.totalTokens).toBe(220);
      expect(report.bySource).toHaveLength(1);
      expect(report.bySource[0]).toMatchObject({ label: 'main thread', percentage: 100 });
      expect(report.topConsumer?.label).toBe('main thread');
      expect(summarizeUsageBySource(harness.sessionLog()).totalTokens).toBe(220);

      // The budget gate: an over-budget session would fail here.
      expect(summarizeUsageBySource(harness.sessionLog()).totalTokens).toBeLessThanOrEqual(500);
    },
    TEST_TIMEOUT,
  );

  it(
    'reports zero usage when the provider declares none',
    async () => {
      harness = scriptedSession({ turns: [{ text: 'no usage reported' }] });
      await harness.submit('hi');
      expect(summarizeUsageBySource(harness.sessionLog()).totalTokens).toBe(0);
      expect(summarizeUsageBySource(harness.sessionLog()).bySource).toEqual([]);
    },
    TEST_TIMEOUT,
  );
});

describe('A turn that ends in a provider error', () => {
  const estimated = (amountMicroUsd: number) => ({
    provenance: 'complete' as const,
    cost: { status: 'estimated' as const, amountMicroUsd },
  });
  const readNote = { name: 'Read', args: { filePath: '{{cwd}}/note.txt' } };
  const twoAnswered: readonly TScriptedTurn[] = [
    {
      toolCalls: [readNote],
      usage: { inputTokens: 1_000, outputTokens: 40, ...estimated(1_600) },
    },
    {
      toolCalls: [readNote],
      usage: { inputTokens: 3_000, outputTokens: 60, ...estimated(3_900) },
    },
  ];

  /** A session whose provider answers from `turns` and refuses the call after them. */
  function sessionRefusedAfter(turns: readonly TScriptedTurn[]): ScriptedSessionHarness {
    let calls = 0;
    return scriptedSession({
      turns,
      files: { 'note.txt': 'a note' },
      beforeProviderCall: async () => {
        calls += 1;
        if (calls > turns.length) throw new Error('503 the service is unavailable');
      },
    });
  }

  function turnObservations(session: ScriptedSessionHarness): IUsageObservation[] {
    return session
      .sessionLog()
      .history.filter((entry) => entry.type === 'usage-observation')
      .map((entry) => entry.data as IUsageObservation);
  }

  it(
    'states what its answered calls spent, and the refused call as an unpriced part of the cost',
    async () => {
      harness = sessionRefusedAfter(twoAnswered);

      await expect(harness.submit('go')).rejects.toThrow('503');

      const observations = turnObservations(harness);
      expect(observations).toHaveLength(1);
      expect(observations[0]).toMatchObject({
        outcome: 'failure',
        modelId: 'scripted-model',
        usage: {
          kind: 'estimated',
          promptTokens: 4_000,
          completionTokens: 100,
          totalTokens: 4_100,
          cost: { status: 'estimated', amountMicroUsd: 5_500, unpriced: 1 },
        },
      });
      expect(summarizeUsageBySource(harness.sessionLog())).toMatchObject({
        totalTokens: 4_100,
        cost: { status: 'estimated', amountMicroUsd: 5_500, unpriced: 1 },
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'states no tokens and no cost when no call was answered',
    async () => {
      harness = sessionRefusedAfter([]);

      await expect(harness.submit('go')).rejects.toThrow('503');

      const observations = turnObservations(harness);
      expect(observations).toHaveLength(1);
      expect(observations[0]).toMatchObject({ outcome: 'failure' });
      expect(observations[0]).not.toHaveProperty('usage');
    },
    TEST_TIMEOUT,
  );

  it(
    'is part of what a headless goal run reports, though the error is what ended the run',
    async () => {
      harness = sessionRefusedAfter([
        {
          toolCalls: [
            { name: 'report_goal_status', args: { status: 'continue', reason: 'more to do' } },
            readNote,
          ],
          usage: { inputTokens: 500, outputTokens: 10, ...estimated(650) },
        },
        { text: 'a first turn', usage: { inputTokens: 600, outputTokens: 20, ...estimated(900) } },
        ...twoAnswered,
      ]);
      let report: ReturnType<typeof summarizeUsageBySource> | undefined;
      const discard = { write: () => true };

      const exitCode = await createHeadlessRunner({
        session: harness.session,
        output: { stdout: discard, stderr: discard },
        outputFormat: 'json',
      }).runGoal('keep going', {
        onEnded: async ({ sessionId, history }) => {
          report = summarizeUsageBySource({ id: sessionId, history: [...history] });
          return {};
        },
      });

      expect(exitCode).toBe(1);
      expect(report).toMatchObject({
        promptTokens: 5_100,
        completionTokens: 130,
        totalTokens: 5_230,
        cost: { status: 'estimated', amountMicroUsd: 7_050, unpriced: 1 },
      });
      expect(turnObservations(harness).map(({ outcome }) => outcome)).toEqual([
        'success',
        'failure',
      ]);
    },
    TEST_TIMEOUT,
  );
});
