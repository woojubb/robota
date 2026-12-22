/**
 * Unit tests for the tool-summary outcome extraction in buildResult / extractToolSummaries.
 *
 * Covers:
 *  - executed vs not-executed outcome assignment from metadata.success
 *  - absent outcome when no matching tool-result message exists
 *  - ID-reuse regression: a provider reusing the same call ID across rounds must not collapse
 *    outcomes via a global set; each requested call is matched to its own result in order.
 */
import { describe, expect, it } from 'vitest';

import { buildResult, type IToolBodyTraceObservation } from '../interactive-session-execution.js';

import type { IContextWindowState, TUniversalMessage } from '@robota-sdk/agent-core';

const CONTEXT: IContextWindowState = {
  maxTokens: 1000,
  usedTokens: 10,
  usedPercentage: 1,
  remainingPercentage: 99,
};

const TS = new Date('2026-01-01T00:00:00.000Z');

/** Minimal assistant message with one tool call. */
function assistantCall(callId: string, toolName: string, args = '{}'): TUniversalMessage {
  return {
    id: `msg-${callId}`,
    role: 'assistant',
    content: null,
    state: 'complete',
    timestamp: TS,
    toolCalls: [{ id: callId, type: 'function', function: { name: toolName, arguments: args } }],
  };
}

/** Minimal tool-result message. success=true → executed, false/absent → not-executed. */
function toolResult(callId: string, success: boolean, content = 'ok'): TUniversalMessage {
  return {
    id: `result-${callId}-${String(success)}`,
    role: 'tool',
    content,
    state: 'complete',
    timestamp: TS,
    toolCallId: callId,
    metadata: { success },
  };
}

/** A tool-body observation: the body of call `callId` started and ended with `outcome`. */
function body(callId: string, outcome: IToolBodyTraceObservation['outcome']) {
  return {
    toolCallId: callId,
    startedAt: TS.toISOString(),
    endedAt: TS.toISOString(),
    outcome,
  } satisfies IToolBodyTraceObservation;
}

/** Build an IExecutionResult from a flat history array starting at offset 0. */
function extract(history: TUniversalMessage[], toolBodies: IToolBodyTraceObservation[] = []) {
  return buildResult('', history, [], 0, CONTEXT, undefined, undefined, [], toolBodies)
    .toolSummaries;
}

describe('extractToolSummaries outcome assignment', () => {
  it('assigns executed when tool-result message has metadata.success === true', () => {
    const history = [assistantCall('c1', 'Read'), toolResult('c1', true)];
    const [summary] = extract(history);
    expect(summary?.outcome).toBe('executed');
  });

  it('assigns not-executed when tool-result message has metadata.success === false', () => {
    const history = [assistantCall('c1', 'Bash'), toolResult('c1', false, 'Error: denied')];
    const [summary] = extract(history);
    expect(summary?.outcome).toBe('not-executed');
  });

  it('assigns undefined outcome when no matching tool-result message is present', () => {
    // assistant requested a call but no tool message was written (should not normally happen,
    // but the extraction must not crash or misclassify).
    const history = [assistantCall('c1', 'Read')];
    const [summary] = extract(history);
    expect(summary?.outcome).toBeUndefined();
  });

  it('handles multiple calls in one assistant message independently', () => {
    const assistant: TUniversalMessage = {
      id: 'msg-multi',
      role: 'assistant',
      content: null,
      state: 'complete',
      timestamp: TS,
      toolCalls: [
        { id: 'c1', type: 'function', function: { name: 'Read', arguments: '{}' } },
        { id: 'c2', type: 'function', function: { name: 'Write', arguments: '{}' } },
      ],
    };
    const history = [assistant, toolResult('c1', true), toolResult('c2', false)];
    const summaries = extract(history);
    expect(summaries).toHaveLength(2);
    expect(summaries[0]?.outcome).toBe('executed');
    expect(summaries[1]?.outcome).toBe('not-executed');
  });
});

