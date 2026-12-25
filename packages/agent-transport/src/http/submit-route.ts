/**
 * `POST /submit` — the admission decision and the handler that hands an admitted turn to the relay.
 *
 * Kept apart from `routes.ts`: the route factory is a LIST of routes, and this one carries the
 * concurrency-admission decision plus the claim lifecycle, which is a different job from mounting
 * endpoints.
 */

import { streamSSE } from 'hono/streaming';

import { relayTurn } from './submit-stream.js';

import type { IHttpTransportSession } from './http-session.js';
import type { IHttpOpenPrompts } from './open-prompts.js';
import type { IRelayPrompts, TStreamFailureListener, TTurnAttribution } from './submit-stream.js';
import type { ITurnClaims } from './turn-claims.js';
import type { Context } from 'hono';

/**
 * Callback that resolves an HTTP session port from the request context.
 *
 * It need NOT return the same object twice for the same logical session: a fresh wrapper per call —
 * a proxy, an adapter, a `{...session}` copy — is fine. `/submit` keys its concurrent-turn claim by
 * the name the session declares, `getSession(): { getSessionId(): string }`. Keying it by object
 * identity would be a requirement on every caller that neither the type system nor a test can
 * check.
 *
 * The session must therefore BE nameable. `/submit` refuses with 500 when `getSessionId()` returns
 * nothing, because without an id the concurrent-turn guarantee does not exist, and serving anyway
 * would bring the race back for whoever could least tell. The contract types that method as
 * returning a `string`, so a conformant session never meets it.
 */
export type TSessionFactory = (
  c: Context,
) => IHttpTransportSession | Promise<IHttpTransportSession>;

/**
 * Admit this request to ONE turn on its session, or answer why not.
 *
 * Returns the claim key it HOLDS on success — the caller owes its release — or the refusal
 * Response. A named unit because the admission decision (nameable? busy? claim) is what this route
 * decides, apart from the stream wiring it hands the turn to.
 */
function admitTurn(
  c: Context,
  session: IHttpTransportSession,
  claims: ITurnClaims,
): Response | { claim: string } {
  // The session is single-threaded (one turn at a time) and shared across requests, so a
  // concurrent /submit would cross-subscribe to the same emitter and interleave two clients' events.
  //
  // The route CLAIMS the turn rather than asking whether one is running. `session.isExecuting()`
  // turns true inside `submit()`, past an `await ensureInitialized()` — an unconditional suspension
  // point — so on it alone two requests would both read `false` and both call `submit`, and the
  // loser would wait in the pending queue while its HTTP response streams back the WINNER'S events:
  // one turn delivered to two clients as if each had asked for it.
  //
  // The claim closes that because there is no suspension point between reading and taking it. It is
  // released in the stream's `finally`, so a turn that throws does not leave the session wedged.
  //
  // BOTH are asked because neither subsumes the other. The claim is what this ROUTE knows;
  // `isExecuting()` is what the SESSION knows, including a turn started by another surface — the
  // TUI, a WS client — which the claim cannot see.
  //
  // A session that cannot name itself is REFUSED, not served racily. The claim is a guarantee only
  // while it is keyed by a real id; without one, only the racy read above would be left, for
  // exactly the callers who could not be told they were affected.
  //
  // `getSession(): { getSessionId(): string }` is required by the contract, so this is unreachable
  // for a conformant session. It is a 500 rather than a 503: the session is not temporarily
  // unavailable, it does not meet the contract this route is built on, which is a defect on the
  // server side of the boundary and not a condition that clears on retry.
  const claim = claims.keyFor(session);
  if (claim === undefined) {
    return c.json(
      {
        // No internal method signature: this route can be mounted outside a trust boundary, and
        // the caller cannot act on `getSession().getSessionId()` anyway — it names a contract
        // they do not implement. The HOST needs the detail and gets it from the comment above
        // this branch; the client needs to know its request was refused and why in its own terms.
        error:
          'concurrent-turn tracking is unavailable for this session, so this request cannot be ' +
          'served safely. Refusing rather than starting a turn that cannot be guaranteed to be ' +
          'yours.',
      },
      500,
    );
  }
  if (claims.isHeld(claim) || session.isExecuting()) {
    return c.json({ error: 'session busy — a turn is already in flight' }, 409);
  }
  claims.hold(claim);
  return { claim };
}

