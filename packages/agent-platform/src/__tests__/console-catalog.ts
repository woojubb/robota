import type { ISupplyCatalog } from '../contracts/supply.js';

export const catalog: ISupplyCatalog = {
  id: 'test-rates',
  quoteEffectiveFrom: '2026-12-29',
  liveBilling: false,
  chargeEffectiveFrom: null,
  currency: 'KRW',
  tax: 'excluded',
  model: 'sample',
  freeMonthlyKrw: 1000,
  monthlyBaseKrw: 0,
  minimumTopUpKrw: 10000,
  topUpIncrementKrw: 1000,
  defaultPaidSpendCapKrw: 0,
  automaticEnrollment: false,
  automaticOverage: false,
  automaticRecharge: false,
  alertsPercent: [70, 90, 100],
  longContext: { aboveInputTokensIncludingCache: 100000, allTokenRatesMultiplier: 5 },
  ratesKrwPerMillionTokens: { cacheWrite5m: 312.5 },
  ratesKrwPerUnit: { paidSearch: 16, modelCall: 0.5 },
};
