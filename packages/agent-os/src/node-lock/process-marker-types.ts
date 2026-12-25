/**
 * What a marker says and what its operations answer. `@robota-sdk/agent-core` declares the same
 * shapes as the port a store takes, and is where a consumer takes the types from. This package
 * depends on no other of this repository, so it states them for its own use and exports none: the
 * two meet structurally.
 */

/** The process a marker's record names, and where the lock it held lives. */
export interface IProcessIdentity {
  /** For messages only: nothing is decided by it. */
  readonly pid: number;
  /** The host name of its machine; absent when it reads empty. */
  readonly hostname?: string;
  /** Its machine's identifier, as a keyed hash; absent where unreadable or not offered. */
  readonly machineId?: string;
  /** The boot of the kernel that granted its lock; absent where the platform offers none. */
  readonly bootId?: string;
  /** The mounted filesystem its lock lives on, as it saw the marker's file. */
  readonly device: string;
}

/** What can be told about the holder of a marker. */
export type TProcessOwnerLiveness =
  /** The marker's lock is held, or the name kept being taken for as long as it was looked at. */
  | 'alive'
  /** The lock is free where it would be held: on this kernel and filesystem, or since a restart of this machine. */
  | 'gone'
  /** The lock is free here, but lives on another kernel or filesystem; or the record cannot be read. */
  | 'unknown';

/** Who holds a standing marker, as far as this process can tell. */
export interface IProcessMarkerHolder {
  /** The process the record names; absent when the record cannot be read. */
  readonly owner?: IProcessIdentity;
  /** This process holds the marker, as its own open handles tell, never the record. */
  readonly self: boolean;
  readonly liveness: TProcessOwnerLiveness;
}

/** A guarded operation either ran, or the marker was no longer this handle's. */
export type TProcessMarkerGuardResult<T> =
  { readonly status: 'ran'; readonly value: T } | { readonly status: 'lost' };

/** A marker this process holds. */
export interface IProcessMarkerHandle {
  /** Whether the marker's path still names the file this handle holds open. */
  holds(): boolean;
  /** Runs `operation` only while {@link holds}. */
  withGuard<T>(operation: () => T): TProcessMarkerGuardResult<T>;
  /** Lets go; the last holder removes the marker. Idempotent, and never throws. */
  release(): void;
}

export interface IProcessMarkerAcquireOptions {
  /** The SHA-256 (lowercase hex) of a nonce; whoever is given the nonce can {@link IProcessMarkers.join}. */
  readonly leaseDigest?: string;
}

export type TProcessMarkerAcquireResult =
  | { readonly status: 'acquired'; readonly handle: IProcessMarkerHandle }
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder };

export type TProcessMarkerJoinResult =
  | { readonly status: 'acquired'; readonly handle: IProcessMarkerHandle }
  /** The marker that stands does not carry the digest of the nonce. */
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder }
  | { readonly status: 'absent' };

export type TProcessMarkerState =
  | { readonly status: 'absent' }
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder };

export type TProcessMarkerRemoveResult =
  | { readonly status: 'removed'; readonly holder: IProcessMarkerHolder }
  | { readonly status: 'absent' }
  /** Not removed: its holder is alive, or unknown and the removal was not forced. */
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder };

export interface IProcessMarkerRemoveOptions {
  /** Also remove a marker whose holder is unknown. One whose holder is alive is never removed. */
  readonly force?: boolean;
}

/** The markers kept in one folder, by name. */
export interface IProcessMarkers {
  /** Holds the marker `name`, first removing one whose holder is gone; refused while another stands. */
  acquire(name: string, options?: IProcessMarkerAcquireOptions): TProcessMarkerAcquireResult;
  /** Holds the standing marker `name` beside its holders, when it carries the digest of `nonce`. */
  join(name: string, nonce: string): TProcessMarkerJoinResult;
  /** What stands at `name` now. */
  inspect(name: string): TProcessMarkerState;
  /** Removes the marker `name` when its holder is gone, or unknown with `force`. */
  remove(name: string, options?: IProcessMarkerRemoveOptions): TProcessMarkerRemoveResult;
}
