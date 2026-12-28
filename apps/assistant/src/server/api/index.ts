/** The HTTP API: who asks is settled here, and only then is a person's object named. */
import {
  createHttpFrame,
  createSignIn,
  errorKind,
  hashToken,
  json,
  newSessionToken,
  normalizeEmail,
  Refusal,
  safeEqual,
  senderOf,
  sessionCookies,
  validTimeZone,
  type THandler,
  type TRoute,
} from '@robota-sdk/service-kit';

import { LOCALES, PERSON_HEADER, type ISessionView, type TErrorCode } from '../../shared/contract';
import { companionPerson } from '../companions';
import { SESSION_LIFE, type IPerson } from '../directory/people';
import { composeCode } from '../messages/mail/code';
import { STATUS } from '../person/routes';
import { SCHEMA_VERSION } from '../schema-version';
import type { IApiDeps } from './deps';
import { stopRoutes } from './stops';

const MAX_BODY_BYTES = 64 * 1024;
const PERSON_PATH = /^\/api\/me(?=\/)/u;
/** Every visit and every displayed notification asks one of these: the cookie is kept from there on. */
const KEEPS_COOKIE = new Set(['GET /start', 'POST /shown']);

/** One document a person can read, with the day in its name. */
function download(body: unknown, at: number): Response {
  const day = new Date(at).toISOString().slice(0, 10);
  return new Response(JSON.stringify(body, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="assistant-${day}.json"`,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function createApi(deps: IApiDeps): (request: Request) => Promise<Response> {
  const { directory, secret, limiters, now, log } = deps;
  const frame = createHttpFrame<TErrorCode>({ status: STATUS, maxBodyBytes: MAX_BODY_BYTES, log });
  const { refuse, readBody } = frame;
  const cookies = sessionCookies('assistant_session', SESSION_LIFE);

  /**
   * Makes sure the person's object has what it needs, also when an earlier sign-in broke off there.
   * Somebody who left while this was on its way is signed out, and the directory empties the object again.
   */
  async function open(who: IPerson): Promise<void> {
    if (who.opened) return;
    const { userId: person, endUser, email, locale, zone } = who;
    await deps.person(person).open({ person, endUser, email, locale, zone });
    if (!(await directory.opened(person))) refuse('signed_out');
  }

  const signIn = createSignIn(frame, {
    store: directory,
    secret,
    cookies,
    locales: LOCALES,
    composeCode: (input) => composeCode({ ...input, from: deps.codesFrom }),
    ...(deps.sendCode ? { send: deps.sendCode } : {}),
    limiters,
    signUp: deps.signUp,
    async opened({ userId, isNew, body }) {
      const { locale, zone } = body;
      const who = await directory.remember(userId, {
        locale: LOCALES.find((known) => known === locale) ?? 'ko',
        zone: typeof zone === 'string' && validTimeZone(zone) ? zone : 'Asia/Seoul',
      });
      if (!who) return refuse('unavailable');
      // The code is used up, so a failure here costs the person nothing: their next request opens it.
      await open(who).catch((error: unknown) => {
        if (error instanceof Refusal) throw error;
        log('failed', { what: 'open', kind: errorKind(error) });
      });
      return { isNew };
    },
    endsPrevious: true,
    showCodes: deps.showCodes,
    show: deps.show,
    now,
    log,
  });

  /**
   * Who a request comes from. Nothing else in it has a say in whose object is asked; a page that was opened
   * for somebody else, who was signed in here before, is told that their session is over.
   */
  async function whoAsks(request: Request, url: URL) {
    const token = cookies.read(request, url) ?? refuse('signed_out');
    const session = await hashToken(secret, token);
    const who = (await directory.getSession(session, now())) ?? refuse('signed_out');
    const tellsWho = url.pathname === '/api/me/start';
    if (!tellsWho && request.headers.get(PERSON_HEADER) !== who.userId) return refuse('signed_out');
    return { who, session };
  }

  const forward: THandler = async ({ request, url }) => {
    const { who, session } = await whoAsks(request, url);
    const path = url.pathname.replace(PERSON_PATH, '');
    const route = `${request.method} ${path}`;
    if (route === 'POST /messages') await frame.limited(limiters.say, who.userId);
    // The runtime gives a request without a body an empty one; only what says its type has something to read.
    const body = request.headers.has('content-type') ? await readBody(request) : {};
    await open(who);
    const answer = await deps.person(who.userId).request({
      method: request.method,
      path,
      query: Object.fromEntries(url.searchParams),
      body,
      session,
    });
    // Recheck before sending any private frame, viewer credential or advice, even after a long wait.
    if (route === 'POST /remote-browser' && body['action'] !== 'stop') {
      const current = await directory.getSession(session, now()).catch(() => undefined);
      if (current?.userId !== who.userId || (body['action'] !== 'assist' && request.signal.aborted)) {
        await deps.person(who.userId).request({
          method: 'POST',
          path,
          query: {},
          body: { action: 'stop', control: body['control'] },
          session,
        }).catch(() => undefined);
        return refuse('signed_out');
      }
    }
    // A long poll can outlive the session that opened it. Check again before sending its images.
    if (answer.body && typeof answer.body === 'object' && 'browser' in answer.body) {
      const current = await directory.getSession(session, now());
      if (current?.userId !== who.userId) return refuse('signed_out');
    }
    if (route === 'GET /export' && answer.status === 200) return download(answer.body, now());
    const kept = KEEPS_COOKIE.has(route) ? cookies.renew(request, url) : undefined;
    return json(answer.body, answer.status, kept ? { 'set-cookie': kept } : {});
  };

  const sessionView: THandler = async ({ request, url }) => {
    const signedIn = (await signIn.currentUser(request, url)) !== undefined;
    const kept = signedIn ? cookies.renew(request, url) : undefined;
    const view: ISessionView = { signedIn, signUp: deps.signUp };
    return json(view, 200, kept ? { 'set-cookie': kept } : {});
  };

  const signOut: THandler = async ({ request, url }) => {
    const { session } = await whoAsks(request, url);
    await directory.endSession(session);
    return json({}, 200, { 'set-cookie': cookies.clear(url) });
  };

  const leave: THandler = async ({ request, url }) => {
    const { who } = await whoAsks(request, url);
    const { confirm } = await readBody(request);
    if (normalizeEmail(confirm) !== who.email) return refuse('invalid');
    await directory.leave(who.userId);
    return json({}, 200, { 'set-cookie': cookies.clear(url) });
  };

  /** The live check's way in: a wrong token is answered as if there were no such route. */
  const check: THandler = async ({ request, url }) => {
    const given = /^Bearer (\S+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
    if (!deps.checkToken || !given || !(await safeEqual(secret, given, deps.checkToken)))
      return refuse('not_found');
    const token = newSessionToken();
    await open(await directory.checkSession(await hashToken(secret, token)));
    return json({ ok: true }, 200, { 'set-cookie': cookies.issue(url, token) });
  };

  /** The code and token each name exactly one person's object; neither is a browser session. */
  const companionClaim: THandler = async ({ request }) => {
    const body = await readBody(request);
    const person = companionPerson(body['code']);
    if (!person || !(await directory.hasPerson(person))) return refuse('code_expired');
    const answer = await deps.person(person).request({
      method: 'POST', path: '/companion-claim', query: {}, body, session: '',
    });
    return json(answer.body, answer.status);
  };

  const companionVerify: THandler = async ({ request }) => {
    const token = /^Bearer (\S+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
    const person = companionPerson(token);
    if (!person || !(await directory.hasPerson(person))) return refuse('forbidden');
    const answer = await deps.person(person).request({
      method: 'POST', path: '/companion-verify', query: {}, body: { token }, session: '',
    });
    return json(answer.body, answer.status);
  };

  /** The bearer names one object; its digest is checked inside that object before any service or job is read. */
  const companionRequest = async (
    request: Request, path: string, body: Record<string, unknown>,
  ): Promise<Response> => {
    const token = /^Bearer (\S+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
    const person = companionPerson(token);
    if (!person || !(await directory.hasPerson(person))) return refuse('forbidden');
    const answer = await deps.person(person).request({
      method: 'POST', path, query: {}, body: { ...body, token }, session: '',
    });
    return json(answer.body, answer.status);
  };

  const companionService: THandler = async ({ request }) =>
    companionRequest(request, '/companion-service', await readBody(request));
  const companionJobClaim: THandler = async ({ request }) =>
    companionRequest(request, '/companion-job-claim', await readBody(request));
  const companionJobComplete: THandler = async ({ request, url }) => {
    const id = /^\/api\/companion\/jobs\/([A-Za-z0-9_-]{1,64})\/complete$/u.exec(url.pathname)?.[1];
    if (!id) return refuse('not_found');
    return companionRequest(request, `/companion-job-complete/${id}`, await readBody(request));
  };

  const health: THandler = async () =>
    json({ ok: true, schema: SCHEMA_VERSION, late: await directory.late() });

  const serve = frame.serve([
    ['GET', /^\/api\/health$/u, health],
    // Tried before the kit's own: one says more than the pages ask, the other ends anybody's session.
    ['GET', /^\/api\/session$/u, sessionView],
    ['DELETE', /^\/api\/session$/u, signOut],
    ...signIn.routes,
    ['POST', /^\/api\/check\/session$/u, check, { bearer: true }],
    ['POST', /^\/api\/companion\/claim$/u, companionClaim, { bearer: true }],
    ['POST', /^\/api\/companion\/verify$/u, companionVerify, { bearer: true }],
    ['POST', /^\/api\/companion\/services$/u, companionService, { bearer: true }],
    ['POST', /^\/api\/companion\/jobs\/claim$/u, companionJobClaim, { bearer: true }],
    ['POST', /^\/api\/companion\/jobs\/[A-Za-z0-9_-]{1,64}\/complete$/u, companionJobComplete, { bearer: true }],
    ['DELETE', /^\/api\/account$/u, leave],
    ...stopRoutes({ secret, directory }),
    ...['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method): TRoute => [
      method,
      PERSON_PATH,
      forward,
    ]),
  ]);
  return async (request) => {
    const allowed = await limiters.api?.limit({ key: senderOf(request) });
    return allowed?.success === false ? frame.failure('rate_limited') : serve(request);
  };
}
