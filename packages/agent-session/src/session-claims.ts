/**
 * Claims and lends of session ids: the ids a session in this process runs or hands to another
 * process, and the refusal a second writer meets.
 *
 * A claim is exclusive across every process and store instance over the same files, because each
 * one holds the id's writer marker (`IProcessMarkers`, kept in `claims/` beside the records); within
 * one store it is also kept here, released by its own handle only, and it fences saves: a save of a
 * claimed id must carry the live claim, and one carrying a claim that has ended, or whose marker is no
 * longer its own, is refused, so a session that outlived its claim (a shutdown that timed out, a
 * marker removed where its lock is not visible) cannot overwrite the writer that holds the id after
 * it. A lend holds the marker with a lease digest, which the process given the nonce joins it by, and
 * counts as a writer here until it ends. Every store keeps them, sealing or not, so no store lets a
 * session run unclaimed.
 */

import type { IProcessMarkerHandle, IProcessMarkerHolder } from '@robota-sdk/agent-core';
import type { ISessionClaim, TSessionLoadOutcome } from '@robota-sdk/agent-interface/session';

/** Why a claim, a lend or a write was refused. */
export type TSessionClaimRefusal =
  /**
   * Another writer holds the id: a session of this or another store instance, a process it is lent
   * to, or another process. The refusal names who, as far as it can tell.
   */
  | 'has_writer'
  /**
   * What it was done under has ended: a save under a claim that is not the id's live one (it ended,
   * it is another id's, or its marker is no longer its own), or a claim under a lease that ended.
   */
  | 'released';

/**
 * Who holds a session's writer marker, as a refusal names it. A refusal never names a holder that is
 * gone: a marker nobody holds where its lock would be is taken, not refused.
 */
export interface ISessionWriterHolder {
  /** The process the marker names; for messages only. */
  readonly pid?: number;
  readonly hostname?: string;
  /** This process holds it: a session running or closing here, or an id it lent. */
  readonly self: boolean;
  /** `alive`: its lock is held. `unknown`: its lock is free here, and lives where this process cannot see. */
  readonly liveness: 'alive' | 'unknown';
  /** The id is lent to a subagent this process started. */
  readonly lent?: true;
}

/** How a store words its refusals: the command that releases a marker whose holder cannot be checked from here. */
export interface ISessionClaimRefusalWords {
  readonly releaseCommand?: (sessionId: string) => string;
}

/** What a refusal carries beside its reason. */
export interface ISessionClaimRefusalDetails extends ISessionClaimRefusalWords {
  readonly holder?: ISessionWriterHolder;
  /** A `released` refusal of a claim under a lease, not of a save. */
  readonly lease?: true;
  /**
   * The pid of the process the refusing store runs in, which the Node store states: this module is
   * neutral and reads no process. Without it a refusal of this process's own id names no pid.
   */
  readonly ownPid?: number;
}

/** The holder this process is, for a refusal of an id it claims or lends itself. */
function selfWriterHolder(ownPid: number | undefined): ISessionWriterHolder {
  return { ...(ownPid === undefined ? {} : { pid: ownPid }), self: true, liveness: 'alive' };
}

/** A marker's holder as a refusal names it: alive while its lock is held, and unknown otherwise. */
export function writerHolderOf(holder: IProcessMarkerHolder): ISessionWriterHolder {
  const owner = holder.owner;
  return {
    ...(owner === undefined ? {} : { pid: owner.pid }),
    ...(owner?.hostname === undefined ? {} : { hostname: owner.hostname }),
    self: holder.self,
    liveness: holder.liveness === 'alive' ? 'alive' : 'unknown',
  };
}

/** `" (pid N on HOST)"` for a holder that is alive, as far as its marker names it. */
function processText(holder: ISessionWriterHolder): string {
  if (holder.pid === undefined) return '';
  return ` (pid ${holder.pid}${holder.hostname === undefined ? '' : ` on ${holder.hostname}`})`;
}

