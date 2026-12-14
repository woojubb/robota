import { describe, expect, it } from 'vitest';

import { createOtlpUsageSnapshot } from '../otlp-usage-snapshot.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

describe('OTLP usage snapshot projection', () => {
  it('uses each caller-selected service identity across repeated and concurrent projections', async () => {
    const at = new Date('2026-09-24T00:00:00Z');
    const project = (name: string) => createOtlpUsageSnapshot([], at, 'test', name).resourceMetrics[0];
    const cedar = project('cedar-service');
    const birch = project('birch-service');
    expect(cedar).toMatchObject({ resource: { attributes: expect.arrayContaining([{ key: 'service.name', value: { stringValue: 'cedar-service' } }]) } });
    expect(birch).toMatchObject({ resource: { attributes: expect.arrayContaining([{ key: 'service.name', value: { stringValue: 'birch-service' } }]) } });
    expect(project('cedar-service')).toEqual(cedar);
    expect(await Promise.all(['cedar-service', 'birch-service'].map(async (name) => project(name)))).toEqual([cedar, birch]);
  });

  it.each([undefined, 0, 0.125])(
    'keeps accepted-call costs (%s billed) separate from turn cost',
    (billedCostUsd) => {
    const record: IInteractiveSessionRecord = {
      id: 'private-session', cwd: '/private/path', createdAt: '2026-09-24T00:00:00.000Z', updatedAt: '2026-09-24T00:01:00.000Z', messages: [],
      history: [
        { id: 'root', timestamp: new Date('2026-09-24T00:01:00.000Z'), category: 'event', type: 'usage-observation', data: {
          usageObservationId: 'turn-1', turnId: 'turn-1', outcome: 'success',
          promptExecutionStartedAt: '2026-09-24T00:00:59.000Z', promptExecutionEndedAt: '2026-09-24T00:01:00.000Z', promptExecutionOutcome: 'success',
          promptExecutionTraceId: '1234567890abcdef1234567890abcdef', promptExecutionSpanId: '1234567890abcdef',
          usage: { kind: 'exact', scope: 'turn', totalTokens: 150, promptTokens: 100, completionTokens: 50, contextUsedTokens: 150, contextMaxTokens: 1000, contextUsedPercentage: 15, cost: { status: 'estimated', amountMicroUsd: 750 } },
        } },
        { id: 'call', timestamp: new Date('2026-09-24T00:00:59.900Z'), category: 'event', type: 'provider-call-trace', data: {
          traceId: '1234567890abcdef1234567890abcdef', parentSpanId: '1234567890abcdef', spanId: 'abcdef1234567890',
          startedAt: '2026-09-24T00:00:59.100Z', endedAt: '2026-09-24T00:00:59.900Z', outcome: 'success', round: 1,
          disposition: 'invoked', modelId: 'gpt-4o',
          usage: { provenance: 'complete', promptTokens: 100, completionTokens: 50, totalTokens: 150 },
          cost: billedCostUsd === undefined
            ? { status: 'estimated', amountMicroUsd: 750 }
            : { status: 'billed', amountMicroUsd: billedCostUsd * 1_000_000 },
        } },
      ],
    };
    const at = new Date('2026-09-24T02:00:00.000Z');
    const metrics = (createOtlpUsageSnapshot([record], at, 'test', 'agent').resourceMetrics[0] as { scopeMetrics: [{ metrics: Array<{ name: string; gauge: { dataPoints: [{ asDouble: number }] } }> }] }).scopeMetrics[0].metrics;
    const value = (name: string) => metrics.find((metric) => metric.name === name)?.gauge.dataPoints[0].asDouble;
    expect(value('agent.token.total')).toBe(150);
    expect(value('agent.provider_call.count')).toBe(1);
    expect(value('agent.provider_call.token.input.known')).toBe(100);
    expect(value('agent.cost.usd.known')).toBe(0.00075);
    expect(value('agent.provider_call.cost.usd.estimated')).toBeCloseTo(billedCostUsd === undefined ? 0.00075 : 0);
    expect(value('agent.provider_call.cost.usd.billed')).toBe(billedCostUsd ?? 0);
    expect(value('agent.provider_call.cost.billed_count')).toBe(billedCostUsd === undefined ? 0 : 1);
    record.history!.push({ ...record.history![1]!, id: 'duplicate' });
    const duplicateMetrics = (createOtlpUsageSnapshot([record], at, 'test', 'agent').resourceMetrics[0] as { scopeMetrics: [{ metrics: Array<{ name: string; gauge: { dataPoints: [{ asDouble: number }] } }> }] }).scopeMetrics[0].metrics;
    expect(duplicateMetrics.find((metric) => metric.name === 'agent.provider_call.count')?.gauge.dataPoints[0].asDouble).toBe(0);
    expect(duplicateMetrics.find((metric) => metric.name === 'agent.provider_call.cost.billed_count')?.gauge.dataPoints[0].asDouble).toBe(0);
  });
  it('keeps missing cost and token split visibly unknown', () => {
    const record: IInteractiveSessionRecord = {
      id: 'private-session',
      cwd: '/private/path',
      createdAt: '2026-09-24T00:00:00.000Z',
      updatedAt: '2026-09-24T00:01:00.000Z',
      messages: [],
      history: [
        {
          id: 'observation',
          timestamp: new Date('2026-09-24T00:01:00.000Z'),
          category: 'event',
          type: 'usage-observation',
          data: {
            usageObservationId: 'turn-private',
            turnId: 'turn-private',
            outcome: 'success',
            source: { scope: 'background', label: 'private task' },
            usage: {
              kind: 'exact',
              scope: 'turn',
              totalTokens: 12,
              contextUsedTokens: 12,
              contextMaxTokens: 100,
              contextUsedPercentage: 12,
              cost: { status: 'unknown', unpriced: 1 },
            },
          },
        },
      ],
    };
    const payload = createOtlpUsageSnapshot([record], new Date('2026-09-24T02:00:00.000Z'), 'test', 'agent');
    const json = JSON.stringify(payload);
    const metrics = (
      payload.resourceMetrics[0] as {
        scopeMetrics: [
          { metrics: Array<{ name: string; gauge: { dataPoints: [{ asDouble: number }] } }> },
        ];
      }
    ).scopeMetrics[0].metrics;
    const value = (name: string) =>
      metrics.find((metric) => metric.name === name)?.gauge.dataPoints[0].asDouble;
    expect(value('agent.token.total')).toBe(12);
    expect(value('agent.token.input.known')).toBe(0);
    expect(value('agent.token.split_unknown_observations')).toBe(1);
    expect(value('agent.cost.usd.known')).toBe(0);
    expect(value('agent.cost.unknown_observations')).toBe(1);
    expect(json).not.toMatch(/private|turn-private/);
  });

  it('counts a child run and a side call in the tokens, and a side call is not a turn', () => {
    const record: IInteractiveSessionRecord = {
      id: 'session',
      cwd: '/workspace',
      createdAt: '2026-09-24T00:00:00.000Z',
      updatedAt: '2026-09-24T00:01:00.000Z',
      messages: [],
      history: [
        {
          id: 'main',
          timestamp: new Date('2026-09-24T00:01:00.000Z'),
          category: 'event',
          type: 'usage-observation',
          data: {
            usageObservationId: 'main-turn',
            turnId: 'main-turn',
            outcome: 'success',
            usage: {
              kind: 'exact',
              scope: 'turn',
              totalTokens: 5,
              promptTokens: 4,
              completionTokens: 1,
              contextUsedTokens: 5,
              contextMaxTokens: 100,
              contextUsedPercentage: 5,
              cost: { status: 'unknown', unpriced: 1 },
            },
          },
        },
        {
          id: 'child',
          timestamp: new Date('2026-09-24T00:01:00.000Z'),
          category: 'event',
          type: 'usage-observation',
          data: {
            usageObservationId: 'background_task-1',
            outcome: 'success',
            source: { scope: 'background', id: 'task-1', label: 'private work' },
            usage: {
              kind: 'exact',
              scope: 'turn',
              totalTokens: 7,
              promptTokens: 6,
              completionTokens: 1,
              contextUsedTokens: 0,
              cost: { status: 'unknown', unpriced: 1 },
            },
          },
        },
        {
          id: 'title',
          timestamp: new Date('2026-09-24T00:01:00.000Z'),
          category: 'event',
          type: 'usage-observation',
          data: {
            usageObservationId: 'session-title_call-1',
            outcome: 'success',
            source: { scope: 'side', id: 'session-title', label: 'Session title' },
            usage: {
              kind: 'exact',
              scope: 'turn',
              totalTokens: 3,
              promptTokens: 2,
              completionTokens: 1,
              contextUsedTokens: 0,
              cost: { status: 'unknown', unpriced: 1 },
            },
          },
        },
      ],
    };
    const payload = createOtlpUsageSnapshot([record], new Date('2026-09-24T02:00:00.000Z'), 'test', 'agent');
    const metrics = (
      payload.resourceMetrics[0] as {
        scopeMetrics: [
          { metrics: Array<{ name: string; gauge: { dataPoints: [{ asDouble: number }] } }> },
        ];
      }
    ).scopeMetrics[0].metrics;
    const value = (name: string) =>
      metrics.find((metric) => metric.name === name)?.gauge.dataPoints[0].asDouble;
    expect(value('agent.turn.count')).toBe(2);
    expect(value('agent.token.total')).toBe(15);
  });

  it('marks a failed canonical turn with no usage as unknown cost and token split', () => {
    const record: IInteractiveSessionRecord = {
      id: 'session',
      cwd: '/workspace',
      createdAt: '2026-09-24T00:00:00.000Z',
      updatedAt: '2026-09-24T00:01:00.000Z',
      messages: [],
      history: [
        {
          id: 'failed',
          timestamp: new Date('2026-09-24T00:01:00.000Z'),
          category: 'event',
          type: 'usage-observation',
          data: { usageObservationId: 'failed', turnId: 'failed', outcome: 'failure' },
        },
      ],
    };
    const payload = createOtlpUsageSnapshot([record], new Date('2026-09-24T02:00:00.000Z'), 'test', 'agent');
    const metrics = (
      payload.resourceMetrics[0] as {
        scopeMetrics: [
          { metrics: Array<{ name: string; gauge: { dataPoints: [{ asDouble: number }] } }> },
        ];
      }
    ).scopeMetrics[0].metrics;
    const value = (name: string) =>
      metrics.find((metric) => metric.name === name)?.gauge.dataPoints[0].asDouble;
    expect(value('agent.turn.count')).toBe(1);
    expect(value('agent.token.split_unknown_observations')).toBe(1);
    expect(value('agent.cost.unknown_observations')).toBe(1);
  });
});