describe('extractToolSummaries — a call whose body started and then failed', () => {
  it.each(['failure', 'interrupted'] as const)(
    'assigns failed when the body ended with %s and the result is an error',
    (ended) => {
      const history = [assistantCall('c1', 'Bash'), toolResult('c1', false, 'Error: timed out')];
      expect(extract(history, [body('c1', ended)])[0]?.outcome).toBe('failed');
    },
  );

  it('assigns failed to a started body that left no result', () => {
    expect(extract([assistantCall('c1', 'Bash')], [body('c1', 'interrupted')])[0]?.outcome).toBe(
      'failed',
    );
  });

  it('assigns failed to a body that succeeded with no result, because it started', () => {
    // The execution service refused the empty result after the body had run to completion.
    const history = [assistantCall('c1', 'Custom'), toolResult('c1', false, 'Error: empty result')];
    expect(extract(history, [body('c1', 'success')])[0]?.outcome).toBe('failed');
  });

  it('keeps not-executed for a refusal, which never starts a body', () => {
    const history = [assistantCall('c1', 'Bash'), toolResult('c1', false, 'Error: denied')];
    expect(extract(history, [body('other', 'failure')])[0]?.outcome).toBe('not-executed');
  });

  it('matches bodies to calls one by one when an ID is reused', () => {
    const history = [
      assistantCall('x', 'Bash'),
      toolResult('x', true),
      assistantCall('x', 'Write'),
      toolResult('x', false, 'Error: denied'),
    ];
    const summaries = extract(history, [body('x', 'success')]);
    expect(summaries.map((s) => s.outcome)).toEqual(['executed', 'not-executed']);
  });
});

describe('extractToolSummaries — ID-reuse regression', () => {
  /**
   * A provider reuses the same call ID across rounds:
   *   round A assistant: Read(id="x")           → tool message id="x", success=true
   *   round B assistant: report_goal_status(id="x") → tool message id="x", success=false
   *
   * Bug (before fix): a global Set keyed on ID would see "x" in executedIds and assign
   * outcome='executed' to report_goal_status — allowing a denied signal to satisfy the goal.
   *
   * Fix: per-ID ordered queue — the 1st result for "x" (success=true) goes to Read, the 2nd
   * result for "x" (success=false) goes to report_goal_status.
   */
  it('assigns not-executed to report_goal_status when a prior call reused the same ID and succeeded', () => {
    const history: TUniversalMessage[] = [
      // Round A: Read uses id "x", succeeds.
      assistantCall('x', 'Read'),
      toolResult('x', true, 'file contents'),
      // Round B: report_goal_status also uses id "x", is denied.
      assistantCall(
        'x',
        'report_goal_status',
        JSON.stringify({ status: 'satisfied', reason: 'done' }),
      ),
      toolResult('x', false, 'Error: permission denied'),
    ];

    const summaries = extract(history);
    expect(summaries).toHaveLength(2);

    const [readSummary, signalSummary] = summaries;
    expect(readSummary?.name).toBe('Read');
    expect(readSummary?.outcome).toBe('executed');

    expect(signalSummary?.name).toBe('report_goal_status');
    // Must be not-executed — the second occurrence of id "x" had success=false.
    expect(signalSummary?.outcome).toBe('not-executed');
  });

  it('assigns executed to report_goal_status when a prior call reused the same ID and failed', () => {
    const history: TUniversalMessage[] = [
      // Round A: Read uses id "x", fails.
      assistantCall('x', 'Read'),
      toolResult('x', false, 'Error: not found'),
      // Round B: report_goal_status also uses id "x", succeeds.
      assistantCall(
        'x',
        'report_goal_status',
        JSON.stringify({ status: 'satisfied', reason: 'done' }),
      ),
      toolResult('x', true, '{"acknowledged":true}'),
    ];

    const summaries = extract(history);
    expect(summaries).toHaveLength(2);

    const [readSummary, signalSummary] = summaries;
    expect(readSummary?.name).toBe('Read');
    expect(readSummary?.outcome).toBe('not-executed');

    expect(signalSummary?.name).toBe('report_goal_status');
    expect(signalSummary?.outcome).toBe('executed');
  });
});
