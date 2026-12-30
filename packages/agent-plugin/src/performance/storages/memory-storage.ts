import { MemoryMetricStorage } from '../../storage/memory-metric-storage';
import type {
  IPerformanceStorage,
  IPerformanceMetrics,
  IAggregatedPerformanceStats,
} from '../types';

export class MemoryPerformanceStorage
  extends MemoryMetricStorage<IPerformanceMetrics>
  implements IPerformanceStorage
{
  constructor(maxEntries: number = 5000) {
    super(maxEntries, (entry) => entry.operation);
  }

  async getMetrics(
    operation?: string,
    timeRange?: { start: Date; end: Date },
  ): Promise<IPerformanceMetrics[]> {
    return this.read(operation, timeRange);
  }

  async getAggregatedStats(timeRange?: {
    start: Date;
    end: Date;
  }): Promise<IAggregatedPerformanceStats> {
    const metrics = await this.getMetrics(undefined, timeRange);

    if (metrics.length === 0) {
      return {
        totalOperations: 0,
        averageDuration: 0,
        minDuration: 0,
        maxDuration: 0,
        successRate: 0,
        errorRate: 0,
        operationStats: {},
        timeRangeStats: {
          startTime: timeRange?.start || new Date(),
          endTime: timeRange?.end || new Date(),
          period: 'empty',
        },
      };
    }

    const durations = metrics.map((m) => m.duration);
    const successCount = metrics.filter((m) => m.success).length;
    const errorCount = metrics.reduce((sum, m) => sum + m.errorCount, 0);

    return {
      totalOperations: metrics.length,
      averageDuration: durations.reduce((sum, d) => sum + d, 0) / durations.length,
      minDuration: Math.min(...durations),
      maxDuration: Math.max(...durations),
      successRate: successCount / metrics.length,
      errorRate: errorCount / metrics.length,
      operationStats: {},
      timeRangeStats: {
        startTime: timeRange?.start || metrics[0]?.timestamp || new Date(),
        endTime: timeRange?.end || metrics[metrics.length - 1]?.timestamp || new Date(),
        period: 'memory',
      },
    };
  }
}
