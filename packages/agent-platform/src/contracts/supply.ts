import type { ISettlementView } from '../domain/settlement.js';

export type { ISettlementView };

/** A host can publish a simulation only. No wire field enables collection. */
export interface ISupplyCatalog {
  id: string;
  quoteEffectiveFrom: string;
  liveBilling: false;
  chargeEffectiveFrom: null;
  currency: 'KRW';
  tax: string;
  model: string;
  freeMonthlyKrw: number;
  monthlyBaseKrw: number;
  minimumTopUpKrw: number;
  topUpIncrementKrw: number;
  defaultPaidSpendCapKrw: 0;
  automaticEnrollment: false;
  automaticOverage: false;
  automaticRecharge: false;
  alertsPercent: number[];
  longContext: { aboveInputTokensIncludingCache: number; allTokenRatesMultiplier: number };
  ratesKrwPerMillionTokens: Record<string,number>;
  ratesKrwPerUnit: Record<string,number>;
}

export interface ISupplyBudget {
  month: string;
  version: string;
  capKrw: number;
  recurring?: boolean;
  projectId?: string;
}

export interface ISupplyProject {
  projectId: string;
  grossNanoKrw: string;
  unverified: number;
  lines: { key: string; quantity: number; amountNanoKrw: string }[];
}

export interface ISupplyStatement {
  month: string;
  version: string;
  liveBilling: false;
  amountDueKrw: 0;
  quote: {
    grossNanoKrw: string;
    netRoundedKrw: number;
    freeMonthlyKrw: number;
    unverified: number;
    alertsPercent: number[];
    projects: ISupplyProject[];
  };
  budget: ISettlementView;
}
