/**
 * The record contract restates core's usage and cost value, and the framework holds the two to each
 * other at compile time. Each `@ts-expect-error` below is checked by `pnpm typecheck`: a line that
 * compiles makes the directive itself an error, so the guard that stops seeing a member added to
 * one side fails the typecheck.
 */
import { expect, it } from 'vitest';

import { COST_MIRRORS_CORE, USAGE_MIRRORS_CORE } from '../provider-call-record.js';

import type { TSame } from '../provider-call-record.js';
import type { TCostTotal, TProviderCallUsage } from '@robota-sdk/agent-core';
import type { TUsageCallUsage, TUsageCost } from '@robota-sdk/agent-interface/analytics';

type TCompleteUsage = Extract<TUsageCallUsage, { provenance: 'complete' }>;
type TOtherUsage = Exclude<TUsageCallUsage, { provenance: 'complete' }>;
type TCoreCompleteUsage = Extract<TProviderCallUsage, { provenance: 'complete' }>;
type TCoreOtherUsage = Exclude<TProviderCallUsage, { provenance: 'complete' }>;
type TPricedCost = Extract<TUsageCost, { status: 'billed' | 'estimated' }>;
type TUnknownCost = Extract<TUsageCost, { status: 'unknown' }>;

const sameUsage: TSame<TUsageCallUsage, TProviderCallUsage> = true;
const sameCost: TSame<TUsageCost, TCostTotal> = true;

// @ts-expect-error a count added to the record's usage alone breaks the equality
const usageGrewHere: TSame<
  TOtherUsage | (TCompleteUsage & { audioTokens: number }),
  TProviderCallUsage
> = true;

// @ts-expect-error a count added to core's usage alone breaks the equality
const usageGrewInCore: TSame<
  TUsageCallUsage,
  TCoreOtherUsage | (TCoreCompleteUsage & { audioTokens: number })
> = true;

// @ts-expect-error a member added to the record's cost alone breaks the equality
const costGrewHere: TSame<(TPricedCost & { currency: string }) | TUnknownCost, TCostTotal> = true;

void [sameUsage, sameCost, usageGrewHere, usageGrewInCore, costGrewHere];

it('holds the record contract to core by the constants the framework compiles', () => {
  expect([USAGE_MIRRORS_CORE, COST_MIRRORS_CORE]).toEqual([true, true]);
});
