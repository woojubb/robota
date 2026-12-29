import type { ISettlementView } from '../contracts/supply.js';
import {
  usdCents,
  picoUsd,
  post,
  postSponsored,
  projectTotals,
  settlementView,
  type IReservation,
  type ISettlementMonth,
  type ISettlementOperation,
  type ISettlementPolicy,
  type ISettlementWallet,
  type TSettlementRecord,
} from '../domain/settlement.js';
import { DomainError } from '../kernel/errors.js';
import { sha256Hex } from '../kernel/ids.js';
import type { IRunRecords } from './ports.js';

function conflict(): never {
  throw new DomainError(
    'run_conflict',
    'This settlement identity already has a different decision',
  );
}

function key(value: string): string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value.length > 256)
    throw new DomainError('invalid_request', 'Invalid settlement identity');
  return value;
}

// This reserved namespace keeps only receipt digests when an account and its private history go away.
const RECEIPTS = '!receipts';
const receiptKey = async (id: string) => 'credit/' + (await sha256Hex(key(id)));

const operationKey = (projectId: string, id: string) =>
  JSON.stringify(['operation', key(projectId), key(id)]);

/**
 * One trusted host transaction owns both a work claim and its maximum. Only a verified receipt may
 * create credit. These methods do not initiate payments or accept instructions from a project key.
 */
export class Settlement {
  private readonly current: string;
  private readonly now: string;

  constructor(
    private readonly tx: IRunRecords,
    private readonly policy: ISettlementPolicy,
    nowIso: string,
  ) {
    usdCents(policy.freeMonthlyUsdCents);
    if (
      usdCents(policy.minimumTopUpUsdCents) === 0n ||
      usdCents(policy.topUpIncrementUsdCents) === 0n
    )
      throw new DomainError('invalid_request', 'Expected positive prepaid minimum and increment');
    this.now = new Date(nowIso).toISOString();
    this.current = this.now.slice(0, 7);
  }

