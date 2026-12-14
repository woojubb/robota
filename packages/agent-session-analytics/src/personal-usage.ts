import {
  normalizeActivities,
  normalizeRecord,
  type INormalizedActivity,
  type INormalizedObservation,
} from './personal-usage-decode.js';

import type {
  IPersonalUsageDimension,
  IPersonalUsageActivity,
  IPersonalUsageReport,
  IPersonalUsageRequest,
  IPersonalUsageTotals,
  IUsageSource,
} from '@robota-sdk/agent-interface/analytics';
import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

const SHORT_PERIOD_DAYS = 7;
const LONG_PERIOD_DAYS = 30;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

export interface IPersonalUsageSnapshot {
  readonly request: IPersonalUsageRequest;
  readonly now: Date;
  readonly records: readonly IInteractiveSessionRecord[];
  readonly corruptSessionIds?: readonly string[];
  readonly unsupportedSessionIds?: readonly string[];
  /** Saved sessions that are sealed and could not be opened, so are not in `records`. */
  readonly lockedSessionCount?: number;
}

interface IMutableTotals {
  sessions: Set<string>;
  observations: number;
  turns: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  hasUnknownCost: boolean;
  hasEstimatedCost: boolean;
  /** Turns (not advisor/tool shares) whose cost could not be priced; a subset of `hasUnknownCost`. */
  unpricedTurns: number;
}

function createMutableTotals(): IMutableTotals {
  return {
    sessions: new Set<string>(),
    observations: 0,
    turns: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    costUsd: 0,
    hasUnknownCost: false,
    hasEstimatedCost: false,
    unpricedTurns: 0,
  };
}

function dateKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function calendarKeys(now: Date, timezone: string, count: number): string[] {
  // First resolve the current LOCAL date (also validates the IANA timezone), then perform date-only
  // arithmetic in UTC. Subtracting 24-hour instants can skip a local calendar date during the first
  // hour after a spring-forward transition; date-only arithmetic cannot.
  const [year, month, day] = dateKey(now, timezone).split('-').map(Number);
  const localDate = new Date(Date.UTC(year!, month! - 1, day!));
  return Array.from({ length: count }, (_, index) => {
    const value = new Date(localDate);
    value.setUTCDate(value.getUTCDate() - (count - index - 1));
    return value.toISOString().slice(0, ISO_DATE_LENGTH);
  });
}

function activityDimensions(items: readonly INormalizedActivity[]): IPersonalUsageActivity[] {
  const counts = new Map<string, { item: INormalizedActivity; count: number }>();
  for (const item of items) {
    const current = counts.get(item.key);
    counts.set(item.key, { item, count: (current?.count ?? 0) + 1 });
  }
  return [...counts.values()]
    .map(({ item, count }) => ({
      key: item.key,
      label: item.label,
      kind: item.kind,
      count,
    }))
    .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));
}

function addObservation(target: IMutableTotals, item: INormalizedObservation): void {
  const usage = item.observation.usage;
  target.sessions.add(item.sessionId);
  target.observations += 1;
  // A consulted model's usage (the advisor, a tool source) belongs to the turn that consulted it;
  // it adds tokens and cost, not a turn.
  const isTurn = item.origin === 'observation' && item.observation.source?.scope !== 'tool';
  if (isTurn) target.turns += 1;
  target.promptTokens += usage?.promptTokens ?? 0;
  target.completionTokens += usage?.completionTokens ?? 0;
  target.totalTokens += usage?.totalTokens ?? 0;
  target.costUsd += usage?.costUsd ?? 0;
  if (usage?.costStatus === 'estimated') {
    target.hasEstimatedCost = true;
  } else {
    target.hasUnknownCost = true;
    if (isTurn) target.unpricedTurns += 1;
  }
}

/**
 * Group a turn by model or provider. A turn that ran on more than one model is split by its shares,
 * so each model is charged only what it spent; the turn still counts once in every group it touched.
 */
