/**
 * Driving interfaces: what hosts call. A data host serves them as commands, so the same interface is
 * implemented by the local objects and by their remote clients.
 */
import type {
  IAccountView,
  IBackupSizeView,
  IBackupView,
  IEventPage,
  IKeyringView,
  ILimits,
  IRunDeletionView,
  IUsage,
  IUsageView,
  IResourceEvent,
  ISupplyBudget,
  ISupplyCatalog,
  ISupplyProject,
  ISupplyStatement,
  ISettlementView,
  IResourceQuery,
  IResourceReport,
  TAccountRole,
  TRemoteBrowserNetwork,
} from '../contracts/index.js';
import type {
  IApiKey,
  IConnectionAttention,
  IConnectionSecret,
  IDayTotals,
  IProject,
  IRun,
  IRunRef,
  TConnectionSummary,
  TWebhookSummary,
} from '../domain/records.js';
import type { ISettlement } from '../domain/run.js';

export interface IDirectory {
  /** A project for an owner gets the member limits and counts against the owner's project cap. */
  createProject(name: string, limits?: Partial<ILimits>, ownerId?: string): Promise<IProject>;
  /** Every project, or one owner's. */
  listProjects(ownerId?: string): Promise<IProject[]>;
  getProject(id: string): Promise<IProject>;
  setLimits(id: string, limits: Partial<ILimits>): Promise<IProject>;
  setRemoteBrowserNetwork(id: string, network: TRemoteBrowserNetwork): Promise<IProject>;
  setStatus(id: string, status: IProject['status']): Promise<IProject>;
  issueKey(projectId: string, label: string): Promise<{ key: IApiKey; secret: string }>;
  listKeys(projectId: string): Promise<IApiKey[]>;
  revokeKey(projectId: string, keyId: string): Promise<IApiKey>;
  /**
   * The project and key behind a presented secret; a revoked one, an unknown one and one of a disabled
   * account are the same answer.
   */
  resolveKey(secret: string): Promise<{ project: IProject; key: IApiKey } | undefined>;
  /** By name, with their secrets by name only: a credential never reaches a gateway. */
  listConnections(projectId: string): Promise<TConnectionSummary[]>;
  /**
   * Create or replace a connection already validated by its kind. Without `secrets`, a replaced
   * connection keeps the ones it had; with them, it keeps only the stored ones `keepSecrets` names.
   */
  putConnection(
    projectId: string,
    name: string,
    input: {
      kind: string;
      config: Record<string, unknown>;
      secrets?: Record<string, string>;
      keepSecrets?: readonly string[];
    },
  ): Promise<TConnectionSummary>;
  deleteConnection(projectId: string, name: string): Promise<void>;
  /**
   * Delete the project with its keys, connections, webhook, runs and day usage, in one transaction. An
   * executor still holding one of its runs finds it gone and stops. The event log stays.
   */
  removeProject(id: string): Promise<void>;
}

/** An account as the gateway needs it: the view and the version its sessions must carry. */
export interface IAccountState extends IAccountView {
  sessionVersion: number;
}

