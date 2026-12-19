/** The fetch handler: pages and `/api/*`, with its dependencies built from the environment. */
import { createPlatform, insecureResponse, withHsts } from '@robota-sdk/service-kit';

import { createApi } from './api';
import type { IEnv } from './env';
import { catalog } from './messages';
import {
  leadFromFormerAddress,
  parseGuides,
  routePage,
  serveEmbedScript,
  servePage,
  type IPublicHead,
} from './pages';
import { DEFAULT_DAILY_UNITS, STORE_METHODS, type TRemoteStore } from './store';

export { DeskData } from './desk-data';

function remoteStore(env: IEnv): TRemoteStore {
  const stub = env.DATA.get(env.DATA.idFromName('desk'));
  const remote: Record<string, unknown> = {};
  for (const name of STORE_METHODS)
    remote[name] = (...args: unknown[]) => stub.call(name, args) as Promise<unknown>;
  return remote as TRemoteStore;
}

const log = (event: string, detail: Record<string, unknown>) =>
  console.log(JSON.stringify({ event, ...detail }));

function unconfigured(): Response {
  log('not configured', {});
  return Response.json(
    { error: { code: 'unavailable', message: 'unavailable' } },
    { status: 503, headers: { 'cache-control': 'no-store' } },
  );
}

async function handle(request: Request, env: IEnv, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) {
    if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) return unconfigured();
    const send = env.EMAIL;
    const api = createApi({
      store: remoteStore(env),
      platform: createPlatform({ baseUrl: env.PLATFORM_URL, key: env.PLATFORM_KEY }),
      secret: env.SESSION_SECRET,
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      fetch: (input, init) => fetch(input, init),
      limiters: {
        ...(env.SIGN_IN_LIMITER ? { signIn: env.SIGN_IN_LIMITER } : {}),
        ...(env.MAIL_LIMITER ? { mail: env.MAIL_LIMITER } : {}),
        ...(env.CHAT_LIMITER ? { chat: env.CHAT_LIMITER } : {}),
        ...(env.IMPORT_LIMITER ? { import: env.IMPORT_LIMITER } : {}),
      },
      ...(send
        ? {
            send: async (mail) => {
              await send.send({
                from: { email: mail.from, name: catalog('en').mail.sender },
                to: mail.to,
                subject: mail.subject,
                text: mail.text,
                html: mail.html,
              });
            },
          }
        : {}),
      background: (work) => ctx.waitUntil(work),
      mailFrom: env.MAIL_FROM,
      ...(env.OPERATOR_EMAIL ? { operatorEmail: env.OPERATOR_EMAIL } : {}),
      ...(env.OPERATOR_TOKEN ? { operatorToken: env.OPERATOR_TOKEN } : {}),
      publicUrl: env.PUBLIC_URL,
      signUp: env.SIGN_UP !== 'closed',
      restore: (target) => env.DATA.get(env.DATA.idFromName('desk')).restore(target),
      guides: parseGuides(env.GUIDE_AGENTS),
      dailyUnits: Number(env.DAILY_UNITS) > 0 ? Number(env.DAILY_UNITS) : DEFAULT_DAILY_UNITS,
      showCodes: env.DEV_SHOW_CODES === '1',
      show: (code) => console.log(`sign-in code: ${code}`),
      log,
    });
    return api(request);
  }
  const route = request.method === 'GET' || request.method === 'HEAD' ? routePage(url) : undefined;
  if (url.pathname === '/embed.js') return serveEmbedScript(request, env.ASSETS, env.PUBLIC_URL);
  if (!route) return env.ASSETS.fetch(request);
  const elsewhere =
    url.hostname === env.FORMER_HOST && leadFromFormerAddress(route, url, env.PUBLIC_URL);
  if (elsewhere) return elsewhere;
  return servePage(
    route,
    request,
    env.ASSETS,
    async (slug): Promise<IPublicHead | undefined> => {
      if (!env.SESSION_SECRET) return undefined;
      const agent = await remoteStore(env).agentBySlug(slug, Date.now());
      return agent && agent.published && !agent.suspended
        ? { name: agent.name, greeting: agent.greeting }
        : undefined;
    },
    parseGuides(env.GUIDE_AGENTS),
  );
}

export default {
  async fetch(request, env, ctx) {
    const insecure = insecureResponse(request);
    if (insecure) return insecure;
    return withHsts(await handle(request, env, ctx), new URL(request.url));
  },
} satisfies ExportedHandler<IEnv>;