function modelDimensions(
  items: readonly INormalizedObservation[],
  keyOf: (share: { providerId?: string; modelId?: string }) => string,
): IPersonalUsageDimension[] {
  const parts: INormalizedObservation[] = [];
  for (const item of items) {
    const shares = item.observation.modelShares;
    if (shares === undefined) {
      parts.push(item);
      continue;
    }
    const byKey = new Map<string, INormalizedObservation>();
    for (const share of shares) {
      const key = keyOf(share);
      const current = byKey.get(key)?.observation.usage;
      const usage = item.observation.usage;
      const costStatus =
        share.costStatus === 'unknown' || current?.costStatus === 'unknown'
          ? ('unknown' as const)
          : ('estimated' as const);
      byKey.set(key, {
        ...item,
        observation: {
          ...item.observation,
          providerId: share.providerId,
          modelId: share.modelId,
          usage: {
            kind: usage?.kind ?? 'estimated',
            scope: 'turn',
            contextUsedTokens: usage?.contextUsedTokens ?? 0,
            ...(usage?.contextMaxTokens !== undefined && usage.contextUsedPercentage !== undefined
              ? {
                  contextMaxTokens: usage.contextMaxTokens,
                  contextUsedPercentage: usage.contextUsedPercentage,
                }
              : {}),
            promptTokens: (current?.promptTokens ?? 0) + share.promptTokens,
            completionTokens: (current?.completionTokens ?? 0) + share.completionTokens,
            totalTokens: (current?.totalTokens ?? 0) + share.totalTokens,
            costStatus,
            ...(costStatus === 'estimated' && {
              costUsd: (current?.costUsd ?? 0) + (share.costUsd ?? 0),
            }),
          },
        },
      });
    }
    parts.push(...byKey.values());
  }
  return dimensions(parts, (item) => keyOf(item.observation));
}

function freezeTotals(totals: IMutableTotals): IPersonalUsageTotals {
  return {
    sessions: totals.sessions.size,
    turns: totals.turns,
    promptTokens: totals.promptTokens,
    completionTokens: totals.completionTokens,
    totalTokens: totals.totalTokens,
    costUsd: totals.costUsd,
    // `costUsd` already sums every priced turn regardless of what else in the aggregate is unpriced,
    // so one unpriced observation (a legacy row, an unknown model, an unpriced advisor call) must never
    // by itself turn an otherwise-priced total into `unknown` — only the absence of ANY priced turn does.
    costStatus: totals.hasEstimatedCost ? 'estimated' : 'unknown',
    ...(totals.unpricedTurns > 0 ? { unpricedTurns: totals.unpricedTurns } : {}),
  };
}

function dimensions(
  items: readonly INormalizedObservation[],
  keyOf: (item: INormalizedObservation) => string,
): IPersonalUsageDimension[] {
  const groups = new Map<string, IMutableTotals>();
  for (const item of items) {
    const key = keyOf(item);
    const totals = groups.get(key) ?? createMutableTotals();
    addObservation(totals, item);
    groups.set(key, totals);
  }
  return [...groups.entries()]
    .map(([key, totals]) => {
      const frozen = freezeTotals(totals);
      return { key, label: key, frozen, sessionIds: [...totals.sessions].sort() };
    })
    .map(({ key, label, frozen, sessionIds }) => ({
      key,
      label,
      turns: frozen.turns,
      promptTokens: frozen.promptTokens,
      completionTokens: frozen.completionTokens,
      totalTokens: frozen.totalTokens,
      costUsd: frozen.costUsd,
      costStatus: frozen.costStatus,
      sessionIds,
    }))
    .sort(
      (left, right) => right.totalTokens - left.totalTokens || left.key.localeCompare(right.key),
    );
}

function sourceKey(source: IUsageSource | undefined): string {
  if (!source) return 'unknown';
  return source.id ? `${source.scope}:${source.id}` : source.scope;
}

interface ISelectedUsage {
  readonly observations: INormalizedObservation[];
  readonly activities: INormalizedActivity[];
  readonly duplicateObservations: number;
  readonly legacyObservations: number;
}

function isIncluded(at: Date, input: IPersonalUsageSnapshot, dates: ReadonlySet<string>): boolean {
  return at.getTime() <= input.now.getTime() && dates.has(dateKey(at, input.request.timezone));
}

function selectUsage(input: IPersonalUsageSnapshot, dates: ReadonlySet<string>): ISelectedUsage {
  const observations: INormalizedObservation[] = [];
  const activities: INormalizedActivity[] = [];
  const seenObservations = new Set<string>();
  const seenActivities = new Set<string>();
  let duplicateObservations = 0;
  let legacyObservations = 0;
  for (const record of input.records) {
    for (const item of normalizeRecord(record)) {
      if (!isIncluded(item.at, input, dates)) continue;
      if (seenObservations.has(item.id)) {
        duplicateObservations += 1;
        continue;
      }
      seenObservations.add(item.id);
      observations.push(item);
      if (item.origin === 'legacy-summary') legacyObservations += 1;
    }
    for (const activity of normalizeActivities(record)) {
      if (!isIncluded(activity.at, input, dates) || seenActivities.has(activity.id)) continue;
      seenActivities.add(activity.id);
      activities.push(activity);
    }
  }
  return { observations, activities, duplicateObservations, legacyObservations };
}

