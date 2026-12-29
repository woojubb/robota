import type { ISettlementView } from '../contracts/supply.js';
import {
  krw,
  nanoKrw,
  post,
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
    capKrw: number,
    recurring = false,
    projectId?: string,
  ): Promise<ISettlementView> {
    await this.active(accountId);
    krw(capKrw);
    if (typeof recurring !== 'boolean' || (recurring && projectId !== undefined))
      throw new DomainError('invalid_request', 'Only an account can authorize a recurring cap');
    const wallet = await this.wallet(accountId);
    const month = await this.period(accountId, wallet);
    if (month.version !== this.policy.version) conflict();
    if (projectId !== undefined) {
      await this.owned(accountId, projectId);
      projectTotals(month, projectId).capKrw = capKrw;
    } else {
      month.capKrw = capKrw;
      month.recurring = recurring;
      if (recurring) wallet.renewal = { version: month.version, capKrw };
      else delete wallet.renewal;
      await this.tx.putSettlement(accountId, 'wallet', wallet);
    }
    await this.tx.putSettlement(accountId, month.month, month);
    return settlementView(month, wallet, this.policy.alertsPercent);
  }

  async credit(accountId: string, id: string, amountKrw: number): Promise<ISettlementView> {
    await this.active(accountId);
    const amount = krw(amountKrw);
    if (amountKrw < this.policy.minimumTopUpKrw || amountKrw % this.policy.topUpIncrementKrw !== 0)
      throw new DomainError('invalid_request', 'Invalid prepaid increment or minimum');
    const at = await receiptKey(id);
    const prior = await this.get(accountId, at, 'credit');
    const wallet = await this.wallet(accountId);
    if (prior) {
      if (prior.refundedAt || prior.amountNanoKrw !== String(amount)) conflict();
    } else {
      if (await this.get(RECEIPTS, at, 'receipt')) conflict();
      wallet.balanceNanoKrw = String(BigInt(wallet.balanceNanoKrw) + amount);
      await this.tx.putSettlement(RECEIPTS, at, { kind: 'receipt' });
      await this.tx.putSettlement(accountId, at, {
        kind: 'credit',
        amountNanoKrw: String(amount),
        createdAt: this.now,
      });
      await this.tx.putSettlement(accountId, 'wallet', wallet);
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
      const remaining = BigInt(wallet.balanceNanoKrw) - BigInt(prior.amountNanoKrw);
      if (remaining < BigInt(wallet.heldPaidNanoKrw)) conflict();
      wallet.balanceNanoKrw = String(remaining);
      await this.tx.putSettlement(accountId, at, { ...prior, refundedAt: this.now });
      await this.tx.putSettlement(accountId, 'wallet', wallet);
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
    const { projectId, id, identity, maximumNanoKrw } = input;
    key(identity);
    const amount = nanoKrw(maximumNanoKrw);
    const prior = await this.find(accountId, projectId, id);
    if (prior) {
      if (prior.identity !== identity || prior.initialNanoKrw !== maximumNanoKrw) conflict();
      return prior;
    }
    await this.active(accountId);
    await this.owned(accountId, projectId);
    const op: ISettlementOperation = {
      kind: 'operation',
      version: this.policy.version,
      month: this.current,
      projectId,
      id,
      identity,
      maximumNanoKrw,
      initialNanoKrw: maximumNanoKrw,
      createdAt: this.now,
      updatedAt: this.now,
      status: 'reserved',
    };
    return this.apply(accountId, op, amount, 0n);
  }

  /** Replace a claim's cumulative ceiling before the next step. A hold needs evidence first. */
  async adjust(
    accountId: string,
    projectId: string,
    id: string,
    maximumNanoKrw: string,
  ): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status !== 'reserved') conflict();
    const delta = nanoKrw(maximumNanoKrw) - BigInt(op.maximumNanoKrw);
    if (maximumNanoKrw !== '0') {
      if (op.month !== this.current || op.version !== this.policy.version) conflict();
      await this.active(accountId);
      await this.owned(accountId, projectId);
    }
    return this.apply(accountId, { ...op, maximumNanoKrw }, delta, 0n);
  }

  async settle(
    accountId: string,
    projectId: string,
    id: string,
    actualNanoKrw: string | null,
  ): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status === 'settled' && op.actualNanoKrw === actualNanoKrw) return op;
    if (op.status !== 'reserved' && op.status !== 'held') conflict();
    if (actualNanoKrw === null) {
      if (op.status === 'held') return op;
      op.status = 'held';
      op.updatedAt = this.now;
      await this.tx.putSettlement(accountId, operationKey(projectId, id), op);
      return op;
    }
    const actual = nanoKrw(actualNanoKrw);
    const maximum = BigInt(op.maximumNanoKrw);
    if (actual > maximum) conflict();
    return this.apply(accountId, { ...op, status: 'settled', actualNanoKrw }, -maximum, actual);
  }

  async release(accountId: string, projectId: string, id: string): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status === 'released') return op;
    if (op.status !== 'reserved' && op.status !== 'held') conflict();
    return this.apply(accountId, { ...op, status: 'released' }, -BigInt(op.maximumNanoKrw), 0n);
  }

  async reverse(accountId: string, projectId: string, id: string): Promise<ISettlementOperation> {
    const op = await this.operation(accountId, projectId, id);
    if (op.status === 'reversed') return op;
    if (op.status !== 'settled' || op.actualNanoKrw === undefined) conflict();
    return this.apply(accountId, { ...op, status: 'reversed' }, 0n, -BigInt(op.actualNanoKrw));
  }

  private async get<K extends TSettlementRecord['kind']>(accountId: string, at: string, kind: K) {
    const row = await this.tx.getSettlement(accountId, at);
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
        balanceNanoKrw: '0',
        heldPaidNanoKrw: '0',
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
    const { version, freeMonthlyKrw } = this.policy;
    const renewal =
      month === this.current && wallet.renewal?.version === version ? wallet.renewal : undefined;
    return {
      kind: 'month',
      month,
      version,
      freeMonthlyKrw,
      capKrw: renewal?.capKrw ?? 0,
      recurring: !!renewal,
      projects: [],
      grossNanoKrw: '0',
      reservedNanoKrw: '0',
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
  ) {
    const wallet = await this.wallet(accountId);
    const month = await this.period(accountId, wallet, op.month);
    if (month.version !== op.version) conflict();
    op.updatedAt = this.now;
    const authorizing = op.status === 'reserved' && op.maximumNanoKrw !== '0';
    post(month, wallet, op.projectId, reserveDelta, grossDelta, authorizing);
    await this.tx.putSettlement(accountId, op.month, month);
    await this.tx.putSettlement(accountId, 'wallet', wallet);
    await this.tx.putSettlement(accountId, operationKey(op.projectId, op.id), op);
    return op;
  }
}
