/**
 * Signing in over HTTP: asking for a code, opening a session with it, saying who is signed in, signing
 * out. Nothing it answers tells whether an address is known.
 */
import {
  errorKind,
  json,
  senderOf,
  type IHttpFrame,
  type ILimiter,
  type THandler,
  type TRoute,
} from '../http/frame.js';
import { isLoopbackHost } from '../http/https.js';
import type { IMail } from '../mail.js';
import { normalizeEmail } from '../text.js';

import { CODE_DIGITS } from './code.js';
import type { ISessionCookies } from './cookies.js';
import {
  addressDigest,
  hashCode,
  hashToken,
  networkDigest,
  newSessionToken,
  randomCode,
  randomId,
  requestDigest,
} from './digests.js';
import type { ISignInStore } from './store-port.js';

/** The codes these routes refuse with; a service's frame has to know them. */
export type TSignInCode =
  | 'invalid'
  | 'signed_out'
  | 'code_wrong'
  | 'code_expired'
  | 'codes_daily_limit'
  | 'rate_limited'
  | 'unavailable';

/** A session that was just opened and not yet given to the page. */
export interface IOpenedSession {
  userId: string;
  email: string;
  isNew: boolean;
  /** What the page sent, the service's own fields included. */
  body: Record<string, unknown>;
  now: number;
  /** With `endsPrevious`: the digest of the session the request brought, which ends after this step. */
  previous?: string;
}

export interface ISignInDeps<TLocale extends string> {
  store: ISignInStore;
  /** Signs codes and session tokens; at least 32 characters. */
  secret: string;
  cookies: ISessionCookies;
  locales: readonly TLocale[];
  composeCode(input: { to: string; code: string; locale: TLocale }): IMail;
  /** Absent in a local run, where sending is skipped. */
  send?: (mail: IMail) => Promise<void>;
  /** `signIn` counts per network, `mail` the codes sent to everyone together. */
  limiters: { signIn?: ILimiter; mail?: ILimiter };
  /** Whether someone without an account may sign in. */
  signUp: boolean;
  /**
   * What the service does before the page gets its session, such as making what the person needs. What it
   * returns is added to the answer. When it throws, nobody is signed in and the answer is `unavailable`.
   */
  opened?: (session: IOpenedSession) => Promise<Record<string, unknown> | void>;
  /** Signing in ends the session the request brought, through the store's `endSession` as signing out does. */
  endsPrevious?: true;
  /** Print a code instead of sending it, on a loopback address only. */
  showCodes: boolean;
  show(code: string): void;
  now(): number;
  log(event: string, detail: Record<string, unknown>): void;
}

const CODE = new RegExp(`^\\d{${CODE_DIGITS}}$`, 'u');

/** The mail service refused the recipient itself: the address is no good, not the service. */
const RECIPIENT_REFUSED = /^E_(RECIPIENT|VALIDATION|FIELD)/u;

