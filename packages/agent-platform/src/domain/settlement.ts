import type {
  ISupplyMonth,
  ISupplyTotals,
  IProjectTotals,
  ISettlementView,
} from '../contracts/supply.js';
import { DomainError } from '../kernel/errors.js';

export interface ISponsorship {
  /** Trusted monthly gross limit for this owner and project. Omit to use the account budget. */
  sponsoredMonthlyUsdCents?: (ownerId: string, projectId: string) => number | undefined;
}

export interface ISettlementPolicy extends ISponsorship {
  version: string;
  freeMonthlyUsdCents: number;
  minimumTopUpUsdCents: number;
  topUpIncrementUsdCents: number;
  alertsPercent: readonly number[];
}

export interface ISettlementMonth extends ISupplyMonth {
  kind: 'month';
}

export interface ISettlementWallet {
  kind: 'wallet';
  balancePicoUsd: string;
  heldPaidPicoUsd: string;
  renewal?: { version: string; capUsdCents: number };
}

export interface IReservation {
  projectId: string;
  id: string;
  identity: string;
  maximumPicoUsd: string;
}

export interface ISettlementOperation extends IReservation {
  kind: 'operation';
  /** The funding source is fixed at admission, even if the host revokes the grant later. */
  sponsored?: true;
  version: string;
  month: string;
  initialPicoUsd: string;
  createdAt: string;
  updatedAt: string;
  status: 'reserved' | 'held' | 'settled' | 'released' | 'reversed';
  actualPicoUsd?: string;
}

export type TSettlementRecord =
  | ISettlementWallet
  | ISettlementMonth
  | ISettlementOperation
  | (ISupplyTotals & { kind: 'sponsorship'; version: string })
  | { kind: 'credit'; amountPicoUsd: string; createdAt: string; refundedAt?: string }
  | { kind: 'receipt' };

const PICO_PER_CENT = 10_000_000_000n;

export function usdCents(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new DomainError('invalid_request', 'Expected nonnegative whole USD cents');
  return BigInt(value) * PICO_PER_CENT;
}

export function picoUsd(value: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,25})$/u.test(value))
    throw new DomainError(
      'invalid_request',
      'Expected an unsigned integer string in trillionths of a dollar',
    );
  return BigInt(value);
}

/** Round the nonnegative monthly net to whole cents, half up. */
export const roundUsdCents = (pico: bigint): bigint => (pico + PICO_PER_CENT / 2n) / PICO_PER_CENT;
const exposure = (totals: ISupplyTotals) =>
  BigInt(totals.grossPicoUsd) + BigInt(totals.reservedPicoUsd);
const positive = (value: bigint) => (value > 0n ? value : 0n);

/**
 * A month posts one rounded account total. Until evidence arrives, reserve enough for both the
 * exact maximum and its rounded monthly payment. A later month cannot reuse even a fractional hold.
 */
function amounts(month: ISettlementMonth) {
  const free = usdCents(month.freeMonthlyUsdCents);
  const paid = positive(BigInt(month.grossPicoUsd) - free);
  const maximum = positive(exposure(month) - free);
  const posted = roundUsdCents(paid) * PICO_PER_CENT;
  const roundedMaximum = roundUsdCents(maximum) * PICO_PER_CENT;
  const commitment = maximum > paid && maximum > roundedMaximum ? maximum : roundedMaximum;
  return { paid, maximum, posted, held: commitment - posted };
}

export function projectTotals(month: ISettlementMonth, projectId: string): IProjectTotals {
  let project = month.projects.find((p) => p.projectId === projectId);
  if (!project) {
    project = { projectId, grossPicoUsd: '0', reservedPicoUsd: '0' };
    month.projects.push(project);
  }
  return project;
}

function refuse(month: string, reason: string): never {
  const reset = new Date(month + '-01T00:00:00.000Z');
  reset.setUTCMonth(reset.getUTCMonth() + 1);
  throw new DomainError('quota_exceeded', 'The requested maximum exceeds the spending limit', {
    reason,
    resetsAt: reset.toISOString(),
  });
}

function updateTotals(totals: ISupplyTotals, reserveDelta: bigint, grossDelta: bigint) {
  totals.grossPicoUsd = String(BigInt(totals.grossPicoUsd) + grossDelta);
  totals.reservedPicoUsd = String(BigInt(totals.reservedPicoUsd) + reserveDelta);
}

/** Sponsor exposure includes every pending hold. Completing old work requires no new authority. */
export function postSponsored(
  totals: ISupplyTotals,
  op: ISettlementOperation,
  reserveDelta: bigint,
  grossDelta: bigint,
  limitUsdCents?: number,
): void {
  updateTotals(totals, reserveDelta, grossDelta);
  if (op.status !== 'reserved') return;
  if (limitUsdCents === undefined)
    throw new DomainError('quota_exceeded', 'Project sponsorship unavailable', {
      reason: 'reservation-unavailable',
    });
  if (exposure(totals) > usdCents(limitUsdCents)) refuse(op.month, 'sponsored_spend_cap');
}

/** Called only on detached records inside the transaction. Failure leaves no partial posting. */
export function post(
  month: ISettlementMonth,
  wallet: ISettlementWallet,
  projectId: string,
  reserveDelta: bigint,
  grossDelta: bigint,
  authorizing: boolean,
): void {
  const previous = amounts(month);
  const project = projectTotals(month, projectId);
  updateTotals(month, reserveDelta, grossDelta);
  updateTotals(project, reserveDelta, grossDelta);
  const next = amounts(month);
  const available =
    BigInt(wallet.balancePicoUsd) -
    BigInt(wallet.heldPaidPicoUsd) +
    previous.posted +
    previous.held;
  // A smaller next step still needs current consent. Completing old work and releasing remain valid.
  if (authorizing) {
    if (project.capUsdCents !== undefined && exposure(project) > usdCents(project.capUsdCents))
      refuse(month.month, 'project_spend_cap');
    if (next.maximum > usdCents(month.capUsdCents)) refuse(month.month, 'spend_cap');
    if (next.maximum > available || next.posted + next.held > available)
      refuse(month.month, 'prepaid_balance');
  }
  wallet.balancePicoUsd = String(BigInt(wallet.balancePicoUsd) + previous.posted - next.posted);
  wallet.heldPaidPicoUsd = String(BigInt(wallet.heldPaidPicoUsd) + next.held - previous.held);
}

export function settlementView(
  record: ISettlementMonth,
  wallet: ISettlementWallet,
  thresholds: readonly number[],
): ISettlementView {
  const { kind: _kind, projects, ...month } = record;
  const { paid, posted, held } = amounts(record);
  const { balancePicoUsd, heldPaidPicoUsd } = wallet;
  const funded = BigInt(balancePicoUsd) - BigInt(heldPaidPicoUsd) + posted + held;
  const cap = usdCents(month.capUsdCents);
  const limit = usdCents(month.freeMonthlyUsdCents) + (cap < funded ? cap : funded);
  const reached = (totals: ISupplyTotals, maximum: bigint) =>
    thresholds.filter((percent) => exposure(totals) * 100n >= maximum * BigInt(percent));
  return {
    ...month,
    paidPicoUsd: String(paid),
    paidRoundedUsdCents: Number(posted / PICO_PER_CENT),
    balancePicoUsd,
    heldPaidPicoUsd,
    alertsPercent: reached(month, limit),
    projects: projects.map((project) => ({
      ...project,
      alertsPercent:
        project.capUsdCents === undefined ? [] : reached(project, usdCents(project.capUsdCents)),
    })),
  };
}
