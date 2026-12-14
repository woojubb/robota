import type { TProviderCallCost, TProviderCallUsage } from './provider-settlement';

/** Which request of a run a call answered, or why a call outside the run's rounds was made. */
export type TProviderCallSource =
  | { readonly kind: 'round' | 'summary'; readonly round: number }
  | { readonly kind: 'side'; readonly purpose: string };

/** Who a call belongs to. The call ID is unique to the call; core mints it before the call runs. */
interface IProviderCallIdentity {
  readonly callId: string;
  readonly executionId?: string;
  readonly conversationId?: string;
}

/** A call the host measured: it has an interval and an outcome. */
interface ITimedProviderCall extends IProviderCallIdentity {
  readonly kind: 'call';
  readonly source: TProviderCallSource;
  readonly startedAt: string;
  /** Inference end; a charge that followed does not move it. */
  readonly endedAt: string;
  readonly outcome: 'success' | 'failure' | 'interrupted';
}

/**
 * One provider call once its cost is final: content-free, one per attempted call. Observations of a
 * run can arrive out of round order, so a consumer keys them by call ID.
 */
export type TProviderCallObservation =
  | (ITimedProviderCall & { readonly disposition: 'cache-hit' | 'preflight-refused' })
  | (ITimedProviderCall & {
      readonly disposition: 'invoked';
      readonly providerId: string;
      readonly modelId?: string;
      readonly requestId?: string;
      readonly usage: TProviderCallUsage;
      readonly cost: TProviderCallCost;
    })
  | (IProviderCallIdentity & {
      /** One native request a managed provider reported; the host measured no interval for it. */
      readonly kind: 'managed-request';
      readonly frameId: string;
      readonly providerId: string;
      readonly modelId: string;
      readonly usage: TProviderCallUsage;
      readonly cost: TProviderCallCost;
    });
