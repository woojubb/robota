/**
 * The runtime port: everything the control plane asks of a place that runs units. Arguments and
 * results are plain JSON (no handles, paths, callbacks or local addresses) so a backend on another
 * host is transport only. A unit's address always comes from the port, never from localhost.
 */

import type { IAgentRelease } from '../releases.js';

export type RuntimeBackend = 'container' | 'vm';

export interface IUnitLimits {
  memoryMb: number;
  cpus: number;
  pids: number;
}

export interface IProviderInfo {
  type: string;
  model?: string;
  baseUrl?: string;
}

/** What a unit is built from. Carries no secret. */
export interface IUnitSpec {
  account: string;
  installId: string;
  /** An engine image id, never a mutable tag. */
  image: string;
  release?: IAgentRelease;
  releaseRevision?: string;
  subnetSlot: number;
  limits: IUnitLimits;
  hostname: string;
  publicOrigin: string;
  provider: IProviderInfo;
  /** The persisted provider configuration this container applies. Absent for legacy units. */
  providerRevision?: string;
}

/** Secrets handed to a unit at start only, typed instead of an environment map. */
export interface IUnitSecrets {
  modelApiKey?: string;
  agentToken?: string;
}

export interface IUnitEndpoints {
  host: string;
  guiPort: number;
  wsPort: number;
}

export type UnitRunState = 'provisioned' | 'running' | 'stopped' | 'exited';

/** Private identity observed by a runtime; never exposed in the host's account views. */
export interface IProcessIdentity {
  containerId: string;
  startedAt: string;
}

export interface IUnitStatus {
  account: string;
  state: UnitRunState;
  healthy: boolean;
  endpoints: IUnitEndpoints;
  /** The image id the unit's container was created from; absent while no container exists. */
  imageId?: string;
  releaseRevision?: string;
  providerRevision?: string;
  /** Whether the unit was started with a model key; never the key. */
  keyConfigured: boolean;
  /**
   * The per-start identity (a lowercase UUID) of the container that exists for the unit, running or
   * exited. Absent when no container exists and for units that take no maintenance requests.
   */
  generation?: string;
}

/** The ordered names encoded by the maintenance helper. Older units supply no step. */
export const STOP_STEPS = ['ingress', 'browser', 'processes', 'checkpoint', 'state', 'idle'] as const;
export type StopStep = (typeof STOP_STEPS)[number];

/**
 * How a unit answered a maintenance request, read from nothing but the exit status of the helper
 * the runtime ran inside it: `ok` (done, idle or released), `busy`, `failed` (a stop could not
 * finish after the unit had closed its listeners, so the unit ends), one of the three ways a unit
 * turns a request down with nothing touched (`unsupported`: it cannot take live changes;
 * `conflict`: another operation holds it; `denied`: the request was not genuine, fresh or addressed
 * to it) or `unknown` (no word from the unit at all).
 */
export type MaintenanceOutcome =
  | 'ok' | 'busy' | 'failed' | 'unsupported' | 'conflict' | 'denied' | 'unknown'
  | { readonly status: 'failed'; readonly failedAt: StopStep };

export type GuardState = 'verified' | 'unverified';

export interface IRuntimeDescription {
  backend: RuntimeBackend;
  /** Checked live each time it is asked for. */
  guard: { state: GuardState; detail?: string };
  isolation: string[];
}

export interface IAccessCode {
  code: string;
}

export type RuntimePortErrorCode =
  'unknown-account' | 'no-access-code' | 'guard-unverified' | 'invalid-spec' | 'busy' | 'failed';

export class RuntimePortError extends Error {
  constructor(
    readonly code: RuntimePortErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'RuntimePortError';
  }
}

/**
 * A tar of a unit's state directory: entries relative to it (no leading `./`, no wrapping
 * directory), only files, directories, symbolic links and hard links. Owners are the runtime's
 * business: an export carries none that matter and an import sets the unit's own.
 */
export type StateArchive = AsyncIterable<Uint8Array>;

export interface IRuntimePort {
  /**
   * What the backend is and whether its guard is intact. By default a guard that is not intact is
   * reapplied first; with `repair: false` it is only read, for a caller (health, status) that must
   * see a guard that went missing and change nothing.
   */
  describe(options?: { repair?: boolean }): Promise<IRuntimeDescription>;
  /** Lets go of an image no account is recorded to run any more; never fails because it is in use. */
  releaseImage(imageId: string): Promise<void>;
  /** The image id a reference (a tag) names right now; fails when the image does not exist. */
  resolveImage(reference: string): Promise<string>;
  /** Creates the unit's volume, network and container without starting it. Idempotent. */
  provision(spec: IUnitSpec): Promise<IUnitStatus>;
  /** Starts a provisioned unit with its secrets. Refused while the guard is not verified. */
  start(spec: IUnitSpec, secrets: IUnitSecrets): Promise<IUnitStatus>;
  /** Discards isolated checks left by an interrupted host before recovering accounts. */
  recoverProviderChecks(): Promise<void>;
  /** Checks inference on the account network without attaching its volume or launching the agent. */
  /** Fence or reopen new submissions on the exact running basic unit. */
  releaseFence(spec: IUnitSpec, operationId: string, action: 'drain' | 'resume'): Promise<void>;
  verifyProvider(spec: IUnitSpec, secrets: IUnitSecrets): Promise<void>;
  /**
   * Hands a request the control plane has already signed to the unit's running container named by
   * `generation`, and reports how the unit answered. Only the unit's own answer counts: anything
   * short of one, including a container that is gone or another one, is `unknown`. Throws only when
   * nothing was sent.
   */
  sendMaintenance(
    account: string,
    generation: string,
    request: string,
  ): Promise<MaintenanceOutcome>;
  /** Stops a unit and keeps its state. */
  stop(account: string): Promise<void>;
  /** Removes everything of the unit and verifies nothing remains. An absent unit is fine. */
  destroy(account: string): Promise<void>;
  inspect(account: string): Promise<IUnitStatus>;
  /** Observe the running generation and verify it was started with the expected configuration and credentials. */
  inspectBasicGeneration(spec: IUnitSpec, secrets: IUnitSecrets): Promise<IProcessIdentity>;
  /** Every unit of this install, recorded or not. */
  list(): Promise<IUnitStatus[]>;
  /**
   * Reads the access code from the unit's state, stopped or running, with the image the account
   * is recorded to run.
   */
  accessCode(spec: IUnitSpec): Promise<IAccessCode>;
  /**
   * The unit's whole state as an archive. The one operation that is not plain JSON: state is large,
   * so a remote adapter maps the stream to a streamed body. Refused while the unit runs, because
   * only a stopped unit gives a consistent copy.
   */
  exportState(spec: IUnitSpec): Promise<StateArchive>;
  /**
   * Replaces the unit's whole state with the archive: what was there is gone before the first
   * entry is written, and the result belongs to the unit's own user. The caller has already
   * validated the archive. Refused while the unit runs.
   */
  importState(spec: IUnitSpec, archive: StateArchive): Promise<void>;
}
