import type { ITokenUsageWithPromptCache } from './provider';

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
  'not-reported' | 'usage-incomplete' | 'no-rate' | 'unverified-endpoint' | 'charge-unavailable';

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