export function createSignIn<TLocale extends string>(
  { refuse, readBody, limited }: IHttpFrame<TSignInCode>,
  deps: ISignInDeps<TLocale>,
) {
  async function currentUser(request: Request, url: URL) {
    const token = deps.cookies.read(request, url);
    if (!token) return undefined;
    return deps.store.getSession(await hashToken(deps.secret, token), deps.now());
  }
  async function requireUser(request: Request, url: URL) {
    return (await currentUser(request, url)) ?? refuse('signed_out');
  }

  const requestCode: THandler = async ({ request, url }) => {
    const body = await readBody(request);
    const email = normalizeEmail(body.email);
    const locale = deps.locales.find((known) => known === body.locale);
    if (!email || !locale) return refuse('invalid');
    await limited(deps.limiters.signIn, senderOf(request));
    const code = randomCode();
    // The answer names the request whether or not a mail goes out, so it tells nothing about either.
    const requestId = randomId(16);
    const address = await addressDigest(deps.secret, email);
    const net = await networkDigest(deps.secret, senderOf(request));
    const requestKey = await requestDigest(deps.secret, requestId);
    const issued = await deps.store.issueCode(
      email,
      net,
      requestKey,
      await hashCode(deps.secret, email, code),
      deps.now(),
      address,
      deps.signUp,
    );
    // One network asking for too many codes is told so whichever address it names: it says nothing about one.
    if (issued === 'network_limit') return refuse('codes_daily_limit');
    if (issued !== 'ok') return json({ requestId }, 202);

    const withdraw = (refund: boolean) => deps.store.withdrawCode(requestKey, address, net, refund);
    // The mail allowance of everyone is spent only for a mail that goes out.
    const allowed = await deps.limiters.mail?.limit({ key: 'everyone' });
    if (allowed && !allowed.success) {
      await withdraw(true);
      // With sign-up closed every address is answered alike: an address without an account gets no code at all.
      if (!deps.signUp) return json({ requestId }, 202);
      return refuse('rate_limited');
    }
    const mail = deps.composeCode({ to: email, code, locale });
    const shown = deps.showCodes && isLoopbackHost(url.hostname);
    if (shown) deps.show(code);
    if (shown || !deps.send) {
      deps.log('mail skipped', {});
    } else {
      // Awaited, so a mail that does not go out is told and its code and count are given back.
      try {
        await deps.send(mail);
      } catch (error) {
        deps.log('mail failed', { kind: errorKind(error) });
        // The count of the day goes back only when the service could not send; an address that
        // refuses mail is answered as if the mail had gone, and it stays counted.
        const refused = RECIPIENT_REFUSED.test(errorKind(error));
        await withdraw(!refused);
        // With sign-up closed, an address with an account and one without must be answered alike.
        if (refused || !deps.signUp) return json({ requestId }, 202);
        return refuse('unavailable');
      }
    }
    await deps.store.confirmCode(requestKey);
    return json({ requestId }, 202);
  };

  const openSession: THandler = async ({ request, url }) => {
    const body = await readBody(request);
    const email = normalizeEmail(body.email);
    if (!email || typeof body.requestId !== 'string') return refuse('invalid');
    await limited(deps.limiters.signIn, senderOf(request));
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!CODE.test(code)) return refuse('code_wrong');
    const token = newSessionToken();
    const session = await hashToken(deps.secret, token);
    const now = deps.now();
    const redeemed = await deps.store.redeemCode(
      email,
      await requestDigest(deps.secret, body.requestId.slice(0, 200)),
      await hashCode(deps.secret, email, code),
      session,
      randomId(16),
      now,
      await addressDigest(deps.secret, email),
    );
    if (redeemed.kind === 'wrong') return refuse('code_wrong');
    if (redeemed.kind === 'expired') return refuse('code_expired');
    const { userId, isNew = false } = redeemed;
    const brought = deps.endsPrevious && deps.cookies.read(request, url);
    const previous = brought ? await hashToken(deps.secret, brought) : undefined;
    let added: Record<string, unknown> | void;
    try {
      added = await deps.opened?.({
        userId,
        email,
        isNew,
        body,
        now,
        ...(previous ? { previous } : {}),
      });
      if (previous) await deps.store.endSession(previous);
    } catch (error) {
      deps.log('sign-in broke off', { kind: errorKind(error) });
      // Nobody will ever hold this session's token.
      await deps.store.endSession(session);
      return refuse('unavailable');
    }
    return json({ ...added, user: { email }, signUp: deps.signUp }, 200, {
      'set-cookie': deps.cookies.issue(url, token),
    });
  };

  const sessionView: THandler = async ({ request, url }) => {
    const session = await currentUser(request, url);
    const renewal = session && deps.cookies.renew(request, url);
    return json(
      { user: session ? { email: session.email } : null, signUp: deps.signUp },
      200,
      renewal ? { 'set-cookie': renewal } : {},
    );
  };

  const signOut: THandler = async ({ request, url }) => {
    const token = deps.cookies.read(request, url);
    if (token) await deps.store.endSession(await hashToken(deps.secret, token));
    return json({}, 200, { 'set-cookie': deps.cookies.clear(url) });
  };

  const routes: TRoute[] = [
    ['GET', /^\/api\/session$/u, sessionView],
    ['POST', /^\/api\/session\/code$/u, requestCode],
    ['POST', /^\/api\/session$/u, openSession],
    ['DELETE', /^\/api\/session$/u, signOut],
  ];
  return { routes, currentUser, requireUser };
}
