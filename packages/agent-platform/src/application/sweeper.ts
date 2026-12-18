import { addMs, systemClock, type TClock } from '../kernel/clock.js';
import {
  reportDispatchFailure,
  type IRunDispatcher,
  type TDefer,
  type TReportError,
} from './ports.js';
import type { IAccounts, IRunRecovery, IWebhooks } from './services.js';

/** How long an address may stay unconfirmed before its account is dropped. */
const UNCONFIRMED_DAYS = 7;

export interface ISweeper {
  /** Dispatch lost runs again, settle abandoned ones and deliver webhooks that are due. */
  sweep(): Promise<{
    redispatched: number;
    interrupted: number;
    expired: number;
    abandoned: number;
    delivered: number;
    /** Unconfirmed accounts removed. */
    dropped: number;
    /** Finished runs removed by the retention. */
    droppedRuns: number;
  }>;
  /** Sweep unless one ran within the minimum interval; for traffic-driven deployments without a timer. */
  sweepIfDue(): void;
}

export function createSweeper(deps: {
  recovery: IRunRecovery;
  dispatcher: IRunDispatcher;
  /** Webhooks to deliver to on each sweep, which retries the ones that failed. */
  webhooks?: Pick<IWebhooks, 'deliverDue'>;
  /** Accounts whose address nobody confirmed are dropped on each sweep. */
  accounts?: Pick<IAccounts, 'dropUnconfirmed'>;
  clock?: TClock;
  minIntervalMs?: number;
  batch?: number;
  defer?: TDefer;
  report?: TReportError;
}): ISweeper {
  const clock = deps.clock ?? systemClock;
  const minIntervalMs = deps.minIntervalMs ?? 30_000;
  let last = Number.NEGATIVE_INFINITY;
  const sweep = async () => {
    const {
      redispatch,
      interrupted,
      expired,
      abandoned,
      dropped: droppedRuns,
    } = await deps.recovery.recover(deps.batch ?? 50);
    await Promise.all(
      redispatch.map((ref) =>
        deps.dispatcher
          .dispatch(ref)
          .catch((error: unknown) => reportDispatchFailure(deps.report, error)),
      ),
    );
    const delivered = deps.webhooks
      ? await deps.webhooks.deliverDue().catch((error: unknown) => {
          deps.report?.(error, 'webhook');
          return 0;
        })
      : 0;
    const dropped = deps.accounts
      ? await deps.accounts
          .dropUnconfirmed(addMs(clock().toISOString(), -UNCONFIRMED_DAYS * 86_400_000))
          .catch((error: unknown) => {
            deps.report?.(error, 'accounts');
            return 0;
          })
      : 0;
    return {
      redispatched: redispatch.length,
      interrupted,
      expired,
      abandoned,
      delivered,
      dropped,
      droppedRuns,
    };
  };
  return {
    sweep,
    sweepIfDue() {
      const now = clock().getTime();
      if (now - last < minIntervalMs) return;
      last = now;
      const work = sweep().catch((error: unknown) => deps.report?.(error, 'recovery'));
      deps.defer?.(work);
    },
  };
}