  async view(accountId: string, month = this.current): Promise<ISettlementView> {
    await this.active(accountId);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month) || month > this.current)
      throw new DomainError('invalid_request', 'Expected a current or past UTC month');
    const wallet = await this.wallet(accountId);
    return settlementView(
      await this.period(accountId, wallet, month),
      wallet,
      this.policy.alertsPercent,
    );
  }

  async setCap(
    accountId: string,
    capUsdCents: number,
    recurring = false,
    projectId?: string,
  ): Promise<ISettlementView> {
    await this.active(accountId);
    usdCents(capUsdCents);
    if (typeof recurring !== 'boolean' || (recurring && projectId !== undefined))
      throw new DomainError('invalid_request', 'Only an account can authorize a recurring cap');
    const wallet = await this.wallet(accountId);
    const month = await this.period(accountId, wallet);
    if (month.version !== this.policy.version) conflict();
    if (projectId !== undefined) {
      await this.owned(accountId, projectId);
      projectTotals(month, projectId).capUsdCents = capUsdCents;
    } else {
      month.capUsdCents = capUsdCents;
      month.recurring = recurring;
      if (recurring) wallet.renewal = { version: month.version, capUsdCents };
      else delete wallet.renewal;
      await this.put(accountId, 'wallet', wallet);
    }
    await this.put(accountId, month.month, month);
    return settlementView(month, wallet, this.policy.alertsPercent);
  }

  async credit(accountId: string, id: string, amountUsdCents: number): Promise<ISettlementView> {
    await this.active(accountId);
    const amount = usdCents(amountUsdCents);
    const extra = amountUsdCents - this.policy.minimumTopUpUsdCents;
    if (extra < 0 || extra % this.policy.topUpIncrementUsdCents !== 0)
      throw new DomainError('invalid_request', 'Invalid prepaid increment or minimum');
    const at = await receiptKey(id);
    const prior = await this.get(accountId, at, 'credit');
    const wallet = await this.wallet(accountId);
    if (prior) {
      if (prior.refundedAt || prior.amountPicoUsd !== String(amount)) conflict();
    } else {
      if (await this.tx.getSettlement(RECEIPTS, at)) conflict();
      wallet.balancePicoUsd = String(BigInt(wallet.balancePicoUsd) + amount);
      await this.tx.putSettlement(RECEIPTS, at, { kind: 'receipt' });
      await this.put(accountId, at, {
        kind: 'credit',
        amountPicoUsd: String(amount),
        createdAt: this.now,
      });
      await this.put(accountId, 'wallet', wallet);
    }
    return settlementView(await this.period(accountId, wallet), wallet, this.policy.alertsPercent);
  }

  /** Reverse a verified receipt once, only out of funds that are still uncommitted. */
  async refund(accountId: string, id: string): Promise<ISettlementView> {
    const at = await receiptKey(id);
    const prior = await this.get(accountId, at, 'credit');
    if (!prior) throw new DomainError('not_found', 'Prepaid credit not found');
    const wallet = await this.wallet(accountId);
    if (!prior.refundedAt) {
      const remaining = BigInt(wallet.balancePicoUsd) - BigInt(prior.amountPicoUsd);
      if (remaining < BigInt(wallet.heldPaidPicoUsd)) conflict();
      wallet.balancePicoUsd = String(remaining);
      await this.put(accountId, at, { ...prior, refundedAt: this.now });
      await this.put(accountId, 'wallet', wallet);
    }
    return settlementView(await this.period(accountId, wallet), wallet, this.policy.alertsPercent);
  }

  find(
    accountId: string,
    projectId: string,
    id: string,
  ): Promise<ISettlementOperation | undefined> {
    return this.get(accountId, operationKey(projectId, id), 'operation');
  }

  async reserve(accountId: string, input: IReservation): Promise<ISettlementOperation> {
    const { projectId, id, identity, maximumPicoUsd } = input;
    key(identity);
    const amount = picoUsd(maximumPicoUsd);
    const prior = await this.find(accountId, projectId, id);
    if (prior) {
      if (prior.identity !== identity || prior.initialPicoUsd !== maximumPicoUsd) conflict();
      return prior;
    }
    await this.active(accountId);
    await this.owned(accountId, projectId);
    // A previous currency may already have reserved or settled this operation.
    if (await this.tx.getSettlement(accountId, operationKey(projectId, id))) conflict();
    const limit = this.policy.sponsoredMonthlyUsdCents?.(accountId, projectId);
    const op: ISettlementOperation = {
      kind: 'operation',
      ...(limit === undefined ? {} : { sponsored: true }),
      version: this.policy.version,
      month: this.current,
      projectId,
      id,
      identity,
      maximumPicoUsd,
      initialPicoUsd: maximumPicoUsd,
      createdAt: this.now,
      updatedAt: this.now,
      status: 'reserved',
    };
    return this.apply(accountId, op, amount, 0n, limit);
  }

  /** Replace a claim's cumulative ceiling before the next step. A hold needs evidence first. */
  async adjust(
    accountId: string,
    projectId: string,
    id: string,
    maximumPicoUsd: string,
  ): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status !== 'reserved') conflict();
    const delta = picoUsd(maximumPicoUsd) - BigInt(op.maximumPicoUsd);
    if (op.sponsored || maximumPicoUsd !== '0') {
      if (op.month !== this.current || op.version !== this.policy.version) conflict();
      await this.active(accountId);
      await this.owned(accountId, projectId);
    }
    const limit = op.sponsored
      ? this.policy.sponsoredMonthlyUsdCents?.(accountId, projectId)
      : undefined;
    return this.apply(accountId, { ...op, maximumPicoUsd }, delta, 0n, limit);
  }

  async settle(
    accountId: string,
    projectId: string,
    id: string,
    actualPicoUsd: string | null,
  ): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status === 'settled' && op.actualPicoUsd === actualPicoUsd) return op;
    if (op.status !== 'reserved' && op.status !== 'held') conflict();
    if (actualPicoUsd === null) {
      if (op.status === 'held') return op;
      op.status = 'held';
      op.updatedAt = this.now;
      await this.put(accountId, operationKey(projectId, id), op);
      return op;
    }
    const actual = picoUsd(actualPicoUsd);
    const maximum = BigInt(op.maximumPicoUsd);
    if (actual > maximum) conflict();
    return this.apply(accountId, { ...op, status: 'settled', actualPicoUsd }, -maximum, actual);
  }

  async release(accountId: string, projectId: string, id: string): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status === 'released') return op;
    if (op.status !== 'reserved' && op.status !== 'held') conflict();
    return this.apply(accountId, { ...op, status: 'released' }, -BigInt(op.maximumPicoUsd), 0n);
  }

  async reverse(accountId: string, projectId: string, id: string): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status === 'reversed') return op;
    if (op.status !== 'settled' || op.actualPicoUsd === undefined) conflict();
    return this.apply(accountId, { ...op, status: 'reversed' }, 0n, -BigInt(op.actualPicoUsd));
  }

  // Isolate funds and consent by currency, leaving the original rows and global receipt fence intact.
  private put(accountId: string, at: string, value: TSettlementRecord) {
    return this.tx.putSettlement(accountId, 'USD/' + at, value);
  }

  private async get<K extends TSettlementRecord['kind']>(accountId: string, at: string, kind: K) {
    const row = await this.tx.getSettlement(accountId, 'USD/' + at);
    if (row && row.kind !== kind)
      throw new DomainError('internal', 'Inconsistent settlement record');
    return row as Extract<TSettlementRecord, { kind: K }> | undefined;
  }

  private async active(accountId: string) {
    const account = await this.tx.getAccount(accountId);
    if (!account) throw new DomainError('not_found', 'Account not found');
    if (account.status !== 'active') throw new DomainError('forbidden', 'Inactive account');
  }

  private async owned(accountId: string, projectId: string) {
    const project = await this.tx.getProject(projectId);
    if (project?.ownerId !== accountId) throw new DomainError('not_found', 'Project not found');
    if (project.status !== 'active')
      throw new DomainError('project_suspended', 'This project is suspended');
  }

  private async wallet(accountId: string): Promise<ISettlementWallet> {
    return (
      (await this.get(accountId, 'wallet', 'wallet')) ?? {
        kind: 'wallet',
        balancePicoUsd: '0',
        heldPaidPicoUsd: '0',
      }
    );
  }

  private async period(
    accountId: string,
    wallet: ISettlementWallet,
    month = this.current,
  ): Promise<ISettlementMonth> {
    const existing = await this.get(accountId, month, 'month');
    if (existing) return existing;
    const { version, freeMonthlyUsdCents } = this.policy;
    const renewal =
      month === this.current && wallet.renewal?.version === version ? wallet.renewal : undefined;
    return {
      kind: 'month',
      month,
      version,
      freeMonthlyUsdCents,
      capUsdCents: renewal?.capUsdCents ?? 0,
      recurring: !!renewal,
      projects: [],
      grossPicoUsd: '0',
      reservedPicoUsd: '0',
    };
  }

  private async operation(accountId: string, projectId: string, id: string) {
    const op = await this.find(accountId, projectId, id);
    if (!op) throw new DomainError('not_found', 'Settlement operation not found');
    return op;
  }

  private async apply(
    accountId: string,
    op: ISettlementOperation,
    reserveDelta: bigint,
    grossDelta: bigint,
    sponsorLimitUsdCents?: number,
  ) {
    if (op.sponsored) {
      const at = JSON.stringify(['sponsorship', op.projectId, op.month]);
      const totals = (await this.get(accountId, at, 'sponsorship')) ?? {
        kind: 'sponsorship',
        version: op.version,
        grossPicoUsd: '0',
        reservedPicoUsd: '0',
      };
      if (totals.version !== op.version) conflict();
      postSponsored(totals, op, reserveDelta, grossDelta, sponsorLimitUsdCents);
      await this.put(accountId, at, totals);
    } else {
      const wallet = await this.wallet(accountId);
      const month = await this.period(accountId, wallet, op.month);
      if (month.version !== op.version) conflict();
      const authorizing = op.status === 'reserved' && op.maximumPicoUsd !== '0';
      post(month, wallet, op.projectId, reserveDelta, grossDelta, authorizing);
      await this.put(accountId, op.month, month);
      await this.put(accountId, 'wallet', wallet);
    }
    op.updatedAt = this.now;
    await this.put(accountId, operationKey(op.projectId, op.id), op);
    return op;
  }
}
