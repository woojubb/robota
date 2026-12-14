import { decodeUsageObservation } from './usage-decode.js';

import type { IHistoryEntry, IUniversalObjectValue, TUniversalValue } from '@robota-sdk/agent-core';
import type {
  IPersonalUsageActivity,
  IUsageObservation,
} from '@robota-sdk/agent-interface/analytics';
import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

export interface INormalizedObservation {
  readonly id: string;
  readonly sessionId: string;
  readonly at: Date;
  readonly observation: IUsageObservation;
}

/** A stored usage entry that could not be read; when it was recorded, if that is known. */
export interface IInvalidObservation {
  readonly at: Date | undefined;
}

export interface INormalizedActivity {
  readonly id: string;
  readonly sessionId: string;
  readonly key: string;
  readonly label: string;
  readonly kind: IPersonalUsageActivity['kind'];
  readonly at: Date;
}

function isRecord(value: TUniversalValue): value is IUniversalObjectValue {
  return (
    typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
  );
}

function optionalString(value: TUniversalValue): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function entryDate(entry: IHistoryEntry): Date | undefined {
  const at = new Date(entry.timestamp);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * The usage observations a record holds, each read through the one decoder. A usage entry that does
 * not decode, and a `usage-summary` entry (a record the session no longer writes), is returned as
 * invalid and adds nothing to any total.
 */
export function normalizeRecord(record: IInteractiveSessionRecord): {
  observations: INormalizedObservation[];
  invalid: IInvalidObservation[];
} {
  const observations: INormalizedObservation[] = [];
  const invalid: IInvalidObservation[] = [];
  for (const entry of record.history ?? []) {
    if (entry.type !== 'usage-observation' && entry.type !== 'usage-summary') continue;
    const at = entryDate(entry);
    const observation =
      entry.type === 'usage-observation' ? decodeUsageObservation(entry.data) : undefined;
    if (!observation || !at) {
      invalid.push({ at });
      continue;
    }
    observations.push({
      id: observation.usageObservationId,
      sessionId: record.id,
      at,
      observation,
    });
  }
  return { observations, invalid };
}

export function normalizeActivities(record: IInteractiveSessionRecord): INormalizedActivity[] {
  const activities: INormalizedActivity[] = [];
  for (const entry of record.history ?? []) {
    const data = entry.data as TUniversalValue;
    if (entry.type !== 'tool-start' || !isRecord(data)) continue;
    const toolName = optionalString(data['toolName']);
    const at = entryDate(entry);
    if (!toolName || !at) continue;
    activities.push({
      id: `tool:${record.id}:${entry.id}`,
      sessionId: record.id,
      key: `tool:${toolName}`,
      label: toolName,
      kind: 'tool',
      at,
    });
  }
  // Activation history mirrors this canonical source and is intentionally not counted again.
  for (const event of record.skillActivationEvents ?? []) {
    if (event.status !== 'started') continue;
    const at = new Date(event.timestamp);
    if (Number.isNaN(at.getTime())) continue;
    activities.push({
      id: `activation:${record.id}:${event.timestamp}:${event.source}:${event.qualifiedName ?? event.skillName}:${event.invocation}`,
      sessionId: record.id,
      key: event.qualifiedName ?? `${event.source}:${event.skillName}`,
      label: event.qualifiedName ?? event.skillName,
      kind: event.source,
      at,
    });
  }
  return activities;
}
