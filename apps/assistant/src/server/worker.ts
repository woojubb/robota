/** The fetch handler: pages and `/api/*`, and the clock that looks after the objects' alarms. */
import { insecureResponse, withHsts } from '@robota-sdk/service-kit';

import { createApi } from './api';
import { visitorLink } from './api/visitor-links';
import { directoryOf, NEAR } from './directory/stub';
import { knockAtOverdue } from './directory/watchman';
import type { IEnv } from './env';
import { handOver } from './messages/mail/send';
import { refusalBody } from './person/routes';

export { Directory } from './directory';
export { Person } from './person/object';

const SECRET_CHARS = 32;

const log = (event: string, detail: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...detail }));
const personOf = ({ PERSON }: IEnv, id: string) => PERSON.get(PERSON.idFromName(id), NEAR);

function api(request: Request, env: IEnv): Promise<Response> | Response {
  if ((env.SESSION_SECRET ?? '').length < SECRET_CHARS) {
    log('not configured', {});
    return Response.json(refusalBody('unavailable'), {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    });
  }
  return createApi({
    directory: directoryOf(env),
    person: (id) => personOf(env, id),
    secret: env.SESSION_SECRET,
    ...(env.CHECK_TOKEN ? { checkToken: env.CHECK_TOKEN } : {}),
    signUp: env.SIGN_UP !== 'closed',
    codesFrom: env.CODES_FROM,
    ...(env.CODES ? { sendCode: (mail) => handOver(env.CODES, mail) } : {}),
    limiters: {
      ...(env.SIGN_IN_LIMITER ? { signIn: env.SIGN_IN_LIMITER } : {}),
      ...(env.MAIL_LIMITER ? { mail: env.MAIL_LIMITER } : {}),
      ...(env.SAY_LIMITER ? { say: env.SAY_LIMITER } : {}),
      ...(env.API_LIMITER ? { api: env.API_LIMITER } : {}),
    },
    showCodes: env.DEV_SHOW_CODES === '1',
    show: (code) => console.log(`sign-in code: ${code}`),
    now: () => Date.now(),
    log,
  })(request);
}

const page = (request: Request, env: IEnv): Promise<Response> => env.ASSETS.fetch(request);

async function handle(request: Request, env: IEnv): Promise<Response> {
  const url = new URL(request.url);
  const visitor = visitorLink(url, env.VISITOR_DESK_URL);
  if (visitor) return visitor;
  return url.pathname.startsWith('/api/') ? api(request, env) : page(request, env);
}

export default {
  async fetch(request, env) {
    const insecure = insecureResponse(request);
    if (insecure) return insecure;
    return withHsts(await handle(request, env), new URL(request.url));
  },
  async scheduled(_event, env) {
    await knockAtOverdue({
      directory: directoryOf(env),
      wake: (id) => personOf(env, id).wake(),
      now: () => Date.now(),
      log,
    });
  },
} satisfies ExportedHandler<IEnv>;
