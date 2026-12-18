/**
 * How far each connector's sync runs confirmed they read: one owner-only file per connector in an
 * owner-only directory, written atomically, with the latest few reports. It is the host's own record of
 * what a run said about itself after the host checked it; the goal's run history says only that a run
 * ended, which is not evidence of what it covered. Forgotten when the sync is turned off or the
 * connector is removed.
 */
import type { IStateFiles } from '../base/host/host.js';

const CONNECTOR_ID = /^connector-[a-z0-9-]{1,60}$/;
/** How many reports are kept for a connector: enough to find the last finished run's. */
const KEPT_ENTRIES = 20;

export interface ISyncProgressEntry {
  readonly runId: string;
  /** The receipt time of the last item the run fully handled, when it handled any. */
  readonly through?: string;
  /** Whether the run reached the end of what the service had from its start point on. */
  readonly complete: boolean;
  readonly at: string;
}

export interface ISyncProgressStore {
  /** The kept reports of a connector, oldest first. */
  list(connectorId: string): readonly ISyncProgressEntry[];
  record(connectorId: string, entry: ISyncProgressEntry): void;
  forget(connectorId: string): void;
}

function isEntry(value: unknown): value is ISyncProgressEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry['runId'] === 'string' &&
    typeof entry['complete'] === 'boolean' &&
    typeof entry['at'] === 'string' &&
    (entry['through'] === undefined || typeof entry['through'] === 'string')
  );
}

export function createFileSyncProgress(files: IStateFiles): ISyncProgressStore {
  const nameOf = (id: string): string => {
    if (!CONNECTOR_ID.test(id)) throw new Error('Invalid connector id');
    return `${id}.json`;
  };
  const read = (id: string): ISyncProgressEntry[] => {
    const name = nameOf(id);
    try {
      const text = files.read(name);
      if (text === undefined) return [];
      const parsed = JSON.parse(text) as { entries?: unknown };
      return Array.isArray(parsed.entries) ? parsed.entries.filter(isEntry) : [];
    } catch {
      // allow-fallback: an unreadable record confirms nothing, so the sync starts as it did before there was one.
      return [];
    }
  };
  return {
    list: read,
    record(id, entry) {
      const name = nameOf(id);
      const entries = [...read(id), entry].slice(-KEPT_ENTRIES);
      files.write(name, `${JSON.stringify({ entries })}\n`);
    },
    forget(id) {
      files.remove(nameOf(id));
    },
  };
}
