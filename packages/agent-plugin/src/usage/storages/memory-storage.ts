import { MemoryMetricStorage } from '../../storage/memory-metric-storage';
import { aggregateUsageStats } from '../aggregate-usage-stats';

import type { IUsageStorage, IUsageStats, IAggregatedUsageStats } from '../types';

/**
 * Memory storage implementation for usage statistics
 */
export class MemoryUsageStorage extends MemoryMetricStorage<IUsageStats> implements IUsageStorage {
  constructor(maxEntries: number = 10000) {
    super(maxEntries, (entry) => entry.conversationId);
  }

  async getStats(
    conversationId?: string,
    timeRange?: { start: Date; end: Date },
  ): Promise<IUsageStats[]> {
    return this.read(conversationId, timeRange);
  }

  async getAggregatedStats(timeRange?: { start: Date; end: Date }): Promise<IAggregatedUsageStats> {
    const stats = await this.getStats(undefined, timeRange);
    return aggregateUsageStats(stats, timeRange);
  }
}