/** Accounts: sign-up, password sign-in and roles. Password hashes stay behind this interface. */
export interface IAccounts {
  /** Self-service: active at once; refused when sign-up is closed or the address has an account. */
  signUp(email: string, password: string): Promise<IAccountState>;
  /**
   * Where mail proves the address, sign-up takes only the address: a free one gets an `unconfirmed`
   * account without a password, one already unconfirmed only has its clock renewed, any other is left
   * as it is. Nothing here tells which, and no password exists until the owner chooses it.
   */
  enroll(email: string): Promise<void>;
  /** An operator creates an account whether or not sign-up is open; an unconfirmed one is taken over. */
  create(email: string, password: string): Promise<IAccountState>;
  /** The active account behind an email and password; a wrong pair is undefined, never which part was wrong. */
  verify(email: string, password: string): Promise<IAccountState | undefined>;
  /**
   * Proves the address and sets the password the owner chose from the link: an unconfirmed account at
   * exactly this version becomes active. A refused password leaves the link usable.
   */
  confirm(id: string, sessionVersion: number, password: string): Promise<IAccountState | undefined>;
  /**
   * Sets a new password for an active or unconfirmed account at exactly this version, ends every link
   * and session, and makes it active, since the link proved the address. Otherwise undefined.
   */
  resetPassword(
    id: string,
    sessionVersion: number,
    next: string,
  ): Promise<IAccountState | undefined>;
  /**
   * The account when a mail may be sent to this address now, and the claim is recorded next to the
   * data, in the same transaction; undefined for no account, a disabled one, or a throttled address.
   * `signup` answers a sign-up: a link for an unconfirmed address, which spends the allowance of links,
   * or the notice that an active address already has an account, which has an allowance of its own, so
   * a stranger repeating a sign-up cannot use up the mails the owner needs to recover.
   */
  claimMail(email: string, kind?: 'link' | 'signup'): Promise<IAccountState | undefined>;
  /**
   * Delete the account and its projects with everything they hold. With `password` it must match (an
   * account deleting itself); without it this is the operator's power. The last admin who can sign in
   * cannot go, and none goes while one of its projects has a run still working (`run_conflict`).
   */
  remove(id: string, password?: string): Promise<void>;
  /**
   * Stop an account, or let it work again, by its id or its address; an operator's power. Disabled, it
   * has no session and gets no mail, its keys do not resolve and its projects are suspended, and no
   * account can be made at its address, also after it is removed. An address without an account can be
   * disabled too, and answers undefined. Enabling ends the ban and resumes the projects disabling
   * suspended, but no session. The last admin who can sign in cannot be disabled.
   */
  setDisabled(account: string, disabled: boolean): Promise<IAccountView | undefined>;
  /** Remove accounts still unconfirmed that were created before `before`; how many. */
  dropUnconfirmed(before: string): Promise<number>;
  get(id: string): Promise<IAccountState | undefined>;
  list(): Promise<IAccountView[]>;
  setRole(id: string, role: TAccountRole): Promise<IAccountView>;
  /** Replaces the password and ends every session of the account. */
  changePassword(id: string, current: string, next: string): Promise<IAccountState>;
  /** Whether anyone may sign up here. */
  signUpOpen(): Promise<boolean>;
}

export interface IDayUsage {
  day: string;
  capabilities: Record<string, IDayTotals>;
}

/** What a member's project is told beside its own use: its owner's, and whether the shared day is over. */
export type IMemberUsage = Required<Pick<IUsageView, 'account' | 'sharedUsedUp'>> &
  Partial<Pick<IUsageView, 'dailyUnitLimit' | 'maxConcurrentRuns' | 'dailyRunLimit' | 'admitted'>>;

/** The bounds members have in common, as the members they hold back may see them. */
export interface IMembers {
  /** For a project an account owns, over the named capabilities; undefined for one an operator made. */
  usage(projectId: string, capabilities: string[]): Promise<IMemberUsage | undefined>;
}

export interface IAdmitInput {
  projectId: string;
  runId: string;
  capability: string;
  request: unknown;
  requestDigest: string;
  submissionIdentity?: string;
  /** A succeeded run of the same capability in the same project that this run continues. */
  previousRunId?: string;
  endUserId?: string;
}

/** Admitting and observing runs. */
export interface IRunIntake {
  admit(input: IAdmitInput): Promise<{ run: IRun; created: boolean }>;
  /** Fences an id against every later admission, after checking ownership in the same transaction. */
  retire(input: {
    projectId: string;
    runId: string;
    identity: string;
    requestDigest?: string;
    legacy?: { capability: string; endUserId: string };
  }): Promise<{ present: boolean }>;
  get(projectId: string, runId: string): Promise<IRun | undefined>;
  /**
   * The run as soon as it changes (a step, a wait for its caller, its end), or as it stands when `waitMs`
   * (capped) runs out; one call however long it waits. A run that is finished or waiting for its caller
   * is returned at once.
   */
  watch(projectId: string, runId: string, waitMs: number): Promise<IRun | undefined>;
  /** `before` and `next` are opaque cursors. */
  list(
    projectId: string,
    options: { limit: number; before?: string },
  ): Promise<{ runs: IRun[]; next?: string }>;
  cancel(projectId: string, runId: string): Promise<IRun | undefined>;
  /**
   * Delete a run; its usage and events stay. One that did not end is cancelled first, and one that still
   * works is deleted when its segment ends, whoever ends it.
   */
  discard(projectId: string, runId: string): Promise<IRunDeletionView>;
  /** Delete the runs of an end user as `discard` does, a bounded number in one call. */
  discardOfEndUser(projectId: string, endUserId: string): Promise<IRunDeletionView>;
  /**
   * Hand the caller's answer (already validated by the capability) to a waiting run and queue it again.
   * Refused when the run waits for another action, no longer waits, or the project may not run more.
   */
  answer(
    projectId: string,
    runId: string,
    actionId: string,
    answer: unknown,
  ): Promise<IRun | undefined>;
  usage(projectId: string): Promise<IDayUsage>;
  pricing(): Promise<ISupplyCatalog | null>;
  statement(accountId: string, month?: string): Promise<ISupplyStatement>;
  setBudget(accountId: string, input: ISupplyBudget): Promise<ISettlementView>;
  quote(projectId: string, month?: string): Promise<ISupplyProject>;
  resourceUsage(projectId: string, query: IResourceQuery): Promise<IResourceReport>;
  recordResource(projectId: string, event: IResourceEvent): Promise<{ recorded: boolean }>;
}

