/**
 * A marker one process holds on a name, seen alike by every process that shares the place the markers
 * are kept: the port a store takes so that one session record has one writer across processes, not
 * only within one.
 *
 * A marker is a file its owner keeps locked for as long as it owns, and the kernel drops the lock
 * when the process ends, however it ends. So alive means locked: a marker someone holds stands and a
 * second holder is refused, and one nobody holds may be taken. Nothing is inferred from a process id.
 * A lock is only known to the kernel that granted it, so a marker's record also names that kernel and
 * the filesystem the lock lives on, and a free lock is believed only there.
 *
 * The marker is a coordination device: any program running as the same user can plant or remove one,
 * so it guards against two writers of the owner's own, never against such a program.
 *
 * The contract lives here, in the platform-neutral foundation, so a store takes it as an injected
 * port; the file implementation is `createProcessMarkers` of `@robota-sdk/agent-os/node-lock`.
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
  /**
   * Whether the marker's path still names the file this handle holds. It stops doing so only when
   * the marker was removed from where its lock is not visible: by force, on another machine that
   * shares the place.
   */
  holds(): boolean;
  /** Runs a synchronous `operation` only while {@link holds}, so a writer that lost its marker fails closed. */
  withGuard<T>(operation: () => T): TProcessMarkerGuardResult<T>;
  /**
   * Lets go. The marker stands for as long as any other holder remains, and the last one out removes
   * it. Idempotent, and never throws.
   */
  release(): void;
}

/** How a marker is acquired. */
export interface IProcessMarkerAcquireOptions {
  /**
   * The SHA-256 (lowercase hex) of a lease nonce the marker carries, so the process given the nonce
   * can hold the marker too ({@link IProcessMarkers.join}).
   */
  readonly leaseDigest?: string;
}

/** What an acquire did. */
export type TProcessMarkerAcquireResult =
  | { readonly status: 'acquired'; readonly handle: IProcessMarkerHandle }
  /** A marker stands whose holder is alive (this process's own included) or unknown. */
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder };

/** What a join did. */
export type TProcessMarkerJoinResult =
  | { readonly status: 'acquired'; readonly handle: IProcessMarkerHandle }
  /** The marker that stands does not carry the lease the nonce names. */
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder }
  /** No marker stands: every holder has let go, or the lease was never given. */
  | { readonly status: 'absent' };

/** What stands at a name now. */
export type TProcessMarkerState =
  | { readonly status: 'absent' }
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder };

/** What a removal did. */
export type TProcessMarkerRemoveResult =
  | { readonly status: 'removed'; readonly holder: IProcessMarkerHolder }
  | { readonly status: 'absent' }
  /** Not removed: its holder is alive, or unknown and the removal was not forced. */
  | { readonly status: 'held'; readonly holder: IProcessMarkerHolder };

/** How a removal is meant. */
export interface IProcessMarkerRemoveOptions {
  /**
   * Also remove a marker whose holder is unknown, which then loses its fence if it does run
   * elsewhere; confirming that this is meant is the caller's job. A marker whose holder is alive is
   * never removed: `holder` names the process to stop first.
   */
  readonly force?: boolean;
}

/** The markers kept in one place, by name. */
export interface IProcessMarkers {
  /** Holds the marker `name`, first removing one whose holder is gone; refused while another stands. */
  acquire(name: string, options?: IProcessMarkerAcquireOptions): TProcessMarkerAcquireResult;
  /**
   * Holds the lent marker `name` beside its present holders by presenting the lease `nonce`: only
   * when the SHA-256 of the nonce is the digest the marker carries. The marker then stands until the
   * lender and the borrower have both released it, in either order.
   */
  join(name: string, nonce: string): TProcessMarkerJoinResult;
  /** What stands at `name` now. */
  inspect(name: string): TProcessMarkerState;
  /** Removes the marker `name` when its holder is gone, or unknown with `force`. */
  remove(name: string, options?: IProcessMarkerRemoveOptions): TProcessMarkerRemoveResult;
}
