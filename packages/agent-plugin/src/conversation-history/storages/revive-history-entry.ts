import type { IConversationHistoryEntry } from '../types';

/** Revive Date fields lost to JSON serialization (timestamps round-trip as ISO strings). */
export function reviveHistoryEntry(entry: IConversationHistoryEntry): void {
  entry.startTime = new Date(entry.startTime);
  entry.lastUpdated = new Date(entry.lastUpdated);
  for (const message of entry.messages) {
    const dated = message as { timestamp?: string | Date };
    if (dated.timestamp) dated.timestamp = new Date(dated.timestamp);
  }
}
