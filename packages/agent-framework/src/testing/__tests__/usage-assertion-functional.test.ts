/**
 * Token-usage assertions through the functional harness.
 *
 * Drives a REAL InteractiveSession with a scripted provider that reports attested token usage, then asserts
 * the per-source usage breakdown and a budget — the mechanism that turns wrong/excessive token usage
 * into a failing test.
 */
import { summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import { afterEach, describe, expect, it } from 'vitest';

import { scriptedSession, type ScriptedSessionHarness } from '../index.js';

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
