import { describe, expect, it } from 'vitest';

import { createOtlpPromptRootTraces } from '../otlp-prompt-root-traces.js';
import { createOtlpUsageSnapshot } from '../otlp-usage-snapshot.js';
import { normalizeRecord } from '../personal-usage-decode.js';
import { summarizePersonalUsage } from '../personal-usage.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

function record(
  id: string,
  entries: ReadonlyArray<{ id: string; at: string; data: Record<string, unknown> }>,
): IInteractiveSessionRecord {
  return {
    id,
    cwd: '/fixture',
    createdAt: entries[0]?.at ?? '2026-09-01T00:00:00.000Z',
    updatedAt: entries.at(-1)?.at ?? '2026-09-01T00:00:00.000Z',
    messages: [],
    history: entries.map((entry) => ({
      id: entry.id,
      timestamp: new Date(entry.at),
      category: 'event',
      type: 'usage-observation',
      data: entry.data,
    })),
  };
}

describe('summarizePersonalUsage', () => {
  it('reads the stored cost with its status and amount', () => {
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [record('s1', [{
        id: 'e1', at: '2026-09-05T10:00:00.000Z', data: {
          usageObservationId: 'obs-1', turnId: 'obs-1', outcome: 'success',
          usage: { kind: 'exact', scope: 'turn', totalTokens: 100, promptTokens: 60, completionTokens: 40, contextUsedTokens: 100, contextMaxTokens: 1000, contextUsedPercentage: 10, cost: { status: 'billed', amountMicroUsd: 10_000 } },
        },
      }])],
      corruptSessionIds: [], unsupportedSessionIds: [],
    });
    expect(report.totals.cost).toEqual({ status: 'billed', amountMicroUsd: 10_000 });
  });
  describe('a snapshot that states no context window', () => {
    const observation = (usage: Record<string, unknown>) =>
      record('s1', [
        {
          id: 'e1',
          at: '2026-09-05T10:00:00.000Z',
          data: { usageObservationId: 'obs-1', turnId: 'obs-1', outcome: 'success', usage },
        },
      ]);
    const base = {
      kind: 'exact',
      scope: 'turn',
      totalTokens: 100,
      promptTokens: 60,
      completionTokens: 40,
      contextUsedTokens: 100,
      cost: { status: 'unknown', unpriced: 1 },
    };

    it('decodes with neither field, and states no zero in their place', () => {
      const [decoded] = normalizeRecord(observation(base)).observations;
      expect(decoded?.observation.usage).toMatchObject({ totalTokens: 100, contextUsedTokens: 100 });
      expect(decoded?.observation.usage).not.toHaveProperty('contextMaxTokens');
      expect(decoded?.observation.usage).not.toHaveProperty('contextUsedPercentage');
    });

    it('decodes with both fields', () => {
      const [decoded] = normalizeRecord(
        observation({ ...base, contextMaxTokens: 1000, contextUsedPercentage: 10 }),
      ).observations;
      expect(decoded?.observation.usage).toMatchObject({
        contextMaxTokens: 1000,
        contextUsedPercentage: 10,
      });
    });

    it('refuses a snapshot with only one of the two fields', () => {
      for (const share of [{ contextMaxTokens: 1000 }, { contextUsedPercentage: 10 }]) {
        const [decoded] = normalizeRecord(observation({ ...base, ...share })).observations;
        expect(decoded?.observation.usage).toBeUndefined();
      }
    });

    it('counts the turn in a personal usage report', () => {
      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [observation(base)],
        corruptSessionIds: [],
        unsupportedSessionIds: [],
      });
      expect(report.totals).toMatchObject({ turns: 1, totalTokens: 100 });
    });
  });

  it('counts an advisor call as tokens and cost of its turn, not as a turn of its own', () => {
    const usage = (tokens: number, costUsd: number) => ({
      kind: 'exact', scope: 'turn', totalTokens: tokens, promptTokens: tokens, completionTokens: 0,
      contextUsedTokens: 0,
      cost: { status: 'estimated', amountMicroUsd: Math.round(costUsd * 1_000_000) },
    });
    const source = { scope: 'side', id: 'advisor:big-model', label: 'Advisor (big-model)' };
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [record('s1', [
        { id: 'e1', at: '2026-09-05T10:00:00.000Z', data: {
          usageObservationId: 'turn-1', turnId: 'turn-1', outcome: 'success',
          modelId: 'small-model', providerId: 'vendor-a', usage: usage(100, 0.01),
        } },
        { id: 'e2', at: '2026-09-05T10:00:30.000Z', data: {
          usageObservationId: 'advisor_1', turnId: 'turn-1', outcome: 'success',
          modelId: 'big-model', providerId: 'vendor-b', source, usage: usage(300, 0.05),
        } },
      ])],
      corruptSessionIds: [], unsupportedSessionIds: [],
    });
    expect(report.totals).toMatchObject({ turns: 1, totalTokens: 400 });
    expect(report.totals.cost).toEqual({ status: 'estimated', amountMicroUsd: 60_000 });
  });

  it('attributes a side call to its provider and model without a turn or prompt root', () => {
    const session = record('s1', []);
    const usage = {
      kind: 'exact',
      scope: 'turn',
      totalTokens: 16,
      promptTokens: 12,
      completionTokens: 4,
      contextUsedTokens: 0,
      cost: { status: 'estimated', amountMicroUsd: 150 },
    };
    const source = { scope: 'side', id: 'session-title', label: 'Session title' };
    // A side call is recorded as every call is: one observation naming the route that answered.
    session.history = [
      {
        id: 'usage-observation_session-title_call-1',
        timestamp: new Date('2026-09-05T10:00:00.000Z'),
        category: 'event',
        type: 'usage-observation',
        data: {
          usageObservationId: 'session-title_call-1',
          outcome: 'success',
          surface: 'cli',
          providerId: 'test-provider',
          modelId: 'test-model',
          usage,
          source,
        },
      },
    ];
    const now = new Date('2026-09-06T12:00:00.000Z');
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now,
      records: [session],
    });

    expect(report.coverage.invalidObservations).toBe(0);
    expect(report.totals).toMatchObject({
      turns: 0,
      totalTokens: 16,
      cost: { status: 'estimated', amountMicroUsd: 150 },
    });
    expect(report.byProvider).toMatchObject([{ key: 'test-provider', turns: 0, totalTokens: 16 }]);
    expect(report.byModel).toMatchObject([{ key: 'test-model', turns: 0, totalTokens: 16 }]);
    expect(createOtlpPromptRootTraces([session], '1', 'fixture').coverage).toMatchObject({
      exported: 0,
      missing: 0,
    });
    expect(createOtlpUsageSnapshot([session], now, '1', 'fixture')).toMatchObject({
      resourceMetrics: [{
        scopeMetrics: [{
          metrics: expect.arrayContaining([
            expect.objectContaining({
              name: 'agent.turn.count',
              gauge: { dataPoints: [expect.objectContaining({ asDouble: 0 })] },
            }),
          ]),
        }],
      }],
    });
  });

  it('creates complete 7-day buckets and de-duplicates canonical observations', () => {
    const observation = {
      usageObservationId: 'obs-1',
      turnId: 'turn-1',
      outcome: 'success',
      modelId: 'gpt-5.6-sol',
      providerId: 'openai',
      surface: 'cli',
      usage: {
        kind: 'exact',
        scope: 'turn',
        totalTokens: 100,
        promptTokens: 60,
        completionTokens: 40,
        contextUsedTokens: 100,
        contextMaxTokens: 200_000,
        contextUsedPercentage: 0.05,
        cost: { status: 'estimated', amountMicroUsd: 10_000 },
      },
    };
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [
        record('s1', [
          { id: 'e1', at: '2026-09-05T10:00:00.000Z', data: observation },
          { id: 'e2', at: '2026-09-05T10:01:00.000Z', data: observation },
        ]),
      ],
      corruptSessionIds: ['bad'],
      unsupportedSessionIds: ['future'],
    });

    expect(report.schemaVersion).toBe(1);
    expect(report.daily).toHaveLength(7);
    expect(report.daily.map((bucket) => bucket.date)).toEqual([
      '2026-08-31',
      '2026-09-01',
      '2026-09-02',
      '2026-09-03',
      '2026-09-04',
      '2026-09-05',
      '2026-09-06',
    ]);
    expect(report.totals).toMatchObject({ sessions: 1, turns: 1, totalTokens: 100 });
    expect(report.byModel[0]).toMatchObject({ key: 'gpt-5.6-sol', turns: 1 });
    expect(report.byModel[0]?.sessionIds).toEqual(['s1']);
    expect(report.bySurface[0]).toMatchObject({ key: 'cli', totalTokens: 100 });
    expect(report.daily.find((day) => day.date === '2026-09-05')?.sessionIds).toEqual(['s1']);
    expect(report.coverage).toMatchObject({
      duplicateObservations: 1,
      corruptSessions: 1,
      unsupportedSessions: 1,
    });
    expect(JSON.stringify(report)).not.toContain('/fixture');
  });

  it('counts a usage entry in the old shape as invalid and adds no tokens', () => {
    const oldShape: IInteractiveSessionRecord = {
      id: 'old',
      cwd: '/secret/project',
      createdAt: '2026-09-05T00:00:00.000Z',
      updatedAt: '2026-09-05T01:00:00.000Z',
      messages: [],
      history: [
        {
          id: 'old-summary',
          timestamp: new Date('2026-09-05T01:00:00.000Z'),
          category: 'event',
          type: 'usage-summary',
          data: {
            kind: 'exact',
            scope: 'turn',
            totalTokens: 25,
            contextUsedTokens: 25,
            cost: { status: 'unknown', unpriced: 1 },
          },
        },
        {
          id: 'old-source',
          timestamp: new Date('2026-09-05T01:00:01.000Z'),
          category: 'event',
          type: 'usage-observation',
          data: {
            usageObservationId: 'old-source',
            outcome: 'success',
            source: { scope: 'tool', id: 'advisor' },
            usage: {
              kind: 'exact',
              scope: 'turn',
              totalTokens: 40,
              contextUsedTokens: 0,
              cost: { status: 'unknown', unpriced: 1 },
            },
          },
        },
      ],
    };

    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [oldShape],
    });

    expect(report.totals).toMatchObject({ turns: 0, totalTokens: 0 });
    expect(report.coverage.invalidObservations).toBe(2);
  });

  it("counts a background agent's usage as an observation of its own, not an invalid or older record", () => {
    const background: IInteractiveSessionRecord = record('bg', [
      {
        id: 'e1',
        at: '2026-09-05T10:00:00.000Z',
        data: {
          usageObservationId: 'background_task-1',
          outcome: 'success',
          source: { scope: 'background', id: 'task-1', label: 'reviewer' },
          usage: {
            kind: 'exact',
            scope: 'turn',
            totalTokens: 90,
            promptTokens: 60,
            completionTokens: 30,
            contextUsedTokens: 0,
            cost: { status: 'unknown', unpriced: 1 },
          },
        },
      },
    ]);

    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [background],
    });

    expect(report.coverage.invalidObservations).toBe(0);
    expect(report.totals).toMatchObject({ turns: 1, totalTokens: 90 });
    expect(report.bySource).toMatchObject([{ key: 'background:task-1', totalTokens: 90 }]);
  });

  it('counts a turn and an advisor call once each, without matching entries by content', () => {
    const usage = {
      kind: 'exact',
      scope: 'turn',
      totalTokens: 100,
      promptTokens: 60,
      completionTokens: 40,
      contextUsedTokens: 100,
      cost: { status: 'estimated', amountMicroUsd: 10_000 },
    };
    const session = record('same-content', [
      { id: 'e1', at: '2026-09-05T10:00:00.000Z', data: { usageObservationId: 'turn-1', turnId: 'turn-1', outcome: 'success', usage } },
      {
        id: 'e2',
        at: '2026-09-05T10:00:01.000Z',
        data: {
          usageObservationId: 'advisor_call-1',
          turnId: 'turn-1',
          outcome: 'success',
          source: { scope: 'side', id: 'advisor:big-model' },
          usage,
        },
      },
    ]);

    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [session],
    });

    expect(report.totals).toMatchObject({ turns: 1, totalTokens: 200 });
    expect(report.coverage).toMatchObject({ invalidObservations: 0, duplicateObservations: 0 });
  });

  it('uses local calendar periods across DST and excludes future observations on the partial day', () => {
    const makeObservation = (id: string) => ({
      usageObservationId: id,
      turnId: id,
      outcome: 'success',
      surface: 'cli',
    });
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'America/New_York' },
      now: new Date('2026-03-08T16:00:00.000Z'),
      records: [
        record('dst', [
          {
            id: 'before',
            at: '2026-03-02T05:00:00.000Z',
            data: makeObservation('before'),
          },
          {
            id: 'future',
            at: '2026-03-08T20:00:00.000Z',
            data: makeObservation('future'),
          },
        ]),
      ],
    });

    expect(report.daily.map((day) => day.date)).toEqual([
      '2026-03-02',
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
    ]);
    expect(report.totals.turns).toBe(1);
  });

  it('does not skip the spring-forward date just after local midnight', () => {
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'America/New_York' },
      // 00:30 on the first day after the 2026 spring-forward transition.
      now: new Date('2026-03-09T04:30:00.000Z'),
      records: [],
    });

    expect(report.daily.map((day) => day.date)).toEqual([
      '2026-03-03',
      '2026-03-04',
      '2026-03-05',
      '2026-03-06',
      '2026-03-07',
      '2026-03-08',
      '2026-03-09',
    ]);
  });

  it('counts canonical tool starts and started skill/plugin activations without payload leakage', () => {
    const activityRecord: IInteractiveSessionRecord = {
      id: 'activity',
      cwd: '/private/repo',
      createdAt: '2026-09-05T00:00:00.000Z',
      updatedAt: '2026-09-05T01:00:00.000Z',
      messages: [],
      history: [
        {
          id: 'tool-1',
          timestamp: new Date('2026-09-05T01:00:00.000Z'),
          category: 'event',
          type: 'tool-start',
          data: { toolName: 'Read', firstArg: '/private/secret.txt' },
        },
        {
          id: 'skill-mirror',
          timestamp: new Date('2026-09-05T01:01:00.000Z'),
          category: 'event',
          type: 'skill-activation',
          data: { skillName: 'review', status: 'started' },
        },
      ],
      skillActivationEvents: [
        {
          type: 'skill-activation',
          skillName: 'review',
          qualifiedName: 'plugin:review',
          source: 'plugin',
          invocation: 'user-slash',
          mode: 'inject',
          status: 'started',
          timestamp: '2026-09-05T01:01:00.000Z',
        },
        {
          type: 'skill-activation',
          skillName: 'review',
          source: 'plugin',
          invocation: 'user-slash',
          mode: 'inject',
          status: 'completed',
          timestamp: '2026-09-05T01:02:00.000Z',
        },
      ],
    };

    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [activityRecord],
    });

    expect(report.byActivity).toEqual([
      { key: 'plugin:review', label: 'plugin:review', kind: 'plugin', count: 1 },
      { key: 'tool:Read', label: 'Read', kind: 'tool', count: 1 },
    ]);
    expect(JSON.stringify(report)).not.toContain('/private');
    expect(JSON.stringify(report)).not.toContain('secret.txt');
  });

  it('reports an empty period with unknown cost confidence', () => {
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [],
    });

    expect(report.totals).toMatchObject({ sessions: 0, turns: 0, cost: { status: 'unknown' } });
    expect(report.daily.every((day) => day.totals.cost.status === 'unknown')).toBe(true);
  });

  it('retains a started turn but rejects malformed negative token and inconsistent cost data', () => {
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [
        record('malformed-usage', [
          {
            id: 'bad-metrics',
            at: '2026-09-05T01:00:00.000Z',
            data: {
              usageObservationId: 'bad-metrics',
              turnId: 'bad-metrics',
              outcome: 'success',
              surface: 'cli',
              usage: {
                kind: 'exact',
                scope: 'turn',
                totalTokens: -1,
                contextUsedTokens: 0,
                contextMaxTokens: 100,
                contextUsedPercentage: 0,
                cost: { status: 'estimated', amountMicroUsd: -99 },
              },
            },
          },
        ]),
      ],
    });

    expect(report.totals).toMatchObject({ sessions: 1, turns: 1, totalTokens: 0 });
    expect(report.totals.cost).toEqual({ status: 'unknown', unpriced: 1 });
  });

  it('counts turns from an attached terminal under their own surface', () => {
    const report = summarizePersonalUsage({
      request: { period: '7d', timezone: 'UTC' },
      now: new Date('2026-09-06T12:00:00.000Z'),
      records: [
        record('attached', [
          {
            id: 'attached-turn',
            at: '2026-09-05T01:00:00.000Z',
            data: { usageObservationId: 'a1', turnId: 'a1', outcome: 'success', surface: 'attach' },
          },
        ]),
      ],
    });
    expect(report.bySurface.map((entry) => entry.key)).toEqual(['attach']);
  });

  describe('cost: one unpriced observation never hides an otherwise-priced total', () => {
    const advisorSource = { scope: 'side', id: 'advisor:big-model', label: 'Advisor (big-model)' };

    function priced(
      turnId: string,
      promptTokens: number,
      completionTokens: number,
      costUsd: number,
      extra: Record<string, unknown> = {},
    ) {
      return {
        usageObservationId: turnId,
        turnId,
        outcome: 'success',
        usage: {
          kind: 'estimated',
          scope: 'turn',
          totalTokens: promptTokens + completionTokens,
          promptTokens,
          completionTokens,
          contextUsedTokens: 0,
          contextMaxTokens: 0,
          contextUsedPercentage: 0,
          cost: { status: 'estimated', amountMicroUsd: Math.round(costUsd * 1_000_000) },
        },
        ...extra,
      };
    }

    function unpriced(
      turnId: string,
      tokens: number,
      extra: Record<string, unknown> = {},
    ) {
      return {
        usageObservationId: turnId,
        turnId,
        outcome: 'success',
        usage: {
          kind: 'estimated',
          scope: 'turn',
          totalTokens: tokens,
          contextUsedTokens: 0,
          contextMaxTokens: 0,
          contextUsedPercentage: 0,
          cost: { status: 'unknown', unpriced: 1 },
        },
        ...extra,
      };
    }

    it('keeps the priced total and counts an advisor call that could not be priced', () => {
      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [
          record('s1', [
            { id: 'e1', at: '2026-09-05T10:00:00.000Z', data: priced('turn-1', 100, 50, 0.5) },
            { id: 'e2', at: '2026-09-05T10:01:00.000Z', data: priced('turn-2', 100, 50, 0.75) },
            {
              id: 'e3',
              at: '2026-09-05T10:02:00.000Z',
              data: unpriced('advisor-1', 500, { source: advisorSource }),
            },
          ]),
        ],
      });

      expect(report.totals.cost).toEqual({
        status: 'estimated',
        amountMicroUsd: 1_250_000,
        unpriced: 1,
      });
      // The unpriced observation was an advisor/tool call, not a turn of its own.
      expect(report.totals.turns).toBe(2);
    });

    it('counts a turn that could not be priced, and keeps summing what could be', () => {
      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [
          record('s1', [
            { id: 'e1', at: '2026-09-05T10:00:00.000Z', data: priced('turn-1', 100, 50, 0.5) },
            { id: 'e2', at: '2026-09-05T10:01:00.000Z', data: priced('turn-2', 100, 50, 0.75) },
            { id: 'e3', at: '2026-09-05T10:02:00.000Z', data: unpriced('turn-3', 500) },
          ]),
        ],
      });

      expect(report.totals).toMatchObject({
        turns: 3,
        cost: { status: 'estimated', amountMicroUsd: 1_250_000, unpriced: 1 },
      });
    });

    it('shows unknown only when nothing in the aggregate could be priced', () => {
      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [
          record('s1', [{ id: 'e1', at: '2026-09-05T10:00:00.000Z', data: unpriced('turn-1', 500) }]),
        ],
      });

      expect(report.totals.cost).toEqual({ status: 'unknown', unpriced: 1 });
    });

    /**
     * Mirrors the fixture in `packages/agent-command/src/session/__tests__/session-command-module.test.ts`
     * ("totals main and advisor usage, pricing the advisor on its own model" / "does not price an
     * unpriced advisor model at the main rate"): the same main-turn tokens/model, the same priced
     * advisor call, and the same unpriced advisor call. `/cost` sums the main turn's own price plus the
     * priced advisor's, and leaves the unpriced advisor out entirely — never repricing it at the main
     * model's rate. The personal-usage report must land on the exact same total for a period holding
     * only this one session, since both readers are summing the same recorded per-turn prices.
     */
    it('matches what /cost reports for the same session (built from the same per-turn records)', () => {
      // 40,000 input tokens at 3 and 10,000 output tokens at 15 USD per million.
      const own = 0.27;
      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [
          record('current-session', [
            {
              id: 'e1',
              at: '2026-09-05T10:00:00.000Z',
              data: priced('turn-1', 40_000, 10_000, own, {
                modelId: 'main-model',
                providerId: 'vendor-a',
              }),
            },
            {
              id: 'e2',
              at: '2026-09-05T10:01:00.000Z',
              data: priced('advisor-priced', 5_000, 2_000, 1.5, {
                modelId: 'big-model',
                providerId: 'vendor-b',
                source: advisorSource,
              }),
            },
            {
              id: 'e3',
              at: '2026-09-05T10:02:00.000Z',
              data: unpriced('advisor-unpriced', 4_000, {
                modelId: 'big-model',
                providerId: 'vendor-b',
                source: advisorSource,
              }),
            },
          ]),
        ],
      });

      expect(report.totals.cost).toEqual({
        status: 'estimated',
        amountMicroUsd: 1_770_000,
        unpriced: 1,
      });
    });
  });

  describe('sessionFirstSeen: a content-free timestamp per session', () => {
    it('records the earliest included observation time for a session', () => {
      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [
          record('s1', [
            {
              id: 'e1',
              at: '2026-09-05T10:00:00.000Z',
              data: { usageObservationId: 't1', turnId: 't1', outcome: 'success' },
            },
            {
              id: 'e2',
              at: '2026-09-05T08:00:00.000Z',
              data: { usageObservationId: 't2', turnId: 't2', outcome: 'success' },
            },
          ]),
        ],
        corruptSessionIds: [],
        unsupportedSessionIds: [],
      });

      expect(report.sessionFirstSeen?.['s1']).toBe('2026-09-05T08:00:00.000Z');
    });

    it('never carries a timestamp — or any of its name/cwd content — for a session outside the reported period', () => {
      const outOfRange: IInteractiveSessionRecord = {
        id: 'stale',
        name: 'Should not appear',
        cwd: '/should/not-appear',
        createdAt: '2020-01-01T00:00:00.000Z',
        updatedAt: '2020-01-01T00:00:00.000Z',
        messages: [],
        history: [],
      };

      const report = summarizePersonalUsage({
        request: { period: '7d', timezone: 'UTC' },
        now: new Date('2026-09-06T12:00:00.000Z'),
        records: [outOfRange],
      });

      expect(report.sessionFirstSeen).toEqual({});
      expect(JSON.stringify(report)).not.toContain('not-appear');
    });
  });
});
