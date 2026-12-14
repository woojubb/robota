import type { InteractiveSession } from '../interactive-session.js';
import type {
  IUsageObservation,
  IUsageSource,
  TUsageCost,
} from '@robota-sdk/agent-interface/analytics';

/** One recorded unit of usage: a turn, a side call or a child run. */
export interface IRecordedUsage {
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly cost: TUsageCost;
  readonly source?: IUsageSource;
}

/** What the session recorded, one entry per usage observation that carries usage, in order. */
export function sessionUsageRecords(session: InteractiveSession): IRecordedUsage[] {
  return session
    .getFullHistory()
    .filter((entry) => entry.type === 'usage-observation')
    .flatMap((entry) => {
      const { usage, source } = entry.data as unknown as IUsageObservation;
      return usage === undefined
        ? []
        : [
            {
              promptTokens: usage.promptTokens ?? 0,
              completionTokens: usage.completionTokens ?? 0,
              cost: usage.cost,
              ...(source !== undefined && source.scope !== 'main' ? { source } : {}),
            },
          ];
    });
}