function hasWriterMessage(sessionId: string, details: ISessionClaimRefusalDetails): string {
  const holder = details.holder ?? selfWriterHolder(details.ownPid);
  if (holder.lent === true) {
    // The lend ends when the subagent has exited, so nothing here is released by hand.
    return (
      `Session ${sessionId} is lent to a subagent this process started, which writes it; ` +
      'try again once that subagent has finished.'
    );
  }
  if (holder.self) {
    const pid = details.ownPid ?? holder.pid;
    return (
      `Session ${sessionId} is already open in this process${pid === undefined ? '' : ` (pid ${pid})`}: ` +
      'a session running or still closing here. Try again once that has ended.'
    );
  }
  if (holder.liveness === 'alive') {
    return (
      `Session ${sessionId} is open in another process${processText(holder)}, which writes it; ` +
      'close it there first.'
    );
  }
  const release = details.releaseCommand?.(sessionId);
  const machine = holder.hostname === undefined ? '' : ` (${holder.hostname})`;
  return (
    `Session ${sessionId} may be open on another machine${machine}, which this one cannot check; ` +
    'close it there first.' +
    (release === undefined ? '' : ` If it is not open there, release the session with: ${release}`)
  );
}

function claimRefusalMessage(
  sessionId: string,
  reason: TSessionClaimRefusal,
  details: ISessionClaimRefusalDetails,
): string {
  switch (reason) {
    case 'has_writer':
      return hasWriterMessage(sessionId, details);
    case 'released':
      return details.lease === true
        ? `Session ${sessionId} was not opened: the lease it was handed over with has ended.`
        : `Session ${sessionId} was not saved: the claim it was saved under has ended or no longer ` +
            'holds its writer marker.';
  }
}

/** A claim, a lend or a write the store refused. Fixed text, the session id and the holder only. */
export class SessionClaimedError extends Error {
  readonly code = 'SESSION_CLAIMED' as const;
  readonly sessionId: string;
  readonly reason: TSessionClaimRefusal;
  /** Who holds the id, for a `has_writer` refusal. */
  readonly holder: ISessionWriterHolder | undefined;
  /**
   * A session of this process holds the id and has not let its claim go, so a caller may try again
   * once it has. Not so for a lend, which runs until its subagent has exited, nor for another process.
   */
  readonly closing: boolean;

  constructor(
    sessionId: string,
    reason: TSessionClaimRefusal,
    details: ISessionClaimRefusalDetails = {},
  ) {
    super(claimRefusalMessage(sessionId, reason, details));
    this.name = 'SessionClaimedError';
    this.sessionId = sessionId;
    this.reason = reason;
    this.holder =
      reason === 'has_writer' ? (details.holder ?? selfWriterHolder(details.ownPid)) : undefined;
    this.closing = this.holder?.self === true && this.holder.lent !== true;
  }
}

/**
 * Whether `error` is a {@link SessionClaimedError}, by `code`: this package ships an ES and a CommonJS
 * build, and the framework and a host that load one each see two classes no `instanceof` matches across.
 */
export function isSessionClaimedError(error: unknown): error is SessionClaimedError {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { readonly code?: unknown }).code === 'SESSION_CLAIMED'
  );
}

/** One live claim: its handle once the claim's own read is done, and its writer marker. */
interface IClaimState {
  handle?: ISessionClaim;
  /** Absent for a copy's read, which takes no marker. */
  readonly marker: IProcessMarkerHandle | undefined;
}

/** The live claims and lends of one store, by id. */
export class SessionClaims {
  readonly #live = new Map<string, IClaimState>();
  readonly #lent = new Set<string>();
  readonly #words: ISessionClaimRefusalWords;
  readonly #ownPid: number | undefined;

  /** @param ownPid the pid of the process this store runs in (`ISessionClaimRefusalDetails.ownPid`). */
  constructor(words: ISessionClaimRefusalWords = {}, ownPid?: number) {
    this.#words = words;
    this.#ownPid = ownPid;
  }

  /** Whether `id` is claimed in this store. */
  has(id: string): boolean {
    return this.#live.has(id);
  }

  /** Whether `id` is lent from this store. */
  isLent(id: string): boolean {
    return this.#lent.has(id);
  }

