import type { ITokenUsageWithPromptCache } from './token-usage';

/**
 * The usage of one settled provider call, by how far it can be trusted.
 *
 * `complete` carries a consistent count set: the total is the sum of the prompt and completion
 * counts and the cache counts, when present, are parts of the prompt. `partial` carries only the
 * counts that are individually valid. `absent` carries none.
 */
export type TProviderCallUsage =
  | ({ readonly provenance: 'complete' } & Readonly<ITokenUsageWithPromptCache>)
  | ({ readonly provenance: 'partial' } & Readonly<Partial<ITokenUsageWithPromptCache>>)
  | { readonly provenance: 'absent' };

/** Why a call's cost is not a number. */
export type TProviderCostUnknownReason =
  | 'not-reported'
  | 'usage-incomplete'
  | 'no-rate'
  | 'unit-unpriced'
  | 'unverified-endpoint'
  | 'charge-unavailable';

/**
 * The cost of one settled provider call. An amount is an integer count of micro-USD (millionths of
 * a dollar), rounded up once where the cost is stated; a cost that cannot be stated says why.
 */
export type TProviderCallCost =
  | {
      readonly status: 'billed' | 'estimated';
      /** A safe integer >= 0. */
      readonly amountMicroUsd: number;
    }
  | { readonly status: 'unknown'; readonly reason: TProviderCostUnknownReason };

/**
 * A charge on its way. The engine waits no longer than `withinMs` and never past the call's
 * cancellation; a charge that has not arrived by then is `unknown` with reason `charge-unavailable`.
 */
export interface IPendingProviderCallCost {
  readonly pending: PromiseLike<TProviderCallCost>;
  readonly withinMs: number;
}

/**
 * What an adapter states, once, for the request it answered. The counts are raw as the endpoint gave
 * them; whether they are complete is decided by core, never by the adapter that read them.
 */
export interface IProviderCallStatement {
  readonly usage?: Readonly<Partial<ITokenUsageWithPromptCache>> & { readonly incomplete?: true };
  readonly cost: TProviderCallCost | IPendingProviderCallCost;
  /** The identifier the serving endpoint gave this request, when it gave one. */
  readonly requestId?: string;
}

/** The settled call as core holds it once the statement was read. */
export interface IProviderCallSettlement {
  readonly usage: TProviderCallUsage;
  readonly cost: TProviderCallCost;
  readonly requestId?: string;
}
