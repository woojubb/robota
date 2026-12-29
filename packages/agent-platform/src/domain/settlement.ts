import { DomainError } from '../kernel/errors.js';

export interface ISettlementPolicy {
  version: string;
  freeMonthlyKrw: number;
  minimumTopUpKrw: number;
  topUpIncrementKrw: number;
  alertsPercent: readonly number[];
}

interface ITotals {
  grossNanoKrw: string;
  reservedNanoKrw: string;
}

interface IProjectTotals extends ITotals {
  projectId: string;
  /** A narrower gross limit within the account budget, including work covered by free credit. */
  capKrw?: number;
}

export interface ISettlementMonth extends ITotals {
  kind: 'month';
  month: string;
  version: string;
  freeMonthlyKrw: number;
  capKrw: number;
  recurring: boolean;
  projects: IProjectTotals[];
}

export interface ISettlementWallet {
  kind: 'wallet';
  balanceNanoKrw: string;
  heldPaidNanoKrw: string;
  renewal?: { version: string; capKrw: number };
}

export interface IReservation {
  projectId: string;
  id: string;
  identity: string;
  maximumNanoKrw: string;
}

export interface ISettlementOperation extends IReservation {
  kind: 'operation';
  version: string;
  month: string;
  initialNanoKrw: string;
  createdAt: string;
  updatedAt: string;
  status: 'reserved' | 'held' | 'settled' | 'released' | 'reversed';
  actualNanoKrw?: string;
}

export type TSettlementRecord =
  | ISettlementWallet
  | ISettlementMonth
  | ISettlementOperation
  | { kind: 'credit'; amountNanoKrw: string; createdAt: string; refundedAt?: string }
  | { kind: 'receipt' };

export interface ISettlementView extends Omit<ISettlementMonth, 'kind' | 'projects'> {
  projects: (IProjectTotals & { alertsPercent: number[] })[];
  alertsPercent: number[];
  paidNanoKrw: string;
  paidRoundedKrw: number;
  balanceNanoKrw: string;
  heldPaidNanoKrw: string;
}

const SCALE = 1_000_000_000n;

export function krw(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new DomainError('invalid_request', 'Expected nonnegative whole KRW');
  return BigInt(value) * SCALE;
}

export function nanoKrw(value: string): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,24})$/u.test(value))
    throw new DomainError('invalid_request', 'Expected an unsigned decimal amount in nano-KRW');
  return BigInt(value);
}

const round = (value: bigint) => ((value + SCALE / 2n) / SCALE) * SCALE;
const exposure = (totals: ITotals) => BigInt(totals.grossNanoKrw) + BigInt(totals.reservedNanoKrw);
const positive = (value: bigint) => (value > 0n ? value : 0n);

/**
 * A month posts one rounded account total. Until evidence arrives, reserve enough for both the
 * exact maximum and its rounded monthly payment. A later month cannot reuse even a fractional hold.
 */
function amounts(month: ISettlementMonth) {
  const free = krw(month.freeMonthlyKrw);
  const paid = positive(BigInt(month.grossNanoKrw) - free);
  const maximum = positive(exposure(month) - free);
  const posted = round(paid);
  const commitment = maximum > paid && maximum > round(maximum) ? maximum : round(maximum);
  return { paid, maximum, posted, held: commitment - posted };
}

export function projectTotals(month: ISettlementMonth, projectId: string): IProjectTotals {
  let project = month.projects.find((p) => p.projectId === projectId);
  if (!project) {
    project = { projectId, grossNanoKrw: '0', reservedNanoKrw: '0' };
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

/** Called only on detached records inside the transaction. Failure leaves no partial posting. */
export function post(
  month: ISettlementMonth,
  wallet: ISettlementWallet,
  projectId: string,
  reserveDelta: bigint,
  grossDelta: bigint,
): void {
  const previous = amounts(month);
  const project = projectTotals(month, projectId);
  for (const totals of [month, project]) {
    totals.grossNanoKrw = String(BigInt(totals.grossNanoKrw) + grossDelta);
    totals.reservedNanoKrw = String(BigInt(totals.reservedNanoKrw) + reserveDelta);
  }
  const next = amounts(month);
  const available =
    BigInt(wallet.balanceNanoKrw) -
    BigInt(wallet.heldPaidNanoKrw) +
    previous.posted +
    previous.held;
  // Lowering the cap never rescinds a previous authorization or blocks a release.
  if (reserveDelta > 0n) {
    if (project.capKrw !== undefined && exposure(project) > krw(project.capKrw))
      refuse(month.month, 'project_spend_cap');
    if (next.maximum > krw(month.capKrw)) refuse(month.month, 'spend_cap');
    if (next.maximum > available || next.posted + next.held > available)
      refuse(month.month, 'prepaid_balance');
  }
  wallet.balanceNanoKrw = String(BigInt(wallet.balanceNanoKrw) + previous.posted - next.posted);
  wallet.heldPaidNanoKrw = String(BigInt(wallet.heldPaidNanoKrw) + next.held - previous.held);
}

export function settlementView(
  record: ISettlementMonth,
  wallet: ISettlementWallet,
  thresholds: readonly number[],
): ISettlementView {
  const { kind: _kind, projects, ...month } = record;
  const { paid, posted, held } = amounts(record);
  const { balanceNanoKrw, heldPaidNanoKrw } = wallet;
  const funded = BigInt(balanceNanoKrw) - BigInt(heldPaidNanoKrw) + posted + held;
  const cap = krw(month.capKrw);
  const limit = krw(month.freeMonthlyKrw) + (cap < funded ? cap : funded);
  const reached = (totals: ITotals, maximum: bigint) =>
    thresholds.filter((percent) => exposure(totals) * 100n >= maximum * BigInt(percent));
  return {
    ...month,
    paidNanoKrw: String(paid),
    paidRoundedKrw: Number(posted / SCALE),
    balanceNanoKrw,
    heldPaidNanoKrw,
    alertsPercent: reached(month, limit),
    projects: projects.map((project) => ({
      ...project,
      alertsPercent: project.capKrw === undefined ? [] : reached(project, krw(project.capKrw)),
    })),
  };
}
