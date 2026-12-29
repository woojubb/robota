/** Exact usage and reservations in trillionths of a dollar, serialized as unsigned integers. */
export interface ISupplyTotals {
  grossPicoUsd: string;
  reservedPicoUsd: string;
}

export interface IProjectTotals extends ISupplyTotals {
  projectId: string;
  /** A narrower gross limit within the account budget, including work covered by free credit. */
  capUsdCents?: number;
}

export interface ISupplyMonth extends ISupplyTotals {
  month: string;
  version: string;
  freeMonthlyUsdCents: number;
  capUsdCents: number;
  recurring: boolean;
  projects: IProjectTotals[];
}

export interface ISettlementView extends Omit<ISupplyMonth, 'projects'> {
  projects: (IProjectTotals & { alertsPercent: number[] })[];
  alertsPercent: number[];
  paidPicoUsd: string;
  paidRoundedUsdCents: number;
  balancePicoUsd: string;
  heldPaidPicoUsd: string;
}

/** A host can publish a simulation only. No wire field enables collection. */
export interface ISupplyCatalog {
  id: string;
  quoteEffectiveFrom: string;
  liveBilling: false;
  chargeEffectiveFrom: null;
  currency: 'USD';
  tax: string;
  model: string;
  freeMonthlyUsdCents: number;
  monthlyBaseUsdCents: number;
  minimumTopUpUsdCents: number;
  topUpIncrementUsdCents: number;
  defaultPaidSpendCapUsdCents: 0;
  automaticEnrollment: false;
  automaticOverage: false;
  automaticRecharge: false;
  alertsPercent: number[];
  longContext: { aboveInputTokensIncludingCache: number; allTokenRatesMultiplier: number };
  /** USD prices have at most six decimal places. Per-token prices are scaled before use. */
  ratesUsdPerMillionTokens: Record<string, number>;
  ratesUsdPerUnit: Record<string, number>;
}

/** A spending instruction is an integer number of US cents tied to a single price version. */
export interface ISupplyBudget {
  month: string;
  version: string;
  capUsdCents: number;
  recurring?: boolean;
  projectId?: string;
}

export interface ISupplyProject {
  version: string;
  month: string;
  projectId: string;
  grossPicoUsd: string;
  unverified: number;
  lines: { key: string; quantity: number; amountPicoUsd: string }[];
}

export interface ISupplyStatement {
  month: string;
  version: string;
  liveBilling: false;
  amountDueUsdCents: 0;
  quote: {
    grossPicoUsd: string;
    netRoundedUsdCents: number;
    freeMonthlyUsdCents: number;
    unverified: number;
    alertsPercent: number[];
    projects: ISupplyProject[];
  };
  budget: ISettlementView;
}