/** A run as the executor that claimed it receives it, with what its limits leave for this segment. */
export interface IClaimedRun extends IRun {
  /** In units; absent when no limit bounds it. */
  allowance?: number;
}

/** What an executor needs: claim a run, keep it, report its steps, finish the segment. */
export interface IRunExecution {
  claim(ref: IRunRef, owner: string, leaseMs: number): Promise<IClaimedRun | undefined>;
  heartbeat(ref: IRunRef, owner: string, leaseMs: number): Promise<IRun | undefined>;
  /** Note what the segment will have used, for when nothing settles it; undefined when not held. */
  spending(ref: IRunRef, owner: string, usage: IUsage): Promise<IRun | undefined>;
  /** Append public steps to a run this owner holds; undefined when it no longer holds it. */
  progress(ref: IRunRef, owner: string, steps: unknown[]): Promise<IRun | undefined>;
  /** A connection of the run's project, for the owner holding the run only. */
  connection(ref: IRunRef, owner: string, name: string): Promise<IConnectionSecret | undefined>;
  /** Leave or clear a public note on a connection; false when the run is not held. */
  flagConnection(
    ref: IRunRef,
    owner: string,
    name: string,
    attention: IConnectionAttention | undefined,
  ): Promise<boolean>;
  /** Claim the renewal of a connection's secrets; false while another run holds the claim. */
  claimConnectionRenewal(ref: IRunRef, owner: string, name: string, ms: number): Promise<boolean>;
  /** Replace a connection's secrets; false when it changed since `since` or the run is not held. */
  saveConnectionSecrets(
    ref: IRunRef,
    owner: string,
    name: string,
    secrets: Record<string, string>,
    since: string,
  ): Promise<boolean>;
  settle(ref: IRunRef, owner: string, settlement: ISettlement): Promise<IRun | undefined>;
}

/**
 * What a sweeper needs: lost queued runs to dispatch again, and abandoned runs already settled (runs
 * whose executor vanished, and runs whose caller never answered).
 */
export interface IRunRecovery {
  recover(limit: number): Promise<{
    redispatch: IRunRef[];
    interrupted: number;
    expired: number;
    abandoned: number;
    /** Finished runs deleted because they outlived the retention. */
    dropped: number;
  }>;
}

/** The run event log, read in order: the export point for billing and analytics. */
export interface IRunEvents {
  readEvents(after: number, limit: number): Promise<IEventPage>;
}

/** A project's webhook: where its run events are posted, signed with a secret shown once. */
export interface IWebhooks {
  /**
   * Create or change the webhook. A new webhook, or one asked to rotate, gets a new secret, returned
   * this once; changing the address keeps the secret.
   */
  putWebhook(
    projectId: string,
    input: { url: string; events?: string[]; rotateSecret?: boolean },
  ): Promise<{ webhook: TWebhookSummary; secret?: string }>;
  getWebhook(projectId: string): Promise<TWebhookSummary>;
  deleteWebhook(projectId: string): Promise<void>;
  /** Deliver to every webhook that is not pausing after a failure; how many events went out. */
  deliverDue(): Promise<number>;
}

/** The values the keyring sealed, for an operator rotating its keys. */
export interface IKeyring {
  state(): Promise<IKeyringView>;
  /**
   * Moves a batch of values another key sealed to the sealing key and reports what is left; called again
   * until only the sealing key holds values.
   */
  reseal(): Promise<IKeyringView>;
}

/** The directory as one sealed document, for an operator moving or restoring a deployment. */
export interface IBackup {
  export(): Promise<IBackupView>;
  /** What an export would take, and the most it may; answered also when it would be refused. */
  size(): Promise<IBackupSizeView>;
  /** Into an empty deployment only; resolves to what it restored. */
  restore(backup: IBackupView): Promise<IBackupView['counts']>;
}