export interface ISubmitRouteDeps {
  readonly sessionFactory: TSessionFactory;
  readonly claims: ITurnClaims;
  readonly openPrompts: IHttpOpenPrompts;
  readonly onStreamFailure?: TStreamFailureListener;
  readonly attribution?: TTurnAttribution;
}

export function submitHandler(deps: ISubmitRouteDeps) {
  const { sessionFactory, claims, openPrompts, onStreamFailure, attribution } = deps;
  return async (c: Context) => {
    const session = await sessionFactory(c);
    const body = await c.req.json<{ prompt: string; receivePrompts?: unknown }>();

    if (!body.prompt || typeof body.prompt !== 'string') {
      return c.json({ error: 'prompt is required' }, 400);
    }
    if (body.receivePrompts !== undefined && typeof body.receivePrompts !== 'boolean') {
      return c.json({ error: 'receivePrompts must be a boolean' }, 400);
    }

    // A session still building itself cannot name itself yet, and the claim needs its name. The
    // claim itself is still taken synchronously after this, so two requests that both waited here
    // start one turn between them.
    if (session.whenInitialized !== undefined) {
      try {
        await session.whenInitialized();
      } catch {
        // The reason can name host paths or settings; the client only needs to know it failed.
        return c.json({ error: 'the session could not be started' }, 500);
      }
    }

    const admitted = admitTurn(c, session, claims);
    if (admitted instanceof Response) {
      return admitted;
    }
    const { claim } = admitted;
    // SINGLE-SHOT. The relay's teardown releases this claim on the normal path, and the catch below
    // releases it when `streamSSE` fails. If Hono ever rejected the outer promise AFTER the
    // callback completed, both would run, and by the second one another request may hold the SAME
    // KEY: releasing it would free that request's claim, which is the cross-talk this registry
    // exists to prevent.
    let released = false;
    const releaseOnce = (): void => {
      if (!released) {
        released = true;
        // The stream that held this session's prompts is gone; what is still open is the session's
        // to settle, and no longer this route's to list or answer.
        openPrompts.clear(claim);
        claims.release(claim);
      }
    };
    const prompts: IRelayPrompts | undefined =
      body.receivePrompts === true
        ? {
            record: (frame) => openPrompts.record(claim, frame),
            forget: (id) => openPrompts.forget(claim, id),
          }
        : undefined;

    // The claim is taken OUTSIDE the callback, so its release cannot live only in the callback's
    // `finally` — a claim whose release is not in the same protected region is a lock, not a claim.
    // If `streamSSE` throws before it ever runs the callback, this releases and rethrows; the
    // callback's own `finally` covers everything after it starts.
    //
    // A throw from `session.on` lands INSIDE the callback and never gets here, so
    // `routes-streamsse-throw.test.ts` mocks `hono/streaming` to throw before the callback runs,
    // and asserts that the second request is not 409.
    try {
      // NO third argument, deliberately: Hono's runner follows any `onError` by writing the raw
      // `e.message` to the stream, so the only leak-proof shape is a callback nothing escapes —
      // `relayTurn` catches its own failures and reports them generically. An onError here would be
      // dead code that turns into a leak the day it stops being dead.
      // `await`, so the catch below covers a REJECTION as well as a synchronous throw. Today's
      // Hono returns the Response synchronously, so only the sync path is real, but a version that
      // returned a rejecting promise would sail past a bare `return`.
      return await streamSSE(
        c,
        relayTurn(session, body.prompt, releaseOnce, onStreamFailure, attribution, prompts),
      );
    } catch (error) {
      releaseOnce();
      throw error;
    }
  };
}
