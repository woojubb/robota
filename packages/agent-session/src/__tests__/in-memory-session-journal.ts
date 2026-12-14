import { isUniversalValueEqual } from '@robota-sdk/agent-core';
import type { TExecutionJournalRecord } from '@robota-sdk/agent-core';

import { ExecutionJournalStoreError } from '../execution-journal-store.js';
import type { IExecutionSeal, ISessionExecutionJournal } from '../execution-journal-store.js';

/**
 * A session journal that keeps everything in memory: what a host without a file system, or a test,
 * supplies for the port. Every member of the port is synchronous where the port says so.
 */
export function inMemorySessionJournal(): ISessionExecutionJournal & {
  /** The order in which the journal was asked to seal and to move the position, for assertions. */
  readonly log: string[];
} {
  const records = new Map<string, TExecutionJournalRecord[]>();
  const seals = new Map<string, IExecutionSeal>();
  const log: string[] = [];
  let position: string | undefined;
  return {
    log,
    async read(executionId) {
      return structuredClone(records.get(executionId) ?? []);
    },
    async append(record) {
      if (seals.has(record.executionId))
        throw new ExecutionJournalStoreError('sealed', 'The execution is sealed');
      const saved = records.get(record.executionId) ?? [];
      if (!saved.some((existing) => existing.recordId === record.recordId))
        records.set(record.executionId, [...saved, structuredClone(record)]);
    },
    async unresolved() {
      return [...records.keys()].filter((executionId) => !seals.has(executionId));
    },
    async seal(executionId, outcome) {
      log.push(`seal:${executionId}`);
      const first = seals.get(executionId);
      if (first) {
        if (
          first.reason !== outcome.reason ||
          (outcome.evidence !== undefined &&
            !isUniversalValueEqual(first.evidence, outcome.evidence))
        )
          throw new ExecutionJournalStoreError('sealed', 'The execution was already sealed');
        return first;
      }
      const seal: IExecutionSeal = {
        reason: outcome.reason,
        sealedAt: new Date(0).toISOString(),
        records: records.get(executionId)?.length ?? 0,
        ...(outcome.note === undefined ? {} : { note: outcome.note }),
        ...(outcome.evidence === undefined
          ? {}
          : { evidence: JSON.parse(JSON.stringify(outcome.evidence)) }),
      };
      seals.set(executionId, seal);
      return seal;
    },
    async sealOf(executionId) {
      return seals.get(executionId);
    },
    restartPosition: {
      current: () => position,
      advanceIfNone(executionId, assertWriter) {
        if (position !== undefined) return false;
        assertWriter();
        log.push(`advance:${executionId}`);
        position = executionId;
        return true;
      },
      retireIfCurrent(assertWriter, expected) {
        if (position === undefined || (expected !== undefined && position !== expected))
          return false;
        assertWriter();
        log.push(`retire:${position}`);
        position = undefined;
        return true;
      },
    },
  };
}
