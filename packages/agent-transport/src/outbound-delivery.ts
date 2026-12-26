/**
 * The connection-scoped outbound delivery boundary.
 *
 * Every outbound `TServerMessage` on one connection — session-event fan-out AND every reply to an
 * inbound frame — goes through ONE boundary that owns carrier-failure containment. Handed the raw
 * carrier `send` instead, a reply resolving after a disconnect would throw from a Promise
 * continuation, escape as an unhandled rejection, and leave the carrier's cleanup unnotified.
 *
 * WHO BUILDS IT. The **carrier**, from its own private sink and its own failure policy, and passes the
 * result down into the protocol handler. Not the other way round: the raw sink and the "what does a
 * failed send mean for this connection" decision both belong to the carrier, and handing the protocol
 * layer a raw sink so it can hand a wrapper back leaves the raw sink reachable — a hole the next
 * reply family that is added could go through.
 *
 * WHY IT IS BRANDED. {@link createOutboundDelivery} is the only producer of {@link TOutboundDeliver}, so
 * a plain `(message: TServerMessage) => void` is **refused by the compiler** wherever a boundary is
 * required, and a new raw-send continuation is a type error at the call site. `src/__tests__` is
 * inside this package's `tsconfig.json` `include`, so the `@ts-expect-error` case pinning it is
 * checked by `tsgo --noEmit`.
 *
 * IT LATCHES. A boundary reports AT MOST ONE delivery failure; after the first, it is closed and every
 * subsequent frame is dropped without a further report. A delivery failure is terminal for every
 * carrier (`WsSessionDelivery.close` → `socket.close(1011)`, `WebRtcDeliveryLifecycle` →
 * `channel.close()`, `PairingGate` → `pairingChannel.close`), so a second report would have nothing
 * left to end.
 *
 * A boundary is not reusable across carriers: a latched one stays latched. `SessionResumeBridge` builds
 * a fresh boundary per `attach`, which is what un-latches the session after a reconnect.
 */

import { ConfigurationError } from '@robota-sdk/agent-core';

import type { TServerMessage } from './wire-messages.js';

declare const outboundDeliveryBrand: unique symbol;

/**
 * Deliver one outbound frame on a connection. A carrier failure is REPORTED through the boundary's
 * error handler, never thrown at the caller — so a reply resolving after a disconnect cannot escape as
 * an unhandled rejection or out of the carrier's inbound listener.
 *
 * Only {@link createOutboundDelivery} produces one. The brand is the mechanism, not decoration: it is
 * what makes a raw carrier `send` unusable where a boundary is required.
 */
export type TOutboundDeliver = ((message: TServerMessage) => void) & {
  readonly [outboundDeliveryBrand]: true;

  /**
   * Bytes this carrier has ACCEPTED and not yet written to the peer — or `undefined` when it cannot
   * say.
   *
   * `deliver` returning is not delivery. Both carriers hand this boundary a fire-and-forget sink, so
   * a frame that has "been sent" may be sitting in a socket buffer the boundary cannot see. Anything
   * this boundary counted itself would be a count of what it HANDED OVER, which is a different
   * quantity from what the peer has not read — and a budget over the wrong quantity reports a
   * healthy connection for a peer that stopped reading.
   *
   * `undefined` is deliberately not `0`. A carrier that cannot report backpressure and a carrier with
   * nothing pending are different states, and collapsing them would let "unknown" satisfy any
   * threshold placed on this number.
   */
  readonly pendingBytes: () => number | undefined;
};

/**
 * Observe THIS connection's first outbound delivery failure. `event` is the `type` of the frame that
 * could not be delivered — for the fan-out, the frame a session event was forwarded as (usually, not
 * always, the event's own name), and the reply's type for a reply (`command_result`, `protocol_error`, …).
 *
 * Required, never optional: a carrier that could opt out of observing its own delivery failures is the
 * silent-failure shape this boundary exists to remove.
 */
export type TDeliveryErrorHandler = (error: Error, event: TServerMessage['type']) => void;