/**
 * The earliest included observation or activity time for each session, ISO-formatted. A timestamp,
 * not content — the one thing this report can say about a session outside a GUI's own local listing.
 */
function firstSeenBySession(selection: ISelectedUsage): Record<string, string> {
  const earliest = new Map<string, number>();
  const note = (sessionId: string, at: Date): void => {
    const time = at.getTime();
    const current = earliest.get(sessionId);
    if (current === undefined || time < current) earliest.set(sessionId, time);
  };
  for (const item of selection.observations) note(item.sessionId, item.at);
  for (const activity of selection.activities) note(activity.sessionId, activity.at);
  const result: Record<string, string> = {};
  for (const [sessionId, time] of earliest) result[sessionId] = new Date(time).toISOString();
  return result;
}

function accumulateUsage(
  input: IPersonalUsageSnapshot,
  keys: readonly string[],
  selection: ISelectedUsage,
): { totals: IMutableTotals; byDay: Map<string, IMutableTotals> } {
  const totals = createMutableTotals();
  const byDay = new Map(keys.map((key) => [key, createMutableTotals()]));
  for (const item of selection.observations) {
    addObservation(totals, item);
    addObservation(byDay.get(dateKey(item.at, input.request.timezone))!, item);
  }
  for (const activity of selection.activities) {
    totals.sessions.add(activity.sessionId);
    byDay.get(dateKey(activity.at, input.request.timezone))?.sessions.add(activity.sessionId);
  }
  return { totals, byDay };
}

export function summarizePersonalUsage(input: IPersonalUsageSnapshot): IPersonalUsageReport {
  const count = input.request.period === '30d' ? LONG_PERIOD_DAYS : SHORT_PERIOD_DAYS;
  const keys = calendarKeys(input.now, input.request.timezone, count);
  const selection = selectUsage(input, new Set(keys));
  const { totals, byDay } = accumulateUsage(input, keys, selection);
  const selected = selection.observations;

  return {
    schemaVersion: 1,
    generatedAt: input.now.toISOString(),
    period: input.request.period,
    timezone: input.request.timezone,
    interval: { startDate: keys[0]!, endDate: keys.at(-1)! },
    totals: freezeTotals(totals),
    daily: keys.map((date, index) => ({
      date,
      partial: index === keys.length - 1,
      totals: freezeTotals(byDay.get(date)!),
      sessionIds: [...byDay.get(date)!.sessions].sort(),
    })),
    byModel: modelDimensions(selected, (share) => share.modelId ?? 'unknown'),
    byProvider: modelDimensions(selected, (share) => share.providerId ?? 'unknown'),
    bySurface: dimensions(selected, (item) => item.observation.surface ?? 'unknown'),
    bySource: dimensions(selected, (item) => sourceKey(item.observation.source)),
    byActivity: activityDimensions(selection.activities),
    sessionIds: [...totals.sessions].sort(),
    sessionFirstSeen: firstSeenBySession(selection),
    coverage: {
      validSessions: input.records.length,
      corruptSessions: input.corruptSessionIds?.length ?? 0,
      unsupportedSessions: input.unsupportedSessionIds?.length ?? 0,
      ...(input.lockedSessionCount !== undefined && input.lockedSessionCount > 0
        ? { lockedSessions: input.lockedSessionCount }
        : {}),
      duplicateObservations: selection.duplicateObservations,
      legacyObservations: selection.legacyObservations,
      unknownModelObservations: selected.filter(
        (item) => !item.observation.modelId && !item.observation.modelShares,
      ).length,
      unknownProviderObservations: selected.filter(
        (item) => !item.observation.providerId && !item.observation.modelShares,
      ).length,
      unknownSurfaceObservations: selected.filter(
        (item) => !item.observation.surface || item.observation.surface === 'unknown',
      ).length,
      corruptSessionIds: [...(input.corruptSessionIds ?? [])].sort(),
      unsupportedSessionIds: [...(input.unsupportedSessionIds ?? [])].sort(),
    },
  };
}
