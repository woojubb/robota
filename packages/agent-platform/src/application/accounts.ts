import type { IAccountView, TAccountRole } from '../contracts/index.js';
import { mailboxOf } from '../domain/address.js';
import type { IAccount } from '../domain/records.js';
import { systemClock, utcDay, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { newAccountId, sha256Hex } from '../kernel/ids.js';
import { hashPassword, verifyPassword } from '../kernel/password.js';
import type {
  IAccountRecords,
  IAccountsOptions,
  IDirectoryRecords,
  ITransactional,
} from './ports.js';
import type { RunService } from './run-service.js';
import type { IAccounts, IAccountState, IDirectory } from './services.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PASSWORD = 256;
/** At least this long between two mails to one address, and at most this many in a UTC day. */
const MAIL_INTERVAL_MS = 60_000;
const MAIL_PER_DAY = 5;
/** The most unconfirmed accounts one sweep removes, so it never holds the store long. */
const DROP_BATCH = 200;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

/** Whether an address is well formed, as sign-up and recovery judge it. */
export const isWellFormedEmail = (email: string): boolean => {
  const normalized = normalizeEmail(email);
  return normalized.length <= 254 && EMAIL.test(normalized);
};

/** What a ban keeps of an address: of its mailbox, so another tag on the address is not a way round. */
const addressDigest = (email: string): Promise<string> => sha256Hex(mailboxOf(email));

// Explicit fields keep private additions to stored or authenticated accounts out of every response.
export const accountView = (account: IAccountView): IAccountView => ({
  id: account.id,
  email: account.email,
  role: account.role,
  status: account.status,
  createdAt: account.createdAt,
});

const state = (account: IAccount): IAccountState => ({
  ...accountView(account),
  sessionVersion: account.sessionVersion,
});

/** Suspend admission before cancelling existing work so a project cannot start another run. */
export async function setAccountDisabled(
  account: string,
  disabled: boolean,
  services: {
    accounts: Pick<IAccounts, 'setDisabled'>;
    directory: Pick<IDirectory, 'listProjects'>;
    runs: Pick<RunService, 'cancelWorking'>;
  },
): Promise<IAccountView | undefined> {
  const found = await services.accounts.setDisabled(account, disabled);
  if (disabled && found) {
    const projects = await services.directory.listProjects(found.id);
    for (const project of projects) await services.runs.cancelWorking(project.id);
  }
  return found;
}

/**
 * The one place that decides who may sign up and sign in. Hashing runs outside the storage transaction,
 * so a slow derivation never holds the store.
 */
export class Accounts implements IAccounts {
  private readonly open: boolean;
  private readonly minPasswordLength: number;
  private readonly onProjectRemoved: ((projectId: string) => void) | undefined;

  constructor(
    private readonly storage: ITransactional<
      IAccountRecords &
        Pick<
          IDirectoryRecords,
          'listProjectsByOwner' | 'deleteProject' | 'hasBlockingRun' | 'putProject'
        >
    >,
    private readonly clock: TClock = systemClock,
    options: IAccountsOptions = {},
  ) {
    this.open = options.signUp ?? true;
    this.minPasswordLength = options.minPasswordLength ?? 8;
    this.onProjectRemoved = options.onProjectRemoved;
  }

  signUp(email: string, password: string): Promise<IAccountState> {
    if (!this.open) return Promise.reject(new DomainError('forbidden', 'Sign-up is closed'));
    return this.create(email, password, false);
  }

  /**
   * An operator's account is active at once. An address still unconfirmed is taken over: the operator
   * chose its password, so nothing a stranger prepared survives.
   */
  async create(email: string, password: string, takeOver = true): Promise<IAccountState> {
    const normalized = normalizeEmail(email);
    if (!isWellFormedEmail(email)) {
      throw new DomainError('invalid_request', 'Enter a valid email address');
    }
    this.checkPassword(password);
    const hashed = await hashPassword(password);
    const digest = await addressDigest(normalized);
    return this.storage.transaction(async (tx) => {
      if (await tx.isBannedAddress(digest))
        throw new DomainError('forbidden', 'This address is disabled here');
      const existing = await tx.findAccountByEmail(normalized);
      if (existing?.status === 'unconfirmed' && takeOver) {
        const taken: IAccount = {
          ...existing,
          password: hashed,
          status: 'active',
          sessionVersion: existing.sessionVersion + 1,
        };
        await tx.putAccount(taken);
        return state(taken);
      }
      if (existing)
        throw new DomainError('invalid_request', 'An account with this email already exists');
      const account: IAccount = {
        id: newAccountId(),
        email: normalized,
        role: 'member',
        status: 'active',
        createdAt: this.clock().toISOString(),
        password: hashed,
        sessionVersion: 1,
      };
      await tx.putAccount(account);
      return state(account);
    });
  }

  async enroll(email: string): Promise<void> {
    if (!this.open) throw new DomainError('forbidden', 'Sign-up is closed');
    const normalized = normalizeEmail(email);
    if (!isWellFormedEmail(email)) {
      throw new DomainError('invalid_request', 'Enter a valid email address');
    }
    const now = this.clock().toISOString();
    const digest = await addressDigest(normalized);
    await this.storage.transaction(async (tx) => {
      // Nothing is made and so nothing is mailed, and the answer is the one every address gets.
      if (await tx.isBannedAddress(digest)) return;
      const existing = await tx.findAccountByEmail(normalized);
      if (!existing) {
        await tx.putAccount({
          id: newAccountId(),
          email: normalized,
          role: 'member',
          status: 'unconfirmed',
          createdAt: now,
          sessionVersion: 1,
        });
      } else if (existing.status === 'unconfirmed') {
        // Repeating changes nothing but the clock that drops an address nobody confirmed.
        await tx.putAccount({ ...existing, createdAt: now });
      }
    });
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

  async confirm(
    id: string,
    sessionVersion: number,
    password: string,
  ): Promise<IAccountState | undefined> {
    // Checked before anything is written, so a refused password does not use the link up.
    this.checkPassword(password);
    const hashed = await hashPassword(password);
    return this.storage.transaction(async (tx) => {
      const account = await tx.getAccount(id);
      if (account?.status !== 'unconfirmed' || account.sessionVersion !== sessionVersion)
        return undefined;
      const confirmed: IAccount = {
        ...account,
        password: hashed,
        status: 'active',
        // Raising the version is what makes the link a single use.
        sessionVersion: account.sessionVersion + 1,
      };
      await tx.putAccount(confirmed);
      return state(confirmed);
    });
  }

  async resetPassword(
    id: string,
    sessionVersion: number,
    next: string,
  ): Promise<IAccountState | undefined> {
    this.checkPassword(next);
    const password = await hashPassword(next);
    return this.storage.transaction(async (tx) => {
      const account = await tx.getAccount(id);
      if (!account || account.status === 'disabled' || account.sessionVersion !== sessionVersion)
        return undefined;
      const reset: IAccount = {
        ...account,
        password,
        status: 'active',
        sessionVersion: account.sessionVersion + 1,
      };
      await tx.putAccount(reset);
      return state(reset);
    });
  }

  claimMail(email: string, kind: 'link' | 'signup' = 'link'): Promise<IAccountState | undefined> {
    const now = this.clock().toISOString();
    const day = utcDay(now);
    return this.storage.transaction(async (tx) => {
      const account = await tx.findAccountByEmail(normalizeEmail(email));
      if (!account || account.status === 'disabled') return undefined;
      const claims = account.mailClaims;
      if (kind === 'signup' && account.status === 'active') {
        // The notice never spends the allowance of links, and one a day is enough.
        if (claims?.noticeDay === day) return undefined;
        const noticed: IAccount = {
          ...account,
          mailClaims: {
            last: claims?.last ?? '',
            day: claims?.day ?? '',
            count: claims?.count ?? 0,
            noticeDay: day,
          },
        };
        await tx.putAccount(noticed);
        return state(noticed);
      }
      if (claims?.last && Date.parse(now) - Date.parse(claims.last) < MAIL_INTERVAL_MS)
        return undefined;
      const today = claims?.day === day ? claims.count : 0;
      if (today >= MAIL_PER_DAY) return undefined;
      const claimed: IAccount = {
        ...account,
        mailClaims: {
          ...(claims?.noticeDay ? { noticeDay: claims.noticeDay } : {}),
          last: now,
          day,
          count: today + 1,
        },
      };
      await tx.putAccount(claimed);
      return state(claimed);
    });
  }

  async remove(id: string, password?: string): Promise<void> {
    if (password !== undefined) {
      const account = await this.storage.transaction((tx) => tx.getAccount(id));
      if (!account || !(await verifyPassword(password.slice(0, MAX_PASSWORD), account.password))) {
        throw new DomainError('forbidden', 'The current password is not correct');
      }
    }
    const removed = await this.storage.transaction(async (tx) => {
      const account = await tx.getAccount(id);
      if (!account) throw new DomainError('not_found', 'Account not found');
      await keepLastAdmin(tx, account, 'deleted');
      const projects = await tx.listProjectsByOwner(id);
      for (const project of projects) {
        if (await tx.hasBlockingRun(project.id))
          throw new DomainError(
            'run_conflict',
            'Cancel or finish active and reserved runs before deleting',
          );
      }
      for (const project of projects) await tx.deleteProject(project.id);
      await tx.deleteAccount(id);
      return projects.map((project) => project.id);
    });
    for (const projectId of removed) this.onProjectRemoved?.(projectId);
  }

  async setDisabled(account: string, disabled: boolean): Promise<IAccountView | undefined> {
    const named = account.includes('@') ? normalizeEmail(account) : undefined;
    if (named !== undefined && !isWellFormedEmail(named))
      throw new DomainError('invalid_request', 'account: an account id or an email address');
    const email = named ?? (await this.get(account))?.email;
    if (email === undefined) throw new DomainError('not_found', 'Account not found');
    const digest = await addressDigest(email);
    return this.storage.transaction(async (tx) => {
      const found = await tx.findAccountByEmail(email);
      if (!disabled && !found && !(await tx.isBannedAddress(digest)))
        throw new DomainError('not_found', 'No account has this address and it is not disabled');
      if (disabled && found) await keepLastAdmin(tx, found, 'disabled');
      await tx.setBannedAddress(digest, disabled);
      if (!found || (!disabled && found.status !== 'disabled')) return found && accountView(found);
      // Suspending is what admission already refuses, in its own transaction, so no run slips past.
      const { stoppedProjects = [], ...rest } = found;
      const projects = await tx.listProjectsByOwner(found.id);
      const moved = projects.filter((project) =>
        disabled ? project.status === 'active' : stoppedProjects.includes(project.id),
      );
      for (const project of moved)
        await tx.putProject({ ...project, status: disabled ? 'suspended' : 'active' });
      const next: IAccount = disabled
        ? {
            ...rest,
            status: 'disabled',
            // Raised, so enabling the account brings back no session and no mailed link.
            sessionVersion: found.sessionVersion + 1,
            stoppedProjects: [...stoppedProjects, ...moved.map((project) => project.id)],
          }
        : { ...rest, status: found.password ? 'active' : 'unconfirmed' };
      await tx.putAccount(next);
      return accountView(next);
    });
  }

  dropUnconfirmed(before: string): Promise<number> {
    return this.storage.transaction(async (tx) => {
      const stale = await tx.listUnconfirmedBefore(before, DROP_BATCH);
      for (const account of stale) await tx.deleteAccount(account.id);
      return stale.length;
    });
  }

  async get(id: string): Promise<IAccountState | undefined> {
    const account = await this.storage.transaction((tx) => tx.getAccount(id));
    return account ? state(account) : undefined;
  }

  async list(): Promise<IAccountView[]> {
    const accounts = await this.storage.transaction((tx) => tx.listAccounts());
    return accounts.map(accountView);
  }

  setRole(id: string, role: TAccountRole): Promise<IAccountView> {
    return this.storage.transaction(async (tx) => {
      const account = await tx.getAccount(id);
      if (!account) throw new DomainError('not_found', 'Account not found');
      const next = { ...account, role };
      await tx.putAccount(next);
      return accountView(next);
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

/** Only an admin who can sign in counts, since one who cannot operates nothing. */
async function keepLastAdmin(
  tx: Pick<IAccountRecords, 'listAccounts'>,
  account: IAccount,
  done: string,
): Promise<void> {
  const operates = (one: IAccount) => one.role === 'admin' && one.status === 'active';
  if (operates(account) && (await tx.listAccounts()).filter(operates).length <= 1)
    throw new DomainError('invalid_request', `The last admin account cannot be ${done}`);
}