/**
 * Default outbound backpressure budget, in bytes the carrier has accepted and not yet written.
 *
 * 8 MiB. The number is a policy, not a measurement, and it is stated here rather than inlined so a
 * reader can find the one place that decides it. It is well above any single frame this protocol
 * produces and well below a figure at which a non-reading peer could exhaust the host — the property
 * that matters is that SOME finite budget exists, because without one a peer that stops reading
 * makes the carrier hold frames without bound.
 *
 * A carrier that cannot report `pendingBytes` is not subject to it: `undefined` is unknown, not zero,
 * so no threshold applies to it. That is deliberate and it is a gap — a carrier with no backpressure
 * reading has no budget — recorded rather than hidden behind a default of `0`, which would claim that
 * the peer has read everything.
 */
const BYTES_PER_MIB = Number('1024') * Number('1024');
export const DEFAULT_MAX_PENDING_BYTES = Number('8') * BYTES_PER_MIB;

/**
 * Backpressure budget for a terminal attached to a session on the same host, in either role.
 *
 * 1 MiB, tighter than the default: an attached terminal reads a local socket, so a backlog this large
 * means it stopped reading rather than that a network is slow. Exceeding it closes that connection
 * only; the session never waits for a reader, so other surfaces keep streaming.
 */
export const ATTACHED_SURFACE_MAX_PENDING_BYTES = BYTES_PER_MIB;

/**
 * Refuses a budget that says nothing about a peer. No reading is ever above `NaN`, so it would switch off
 * the budget it is given for without anybody being told; below zero, no reading is within the budget, or
 * none but that of an empty carrier.
 */
function requireBudget(option: string, budget: number): void {
  if (!(budget >= 0)) {
    throw new ConfigurationError(
      `${option} must be zero or more, or Infinity for no budget; received ${budget}`,
    );
  }
}

/**
 * Is this carrier holding more than the budget allows?
 *
 * `undefined` is unknown, not zero: a carrier that cannot report backpressure is never over budget.
 */
function isOverPendingBudget(pending: number | undefined, limit: number): boolean {
  return pending !== undefined && pending > limit;
}

/**
 * Default outbound DRAIN budget: how long a carrier may stay non-empty before the peer
 * is treated as not reading.
 *
 * 120 seconds. The byte budget bounds HOW MUCH a peer holds; it cannot bound HOW LONG, because
 * `bufferedAmount` is a quantity with no history — a peer draining just enough to stay under 8 MiB
 * forever is never over it. The figure is generous on purpose: a legitimately slow link drains to
 * zero between bursts, so the clock resets, whereas a peer that keeps SOMETHING pending for two
 * minutes straight is holding a session, its resume buffer, and a socket it does not intend to read.
 * A badly chosen figure here disconnects real users, which is why it is one named constant and an
 * argument, never an inline number. `Infinity` disables the budget: it is compared with a clock's
 * reading and never handed to a timer.
 */
export const DEFAULT_MAX_PENDING_MS = Number('120') * Number('1000');

/**
 * The drain clock the boundary keeps for a carrier. One timestamp, not per-frame
 * bookkeeping: it starts on the first reading that finds the carrier non-empty, RESETS only when a
 * reading finds it empty (a peer that drains to one byte and stalls again has not drained), and is
 * consulted synchronously at each send — the boundary has no timer and gains none here.
 */
export interface IPendingStallClock {
  readonly maxPendingMs: number;
  /**
   * Record one reading of the carrier's pending bytes. Returns how long the carrier has been
   * continuously non-empty when that exceeds the budget; `undefined` otherwise. An `undefined`
   * reading is unknown, not zero: it neither starts nor resets the clock.
   */
  observe: (pending: number | undefined) => number | undefined;
}

/** Throws for a `maxPendingMs` that is `NaN` or below zero; `Infinity` is no budget. */
export function createPendingStallClock(
  maxPendingMs: number = DEFAULT_MAX_PENDING_MS,
  now: () => number = Date.now,
): IPendingStallClock {
  requireBudget('maxPendingMs', maxPendingMs);
  let nonEmptySince: number | undefined;
  return {
    maxPendingMs,
    observe(pending) {
      if (pending === undefined) return undefined;
      if (pending === 0) {
        nonEmptySince = undefined;
        return undefined;
      }
      const at = now();
      nonEmptySince ??= at;
      const stalledMs = at - nonEmptySince;
      return stalledMs > maxPendingMs ? stalledMs : undefined;
    },
  };
}

