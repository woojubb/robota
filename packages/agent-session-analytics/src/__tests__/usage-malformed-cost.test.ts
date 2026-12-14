/**
 * A stored cost that does not hold is an unknown cost in every reducer, never a number and never a
 * dropped record: each one reads it through the same decoders, so none can disagree.
 */
import { describe, expect, it } from 'vitest';

import { createOtlpPromptRootTraces } from '../otlp-prompt-root-traces.js';
import { createOtlpUsageSnapshot } from '../otlp-usage-snapshot.js';
import { summarizePersonalUsage } from '../personal-usage.js';
import { summarizeUsageBySource } from '../usage.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

const TRACE_ID = '1234567890abcdef1234567890abcdef';
const ROOT_SPAN_ID = '1234567890abcdef';

const MALFORMED_COSTS = [
  { status: 'estimated', amountMicroUsd: -5 },
  { status: 'estimated', amountMicroUsd: 1.5 },
  { status: 'estimated', amountMicroUsd: Number.NaN },
  { status: 'billed', amountMicroUsd: '7' },
  { status: 'exact', amountMicroUsd: 7 },
  'free',
  null,
];

function snapshot(cost: unknown): Record<string, unknown> {
  return {
    kind: 'exact',
    scope: 'turn',
    totalTokens: 150,
    promptTokens: 100,
    completionTokens: 50,
    contextUsedTokens: 150,
    cost,
  };
}

function session(cost: unknown): IInteractiveSessionRecord {
  const at = new Date('2026-09-05T10:00:00.000Z');
  const entry = (id: string, type: string, data: Record<string, unknown>) => ({
    id,
    timestamp: at,
    category: 'event' as const,
    type,
    data: data as never,
  });
  return {
    id: 's1',
    cwd: '/fixture',
    createdAt: at.toISOString(),
    updatedAt: at.toISOString(),
    messages: [],
    history: [
      entry('turn', 'usage-observation', {
        usageObservationId: 'turn-1',
        turnId: 'turn-1',
        outcome: 'success',
        promptExecutionStartedAt: '2026-09-05T09:59:59.000Z',
        promptExecutionEndedAt: '2026-09-05T10:00:00.000Z',
        promptExecutionOutcome: 'success',
        promptExecutionTraceId: TRACE_ID,
        promptExecutionSpanId: ROOT_SPAN_ID,
        usage: snapshot(cost),
      }),
      entry('call', 'provider-call-trace', {
        traceId: TRACE_ID,
        parentSpanId: ROOT_SPAN_ID,
        spanId: 'abcdef1234567890',
        startedAt: '2026-09-05T09:59:59.100Z',
        endedAt: '2026-09-05T09:59:59.900Z',
        outcome: 'success',
        round: 1,
        disposition: 'invoked',
        usage: {
          provenance: 'complete',
          promptTokens: 100,
          completionTokens: 50,
          totalTokens: 150,
        },
        cost,
      }),
      entry('summary', 'usage-summary', snapshot(cost)),
    ],
  };
}

function gauge(record: IInteractiveSessionRecord, name: string): number | undefined {
  const payload = createOtlpUsageSnapshot(
    [record],
    new Date('2026-09-05T12:00:00.000Z'),
    'v',
    'agent',
  );
  const metrics = (
    payload.resourceMetrics[0] as {
      scopeMetrics: [
        { metrics: Array<{ name: string; gauge: { dataPoints: [{ asDouble: number }] } }> },
      ];
    }
  ).scopeMetrics[0].metrics;
  return metrics.find((metric) => metric.name === name)?.gauge.dataPoints[0].asDouble;
}

describe.each(MALFORMED_COSTS)('a stored cost of %j', (cost) => {
  const record = session(cost);

  it('is unknown in the personal report, with its tokens still counted', () => {
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [record],
    });
    expect(report.totals).toMatchObject({ turns: 1, totalTokens: 150 });
    expect(report.totals.cost.status).toBe('unknown');
    expect(report.totals.cost.unpriced).toBeGreaterThan(0);
    expect(report.byModel.every((row) => row.cost.status === 'unknown')).toBe(true);
  });

  it('is unknown in the per-source report', () => {
    const report = summarizeUsageBySource({ id: 's1', history: record.history });
    expect(report.totalTokens).toBe(150);
    expect(report.cost).toEqual({ status: 'unknown', unpriced: 1 });
    expect(report.bySource[0]?.cost).toEqual({ status: 'unknown', unpriced: 1 });
  });

  it('is an unknown observation in the usage snapshot, adding no cost', () => {
    expect(gauge(record, 'agent.cost.usd.known')).toBe(0);
    expect(gauge(record, 'agent.cost.unknown_observations')).toBe(1);
  });

  it('is an unknown provider call in the trace projection, adding no cost', () => {
    const traces = createOtlpPromptRootTraces([record], 'v', 'agent');
    expect(traces.callMetrics).toMatchObject({
      invoked: 1,
      estimatedCostUsd: 0,
      billedCostUsd: 0,
      unknownCost: 1,
    });
  });
});
