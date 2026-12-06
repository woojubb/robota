import type { IAccountView, TAccountRole } from '../contracts/index.js';
import type { IAccount } from '../domain/records.js';
import { systemClock, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { newAccountId } from '../kernel/ids.js';
import { hashPassword, verifyPassword } from '../kernel/password.js';
import type { IAccountRecords, IAccountsOptions, ITransactional } from './ports.js';
import type { IAccounts, IAccountState } from './services.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PASSWORD = 256;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const state = ({ password: _password, ...account }: IAccount): IAccountState => account;
const view = ({ sessionVersion: _version, ...account }: IAccountState): IAccountView => account;

/**
 * The one place that decides who may sign up and sign in. Hashing runs outside the storage transaction,
 * so a slow derivation never holds the store.
 */
export class Accounts implements IAccounts {
  private readonly open: boolean;
  private readonly minPasswordLength: number;

  constructor(
    private readonly storage: ITransactional<IAccountRecords>,
    private readonly clock: TClock = systemClock,
    options: IAccountsOptions = {},
  ) {
    this.open = options.signUp ?? true;
    this.minPasswordLength = options.minPasswordLength ?? 8;
  }

  signUp(email: string, password: string): Promise<IAccountState> {
    if (!this.open) return Promise.reject(new DomainError('forbidden', 'Sign-up is closed'));
    return this.create(email, password);
  }

  async create(email: string, password: string): Promise<IAccountState> {
    const normalized = normalizeEmail(email);
    if (normalized.length > 254 || !EMAIL.test(normalized)) {
      throw new DomainError('invalid_request', 'Enter a valid email address');
    }
    this.checkPassword(password);
    const account: IAccount = {
      id: newAccountId(),
      email: normalized,
      role: 'member',
      status: 'active',
      createdAt: this.clock().toISOString(),
      password: await hashPassword(password),
      sessionVersion: 1,
    };
    await this.storage.transaction(async (tx) => {
      if (await tx.findAccountByEmail(normalized)) {
        throw new DomainError('invalid_request', 'An account with this email already exists');
      }
      await tx.putAccount(account);
    });
    return state(account);
  }

  signUpOpen(): Promise<boolean> {
    return Promise.resolve(this.open);
  }

  async verify(email: string, password: string): Promise<IAccountState | undefined> {
    const account = await this.storage.transaction((tx) =>
      tx.findAccountByEmail(normalizeEmail(email)),
    );
    const matches = await verifyPassword(password.slice(0, MAX_PASSWORD), account?.password);
    return matches && account?.status === 'active' ? state(account) : undefined;
  }

  async get(id: string): Promise<IAccountState | undefined> {
    const account = await this.storage.transaction((tx) => tx.getAccount(id));
    return account ? state(account) : undefined;
  }

  async list(): Promise<IAccountView[]> {
    const accounts = await this.storage.transaction((tx) => tx.listAccounts());
    return accounts.map((account) => view(state(account)));
  }

  setRole(id: string, role: TAccountRole): Promise<IAccountView> {
    return this.storage.transaction(async (tx) => {
      const account = await tx.getAccount(id);
      if (!account) throw new DomainError('not_found', 'Account not found');
      const next = { ...account, role };
      await tx.putAccount(next);
      return view(state(next));
    });
  }

  async changePassword(id: string, current: string, next: string): Promise<IAccountState> {
    this.checkPassword(next);
    const account = await this.storage.transaction((tx) => tx.getAccount(id));
    if (!account || !(await verifyPassword(current.slice(0, MAX_PASSWORD), account.password))) {
      throw new DomainError('forbidden', 'The current password is not correct');
    }
    const password = await hashPassword(next);
    return this.storage.transaction(async (tx) => {
      const latest = await tx.getAccount(id);
      if (!latest) throw new DomainError('not_found', 'Account not found');
      const changed = { ...latest, password, sessionVersion: latest.sessionVersion + 1 };
      await tx.putAccount(changed);
      return state(changed);
    });
  }

  private checkPassword(password: string): void {
    if (password.length < this.minPasswordLength || password.length > MAX_PASSWORD) {
      throw new DomainError(
        'invalid_request',
        `A password needs ${this.minPasswordLength} to ${MAX_PASSWORD} characters`,
      );
    }
  }
}