/**
 * Judge one reading against both budgets: the error that says which of them is spent, or `undefined`
 * while the peer may be sent more.
 *
 * {@link createOutboundDelivery} asks it before each `TServerMessage`. A connection that carries other
 * frames asks it itself, with the clock its `TServerMessage`s are judged by if it carries those too:
 * a rule of its own would be a second opinion about one carrier's backpressure, and no rule would let
 * a peer that stopped reading pile up those frames without bound.
 */
export function spentBudget(
  pending: number | undefined,
  stallClock: IPendingStallClock,
  maxPendingBytes: number = DEFAULT_MAX_PENDING_BYTES,
): Error | undefined {
  if (isOverPendingBudget(pending, maxPendingBytes)) {
    return new Error(
      `outbound backpressure budget exceeded: ${pending} byte(s) pending, limit ${maxPendingBytes}. ` +
        'The peer has accepted frames it is not reading.',
    );
  }
  // The same reading, judged by duration. A peer under the byte budget that has kept
  // the carrier non-empty for longer than the drain budget is not reading either.
  const stalledMs = stallClock.observe(pending);
  if (stalledMs === undefined) return undefined;
  return new Error(
    `outbound drain budget exceeded: ${pending} byte(s) pending for ${stalledMs} ms, limit ${stallClock.maxPendingMs} ms. ` +
      'The peer is reading too slowly to ever drain what it accepted.',
  );
}

/**
 * Build the outbound delivery boundary for ONE connection from that connection's raw sink and its
 * failure policy.
 *
 * @param send - the carrier's raw sink. May throw; that is what makes it raw.
 * @param onDeliveryError - the carrier's failure policy, invoked at most once. A handler that itself
 *   throws is isolated: a diagnostic cannot reverse an already-committed session operation.
 * @param pendingBytes - the carrier's own backpressure reading. Optional because not every carrier
 *   has one; omitted, the boundary answers `undefined` rather than inventing a number. One that
 *   throws while a frame is delivered is reported as a failed send is.
 * @param maxPendingBytes - how much the carrier may hold unwritten; `Infinity` is no budget. Throws for
 *   `NaN` and for one below zero.
 */
export function createOutboundDelivery(
  send: (message: TServerMessage) => void,
  onDeliveryError: TDeliveryErrorHandler,
  pendingBytes?: () => number | undefined,
  maxPendingBytes: number = DEFAULT_MAX_PENDING_BYTES,
  stallClock: IPendingStallClock = createPendingStallClock(),
): TOutboundDeliver {
  requireBudget('maxPendingBytes', maxPendingBytes);
  let closed = false;
  const deliver = (message: TServerMessage): void => {
    if (closed) return;
    try {
      // The budget is checked BEFORE the send, not after: a peer that has stopped reading is detected
      // by what the carrier is still holding, and adding one more frame first would make the boundary
      // the last contributor to the overflow it is reporting.
      const spent = spentBudget(pendingBytes?.(), stallClock, maxPendingBytes);
      if (spent !== undefined) throw spent;
      send(message);
    } catch (error) {
      // allow-fallback: this IS the boundary — a failure of the carrier's reading or send, or a spent
      // budget, is a CARRIER lifecycle failure, reported to the carrier's own policy (which closes the
      // connection). It is never swallowed, and re-throwing it would fail a session operation that has
      // already committed.
      closed = true;
      reportFailure(error instanceof Error ? error : new Error(String(error)), message.type);
    }
  };
  function reportFailure(error: Error, event: TServerMessage['type']): void {
    try {
      onDeliveryError(error, event);
    } catch {
      // allow-fallback: the carrier-owned diagnostic is the LAST step of a failure already being
      // reported. A throw from it has nowhere left to go, and letting it out would make a committed
      // session operation fail for the sake of a diagnostic.
    }
  }
  return Object.assign(deliver, {
    pendingBytes: (): number | undefined => pendingBytes?.(),
  }) as TOutboundDeliver;
}
