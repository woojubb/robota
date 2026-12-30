import { ConfigurationError } from '@robota-sdk/agent-core';

/** Bounded insertion order for timestamped plugin records, independent of how each plugin aggregates. */
export abstract class MemoryMetricStorage<T extends { timestamp: Date }> {
  private readonly entries: T[] = [];
  private oldest = 0;

  protected constructor(
    private readonly maxEntries: number,
    private readonly keyOf: (entry: T) => string | undefined,
  ) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new ConfigurationError('Max entries must be a positive integer');
    }
  }

  async save(entry: T): Promise<void> {
    const snapshot = { ...entry };
    if (this.entries.length < this.maxEntries) {
      this.entries.push(snapshot);
      return;
    }
    // Replace one slot in place. A capacity of one always wraps back to slot zero.
    this.entries[this.oldest] = snapshot;
    this.oldest = (this.oldest + 1) % this.maxEntries;
  }

  protected read(key?: string, range?: { start: Date; end: Date }): T[] {
    const selected: T[] = [];
    for (let offset = 0; offset < this.entries.length; offset++) {
      const entry = this.entries[(this.oldest + offset) % this.entries.length];
      if (key && this.keyOf(entry) !== key) continue;
      if (!range || (entry.timestamp >= range.start && entry.timestamp <= range.end)) {
        selected.push(entry);
      }
    }
    return selected;
  }

  async clear(): Promise<void> {
    this.entries.length = 0;
    this.oldest = 0;
  }

  /** Saves are immediate and the store owns no external resources. */
  async flush(): Promise<void> {}
  async close(): Promise<void> {}
}
