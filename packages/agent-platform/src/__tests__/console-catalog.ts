import type { ISupplyCatalog } from '../contracts/supply.js';

export const catalog: ISupplyCatalog = {
  id: 'test-usd',
  quoteEffectiveFrom: '2026-12-29',
  liveBilling: false,
  chargeEffectiveFrom: null,
  currency: 'USD',
  tax: 'excluded',
  model: 'sample',
  freeMonthlyUsdCents: 67,
  monthlyBaseUsdCents: 0,
  minimumTopUpUsdCents: 667,
  topUpIncrementUsdCents: 67,
  defaultPaidSpendCapUsdCents: 0,
  automaticEnrollment: false,
  automaticOverage: false,
  automaticRecharge: false,
  alertsPercent: [70, 90, 100],
  longContext: { aboveInputTokensIncludingCache: 100000, allTokenRatesMultiplier: 5 },
  ratesUsdPerMillionTokens: { cacheWrite5m: 0.208333 },
  ratesUsdPerUnit: { paidSearch: 0.010667, modelCall: 0.000333 },
};
