import type { IInstalledRelease } from '../releases.js';
import type { IProviderInfo, IUnitLimits, RuntimeBackend } from '../runtime/port.js';

/**
 * `provisioning` and `deleting` are written before any runtime call and finished by removal when
 * the control plane starts, so a crash never leaves a half-made or half-removed account behind.
 */
export type AccountState = 'provisioning' | 'active' | 'suspended' | 'deleting';

/** Whose model key a unit receives: the account's own, the operator-wide one, or none. */
export type KeySource = 'account' | 'operator' | 'none';

export const PROVIDER_REVISION =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;

export interface IAddAccountInput {
  id: string;
  /** The host's own backend when absent. */
  backend?: RuntimeBackend;
  release?: string;
  projectBinding?: string;
  projectId?: string;
  maxProjectAccounts?: number;
  provider: IProviderInfo;
  keySource: KeySource;
  /** Required to create an account with `keySource: 'account'`; never returned. */
  apiKey?: string;
  limits?: Partial<IUnitLimits>;
}

export interface IAccountRecord {
  id: string;
  /** Fixed at creation. */
  hostname: string;
  backend: RuntimeBackend;
  state: AccountState;
  provider: IProviderInfo;
  /** The committed runtime configuration and account credential generation, when revised. */
  providerRevision?: string;
  keySource: KeySource;
  limits: IUnitLimits;
  subnetSlot: number;
  /**
   * The engine image id the account's unit runs from. It changes only when an upgrade has proven
   * the new image healthy, so rebuilding a tag never changes a running account.
   */
  imageId: string;
  release?: IInstalledRelease;
  /** Keeps original operator ensure calls valid for a personal account adopted in place. */
  legacyPersonal?: true;
  projectId?: string;
  projectBinding?: string;
  /** Written before a private guest drain. Startup uses it to release an interrupted fence. */
  releaseDrain?: string;
  /** A stop may already be in flight for the old container ID. */
  releaseStopping?: true;
  /** Retained target to release if a partially executed change is rolled back. */
  releaseCandidateImage?: string;
  createdAt: string;
  updatedAt: string;
}