  /** A refusal in this store's words. */
  refusal(
    id: string,
    reason: TSessionClaimRefusal,
    details: Omit<ISessionClaimRefusalDetails, 'releaseCommand'> = {},
  ): SessionClaimedError {
    return new SessionClaimedError(id, reason, {
      ...this.#words,
      ...(this.#ownPid === undefined ? {} : { ownPid: this.#ownPid }),
      ...details,
    });
  }

  /** Throws `has_writer` when `id` is claimed or lent in this store already. */
  assertUnclaimed(id: string): void {
    if (this.#live.has(id) || this.#lent.has(id)) throw this.#heldRefusal(id);
  }

  /**
   * `has_writer` for an id this store claims or lends: a session of this process, running or closing,
   * or a subagent this process started.
   */
  #heldRefusal(id: string): SessionClaimedError {
    if (!this.#lent.has(id)) return this.refusal(id, 'has_writer');
    return this.refusal(id, 'has_writer', {
      holder: { ...selfWriterHolder(this.#ownPid), lent: true },
    });
  }

  /**
   * Claims `id` holding `marker`, with `read` as the claim's own read. A `fresh` claim is in place
   * before its read, so the read is answered as a claimed id's is (nothing on disk is taken for a new
   * session); any other claim reads first, as an ordinary hold read, and is in place before anything
   * else can read. A read that throws leaves nothing claimed and releases the marker. The caller
   * checked that `id` is unclaimed.
   */
  open(
    id: string,
    fresh: boolean,
    marker: IProcessMarkerHandle | undefined,
    read: () => TSessionLoadOutcome,
    discardRead?: () => void,
  ): ISessionClaim {
    const state: IClaimState = { marker };
    const end = (): void => {
      if (this.#live.get(id) === state) this.#live.delete(id);
      marker?.release();
    };
    if (fresh) this.#live.set(id, state);
    let outcome: TSessionLoadOutcome;
    try {
      outcome = read();
    } catch (error) {
      end();
      throw error;
    }
    this.#live.set(id, state);
    let released = false;
    const handle: ISessionClaim = Object.freeze({
      outcome,
      holdsWriter: (): boolean =>
        !released && this.#live.get(id) === state && marker !== undefined && marker.holds(),
      release: (): void => {
        if (released) return;
        released = true;
        end();
      },
      discard: (): void => {
        if (released) return;
        released = true;
        try {
          if (this.#live.get(id) === state) discardRead?.();
        } finally {
          end();
        }
      },
    });
    state.handle = handle;
    return handle;
  }

  /**
   * The writer marker a save of `id` holds, after the checks a save must pass: a claimed or lent id is
   * saved only under its live claim (`has_writer` without one), a claim that is not the id's live one
   * is `released`, and so is one whose marker is no longer its own. `undefined` for an id this store
   * does not claim, and for a claim that took no marker (a copy's read): the save takes one itself.
   */
  markerForSave(id: string, claim: ISessionClaim | undefined): IProcessMarkerHandle | undefined {
    const live = this.#live.get(id);
    if (claim !== undefined) {
      if (live === undefined || live.handle !== claim) throw this.refusal(id, 'released');
      if (live.marker !== undefined && !live.marker.holds()) throw this.refusal(id, 'released');
      return live.marker;
    }
    if (live !== undefined || this.#lent.has(id)) throw this.#heldRefusal(id);
    return undefined;
  }

  /**
   * The marker a write of `id` that carries no claim (an adopt, a tag at unlock) holds when this store
   * claims the id: the live claim's, while it is still its own. `has_writer` for an id this store lent
   * or whose claim lost its marker; `undefined` for an id this store does not claim.
   */
  markerForWrite(id: string): IProcessMarkerHandle | undefined {
    if (this.#lent.has(id)) throw this.#heldRefusal(id);
    const live = this.#live.get(id);
    if (live === undefined) return undefined;
    if (live.marker === undefined || !live.marker.holds()) throw this.refusal(id, 'has_writer');
    return live.marker;
  }

  /** Records `id` as lent until the returned end runs; the caller checked that it is unclaimed. */
  lend(id: string): () => void {
    this.#lent.add(id);
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.#lent.delete(id);
    };
  }
}
