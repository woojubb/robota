/**
 * The hosted server on Cloudflare. The Worker is the gateway and answers every request; a SQLite-backed
 * Durable Object is the data host; executors run in containers that start when a run is dispatched
 * and sleep when idle. A container reaches the data host only through an outbound handler, presenting
 * the executor token, so it can claim and settle runs but read nothing else.
 */
import { Container, getContainer } from '@cloudflare/containers';
import {
  DomainError,
  MEMBER_LIMITS,
  MEMBER_PROJECTS,
  createGatewayHost,
  MANAGEMENT_ROUTES,
  httpDataLink,
  matchRoute,
} from '@robota-sdk/agent-platform';
import { createDurableObjectDataHost, fetchThrough } from '@robota-sdk/agent-platform/cloudflare';
import {
  agentRunOffer,
  agentTurnOffer,
  createMcpConnectionKind,
  createAgentProfileKind,
  mcpSignInOffer,
  mcpToolsOffer,
} from '@robota-sdk/agent-platform-robota/capability';
import { sendMail } from '@robota-sdk/service-kit';
import { DurableObject } from 'cloudflare:workers';

import {
  count,
  hostedAdmission,
  hostedLimits,
  memberCeilings,
  deploymentCapacity,
  networkOf,
  type IHostedLimits,
  type ILimitVariables,
} from './limits.js';
import { EXECUTORS, RESERVED, executorPool } from './executor-pool.js';
import { webOffer } from '../src/web-offer.js';
import { hostedResources } from '../src/resource-policy.js';
import { supply } from '../src/supply.js';
import { BROWSER_HOST, toBrowser } from './browser.js';
import { migrateDeliverySmokeDailyUnits } from './delivery-smoke-limit-migration.js';
import {
  migrateMemberProjectDailyUnits,
  migrateMemberProjectDailyUnitsToMillion,
} from './member-limit-migration.js';
import { offerOf } from './offer.js';
import { RECOVERY_PATH, answerRecovery, restoreStorage, type IRestorable } from './recovery.js';

export { ContainerProxy } from '@cloudflare/containers';

export interface IEnv extends ILimitVariables {
  CF_VERSION_METADATA: { id: string };
  DATA: DurableObjectNamespace<PlatformData>;
  EXECUTOR: DurableObjectNamespace<Executor>;
  BROWSER?: DurableObjectNamespace<BrowserRenderer>;
  /** Comma-separated, for rotation. */
  OPERATOR_TOKENS: string;
  /** Comma-separated, for rotation: the receiver accepts every value and the sender presents the first. */
  GATEWAY_TOKEN: string;
  EXECUTOR_TOKEN: string;
  DISPATCH_TOKEN: string;
  PROVIDER_API_KEY: string;
  /** The provider's type, its endpoint, and the options its definition takes, such as model limits. */
  PROVIDER?: string;
  PROVIDER_BASE_URL: string;
  PROVIDER_OPTIONS?: Record<string, unknown>;
  /** Comma-separated; the first is the default. */
  MODELS: string;
  /** Optional model gateway search, independent of SearXNG. */
  WEB_SEARCH?: string;
  PROJECT_WEB?: string;
  SEARXNG_URL?: string;
  KMA_KEY?: string;
  MET_NORWAY?: string;
  /** Signs account sessions (at least 32 characters). */
  SESSION_SECRET: string;
  /** `open` (default) lets anyone sign up; `closed` leaves account creation to operators. */
  SIGN_UP?: string;
  /** The keyring sealing connection secrets (`id:base64key`, comma-separated, the last one seals). */
  CONNECTION_KEYS: string;
  /** `fixture` makes the executors answer with deterministic stand-ins, spending no provider budget. */
  EXECUTOR_MODE?: string;
  /** With the fixture executor: how long each stand-in answer takes. */
  FIXTURE_DELAY_MS?: string;
  /** Days a finished run is kept. */
  RUN_RETENTION_DAYS?: string;
  /** Sends account mail from `MAIL_FROM`; without it nobody can sign up or recover an account. */
  EMAIL?: SendEmail;
  MAIL_FROM?: string;
  /** Attempts to sign up, sign in or recover, per network; and requests that send mail, over everyone. */
  ACCOUNT_LIMITER?: RateLimit;
  MAIL_LIMITER?: RateLimit;
  /** What this deployment is called, which a restore of its data has to repeat. */
  ENVIRONMENT?: string;
  /** The delivery key's public project id, read from that key before deployment. */
  DELIVERY_PROJECT_ID?: string;
  CAPACITY_CHECK_PROJECT?: string;
  /** The hostname that serves machines: the run and management API with bearer credentials only. */
  API_HOST?: string;
  /** The hostname that serves people: the console, sign-in and management. */
  CONSOLE_HOST?: string;
}

/** What a hostname serves; without configured hosts one gateway serves everything. */
type TRole = 'api' | 'console' | 'all';

function roleOf(request: Request, env: IEnv): TRole | undefined {
  if (!env.API_HOST && !env.CONSOLE_HOST) return 'all';
  const host = new URL(request.url).hostname;
  if (host === env.API_HOST) return 'api';
  if (host === env.CONSOLE_HOST) return 'console';
  return undefined;
}

const DATA_HOST = 'platform-data.internal';
const DATA_URL = `http://${DATA_HOST}/`;
const CONSOLE_TITLE = 'Robota Platform';
/** The services people use show what can be built here; the visitor service publishes the platform's terms with its own. */
const consoleLinks = (limits: IHostedLimits, keptDays: number) => ({
  terms: 'https://frontdesk.robota.io/terms',
  privacy: 'https://frontdesk.robota.io/privacy',
  contact: 'contact@robota.io',
  offer: offerOf({
    projects: MEMBER_PROJECTS,
    runs: MEMBER_LIMITS.maxConcurrentRuns,
    projectUnits: MEMBER_LIMITS.dailyUnitLimit,
    accountUnits: limits.accountDailyUnits,
    accountRuns: limits.accountDailyRuns,
    keptDays,
  }),
  showcases: [
    {
      title: 'Robota Front Desk',
      text: 'People make an agent that answers for them from what they tell it, and share it by link. Every answer is a run on this platform, through the same API you get.',
      url: 'https://frontdesk.robota.io',
    },
    {
      title: 'Robota Assistant',
      text: 'People keep plans, get reminders, and ask for help that remembers their conversations. Every answer runs on this platform through its public API.',
      url: 'https://desk.robota.io',
    },
  ],
});

/** Without these the gateway refuses to serve, and the cron trigger does not sweep, rather than run half-configured. */
const REQUIRED = [
  'OPERATOR_TOKENS',
  'GATEWAY_TOKEN',
  'EXECUTOR_TOKEN',
  'DISPATCH_TOKEN',
  'MODELS',
  'SESSION_SECRET',
  'CONNECTION_KEYS',
] as const;

/** Names only: a value never reaches the log. */
function missingConfig(env: IEnv): string[] {
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) console.error(JSON.stringify({ signal: 'platform.config', missing }));
  return missing;
}

const list = (value: string | undefined): string[] =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

const first = (value: string | undefined): string => list(value)[0] ?? '';

const report = (error: unknown, context: string): void => {
  console.error(`${context} failed:`, error instanceof Error ? error.message : 'unknown error');
};

/** How long a finished run is kept, for the data host and for what the console says. */
const retentionDays = (env: IEnv): number =>
  count('RUN_RETENTION_DAYS', env.RUN_RETENTION_DAYS, 30);

/** One data host holds every record, so admission and limits stay serializable. */
const dataObject = (env: IEnv): DurableObjectStub<PlatformData> =>
  env.DATA.get(env.DATA.idFromName('primary'));

export class PlatformData extends DurableObject<IEnv> implements IRestorable {
  private readonly host: ReturnType<typeof createDurableObjectDataHost>;

  constructor(ctx: DurableObjectState, env: IEnv) {
    super(ctx, env);
    const limits = hostedLimits(env);
    const { assignment, sponsoredMonthlyUsdCents } = deploymentCapacity(env);
    this.host = createDurableObjectDataHost(ctx.storage, {
      directory: { lockConnectionKinds: true },
      gatewayTokens: list(env.GATEWAY_TOKEN),
      executorTokens: list(env.EXECUTOR_TOKEN),
      connectionKeys: env.CONNECTION_KEYS,
      // A Worker's fetch reaches only the public internet, so webhooks need no further guard here.
      webhookFetch: (input, init) => fetch(input, init),
      accounts: { signUp: signUpOpen(env) },
      admission: hostedAdmission(limits, assignment, () => ctx.storage.sql.databaseSize),
      resources: { ...hostedResources, supply: { ...supply, sponsoredMonthlyUsdCents } },
      memberCeilings: memberCeilings(limits, assignment),
      runRetentionDays: retentionDays(env),
      defer: (work) => ctx.waitUntil(work),
      report,
    });
    migrateMemberProjectDailyUnits(ctx.storage);
    migrateMemberProjectDailyUnitsToMillion(ctx.storage);
    if (env.ENVIRONMENT === 'production' && env.DELIVERY_PROJECT_ID) {
      try {
        const result = migrateDeliverySmokeDailyUnits(
          ctx.storage,
          env.ENVIRONMENT,
          env.DELIVERY_PROJECT_ID,
        );
        if (result === 'skipped')
          console.warn('Delivery project limit migration skipped: target is missing or ambiguous');
      } catch (error) {
        report(error, 'Delivery project limit migration');
      }
    }
  }

  override fetch(request: Request): Promise<Response> {
    return this.host.fetch(request);
  }

  /** Bytes the object's database uses, against the platform's per-object storage limit. */
  databaseSize(): number {
    return this.ctx.storage.sql.databaseSize;
  }

  restoreTo(to: string): Promise<string> {
    return restoreStorage(this.ctx.storage, to);
  }

  async restart(): Promise<void> {
    this.ctx.abort('Restarting as of an earlier time');
  }
}

/** Disposable browser profiles, no injected secrets and no outbound network. */
export class BrowserRenderer extends Container<IEnv> {
  override defaultPort = 8080;
  override sleepAfter = '60s';
  override enableInternet = false;
}

export class Executor extends Container<IEnv> {
  private readonly workerVersion: string;
  override defaultPort = 8080;
  // Longer than a segment may run (ten minutes), because a running segment's heartbeats go out through
  // the outbound handler and do not count as activity: an idle stop must never cut one short.
  override sleepAfter = '15m';

  constructor(ctx: ConstructorParameters<typeof Container<IEnv>>[0], env: IEnv) {
    super(ctx, env);
    this.workerVersion = env.CF_VERSION_METADATA.id;
    this.envVars = executorVariables(env);
  }

  // The container reads its values only when it starts, so the object keeps a digest of what it started
  // with (never the values) and the sweep restarts a container whose values have since changed.
  override async onStart(): Promise<void> {
    await this.ctx.storage.put(STARTED_WITH, await digest(this.envVars));
    await this.ctx.storage.delete(RESTARTING);
  }

  override async onStop(): Promise<void> {
    await this.ctx.storage.delete([STARTED_WITH, RESTARTING]);
  }

  /** Whether the running container started with this version's values. */
  async configState(): Promise<TExecutorConfig> {
    if (!this.ctx.container?.running) return 'stopped';
    if (await this.ctx.storage.get(RESTARTING)) return 'draining';
    const started = await this.ctx.storage.get<string>(STARTED_WITH);
    return started === (await digest(this.envVars)) ? 'fresh' : 'stale';
  }

  /** A newer Worker never mistakes an older object's view of its environment for an attestation. */
  async attestedConfigState(version: string): Promise<TExecutorConfig> {
    if (this.workerVersion !== version) return 'stale';
    return this.configState();
  }

  /** Signals the container to drain and exit; the next dispatch starts it with this version's values. */
  async restart(): Promise<void> {
    await this.ctx.storage.put(RESTARTING, true);
    await this.stop();
  }
}

const STARTED_WITH = 'executor.startedWith';
const RESTARTING = 'executor.restarting';

/** A draining executor refuses new dispatches until its segments end and it exits. */
type TExecutorConfig = 'fresh' | 'stale' | 'draining' | 'stopped';

function executorVariables(env: IEnv): Record<string, string> {
  const values: Record<string, string | undefined> = {
    ROBOTA_SERVER_ROLE: 'executor',
    ROBOTA_SERVER_DATA_URL: DATA_URL,
    ROBOTA_SERVER_DATA_TOKEN: first(env.EXECUTOR_TOKEN),
    ROBOTA_SERVER_DISPATCH_TOKENS: env.DISPATCH_TOKEN,
    ROBOTA_SERVER_MODELS: env.MODELS,
    ROBOTA_SERVER_PROVIDER_API_KEY: env.PROVIDER_API_KEY,
    ROBOTA_SERVER_PROVIDER: env.PROVIDER,
    ROBOTA_SERVER_PROVIDER_BASE_URL: env.PROVIDER_BASE_URL,
    ROBOTA_SERVER_PROVIDER_OPTIONS: env.PROVIDER_OPTIONS && JSON.stringify(env.PROVIDER_OPTIONS),
    ROBOTA_SERVER_WEB_SEARCH: env.WEB_SEARCH,
    ROBOTA_SERVER_PROJECT_WEB: env.PROJECT_WEB,
    ROBOTA_SERVER_BROWSER: env.BROWSER ? '1' : undefined,
    ROBOTA_SERVER_SEARXNG_URL: env.SEARXNG_URL,
    ROBOTA_SERVER_KMA_KEY: env.KMA_KEY,
    ROBOTA_SERVER_MET_NORWAY: env.MET_NORWAY,
    ROBOTA_SERVER_EXECUTOR: env.EXECUTOR_MODE,
    ROBOTA_SERVER_FIXTURE_DELAY_MS: env.FIXTURE_DELAY_MS,
  };
  // A value an environment does not set, such as the provider key on staging, is left out.
  return Object.fromEntries(
    Object.entries(values).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

async function digest(values: Record<string, string> | undefined): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(values ?? {}));
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** A public fingerprint cannot be used to guess a container's secret values. */
async function executorConfiguration(env: IEnv): Promise<string> {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    bytes.encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(
    await crypto.subtle.sign('HMAC', key, bytes.encode(JSON.stringify(executorVariables(env)))),
  );
}

/** The delivery waits for each running executor to have both the new Worker values and image. */
async function executorAttestation(env: IEnv): Promise<Response> {
  const version = env.CF_VERSION_METADATA.id;
  const states = await Promise.all(
    EXECUTORS.map(async (name) => {
      try {
        return await getContainer(env.EXECUTOR, name).attestedConfigState(version);
      } catch {
        // A Durable Object still running the earlier Worker does not have this method.
        return 'stale';
      }
    }),
  );
  return Response.json({
    version,
    configuration: await executorConfiguration(env),
    ready: states.every((state) => state === 'fresh' || state === 'stopped'),
  });
}

/**
 * Restarts one executor that started with values since changed, such as a rotated secret, and only while
 * none drains, so the others keep taking runs. Returns the one restarted.
 */
async function refreshExecutors(env: IEnv): Promise<string | undefined> {
  const executors = EXECUTORS.map((name) => getContainer(env.EXECUTOR, name));
  const states = await Promise.all(executors.map((executor) => executor.configState()));
  if (states.includes('draining')) return undefined;
  const stale = states.indexOf('stale');
  if (stale < 0) return undefined;
  await executors[stale]?.restart();
  return EXECUTORS[stale];
}

// Assigned, not declared as a static field: the base class registers handlers through a static setter,
// which a class field would shadow, leaving the container's requests to the data host unrouted.
Executor.outboundByHost = {
  [BROWSER_HOST]: (request: Request, env: IEnv) => {
    const binding = env.BROWSER;
    return toBrowser(
      request,
      list(env.EXECUTOR_TOKEN),
      binding ? (checked) => getContainer(binding, 'renderer-0').fetch(checked) : undefined,
    );
  },
  [DATA_HOST]: (request: Request, env: IEnv) => dataObject(env).fetch(request),
};

/** Strangers may sign up only where mail proves their address and attempts are counted. */
function signUpOpen(env: IEnv): boolean {
  if ((env.SIGN_UP ?? 'open') !== 'open') return false;
  const { EMAIL, MAIL_FROM, CONSOLE_HOST, ACCOUNT_LIMITER, MAIL_LIMITER } = env;
  const needed = { EMAIL, MAIL_FROM, CONSOLE_HOST, ACCOUNT_LIMITER, MAIL_LIMITER };
  const missing = Object.entries(needed)
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length > 0)
    console.error(JSON.stringify({ signal: 'platform.config', signUp: 'closed', missing }));
  return missing.length === 0;
}

/** Account mail goes out through the host's own binding, so no mail credential exists. */
function accountMail(env: IEnv): Pick<Parameters<typeof createGatewayHost>[0], 'accountMail'> {
  const { EMAIL: email, MAIL_FROM: from, CONSOLE_HOST: host } = env;
  if (!email || !from || !host) return {};
  return {
    accountMail: {
      publicUrl: `https://${host}`,
      mailer: {
        send: async (mail) => {
          try {
            await sendMail(email, { ...mail, from, senderName: CONSOLE_TITLE });
          } catch (error) {
            // The binding's own message can name the recipient; its code is what the log needs.
            throw new Error(String((error as { code?: unknown } | undefined)?.code ?? 'not sent'));
          }
        },
      },
    },
  };
}

/** What a stranger can call without a credential, where guessing and flooding would start. */
const MAILING = [MANAGEMENT_ROUTES.accountCreate, MANAGEMENT_ROUTES.accountRecover];
const ATTEMPTS = [
  ...MAILING,
  MANAGEMENT_ROUTES.sessionOpen,
  MANAGEMENT_ROUTES.accountConfirm,
  MANAGEMENT_ROUTES.accountReset,
];

/**
 * Counted per network and location, so it is approximate. What sends mail is also counted over everyone,
 * so many networks together cannot use the service to send without bound; the data host bounds it per
 * recipient.
 */
async function tooManyAttempts(request: Request, env: IEnv): Promise<boolean> {
  const { pathname } = new URL(request.url);
  const hits = (routes: typeof ATTEMPTS) =>
    routes.some((route) => matchRoute(route, request.method, pathname));
  if (!hits(ATTEMPTS)) return false;
  const key = networkOf(request.headers.get('cf-connecting-ip') ?? 'unknown');
  const within = async (limiter: RateLimit | undefined, by: string) =>
    !limiter || (await limiter.limit({ key: by })).success;
  return (
    !(await within(env.ACCOUNT_LIMITER, key)) ||
    (hits(MAILING) && !(await within(env.MAIL_LIMITER, 'everyone')))
  );
}

function gateway(env: IEnv, ctx: ExecutionContext, role: TRole) {
  const models = list(env.MODELS);
  const web = webOffer({
    webSearch: env.WEB_SEARCH,
    searxngUrl: env.SEARXNG_URL,
    projectWeb: env.PROJECT_WEB === '1',
    browserConfigured: !!env.BROWSER && env.EXECUTOR_MODE !== 'fixture',
  });
  return createGatewayHost({
    data: httpDataLink(DATA_URL, first(env.GATEWAY_TOKEN), fetchThrough(dataObject(env))),
    dispatcher: executorPool(first(env.DISPATCH_TOKEN), (name, request) =>
      getContainer(env.EXECUTOR, name).fetch(request),
    ),
    // The executor holds the credential; a run it cannot serve settles as `unavailable`.
    capabilities: [
      agentRunOffer(
        {
          models,
          defaultModel: models[0] ?? '',
          observation: env.EXECUTOR_MODE === 'fixture' || !!env.KMA_KEY,
          forecast: env.EXECUTOR_MODE === 'fixture' || !!env.KMA_KEY || env.MET_NORWAY === '1',
          ...web,
        },
        () => true,
      ),
      agentTurnOffer({ models, defaultModel: models[0] ?? '' }, () => true),
      mcpToolsOffer(() => true),
      mcpSignInOffer(() => true),
    ],
    // A Worker's fetch reaches only the public internet, so sign-in calls need no further guard here.
    connectionKinds: [
      createAgentProfileKind(web),
      createMcpConnectionKind({
        signIn: { fetch: (input, init) => fetch(input, init), clientName: CONSOLE_TITLE },
      }),
    ],
    operatorTokens: list(env.OPERATOR_TOKENS),
    sessionSecret: env.SESSION_SECRET,
    consoleTitle: CONSOLE_TITLE,
    consoleLinks: consoleLinks(hostedLimits(env), retentionDays(env)),
    ...(env.API_HOST ? { consoleApiUrl: `https://${env.API_HOST}` } : {}),
    // Machines get no console, no sign-in and so no account mail; people get no key-based run API.
    ...(role === 'api' ? { sessions: null, assets: null } : accountMail(env)),
    ...(role === 'console' ? { routes: { runs: false } } : {}),
    // The cron trigger sweeps, so requests never pay for recovery.
    sweepOnTraffic: false,
    defer: (work) => ctx.waitUntil(work),
    report,
  });
}

const refuse = (status: number, code: string, message: string): Promise<Response> =>
  Promise.resolve(Response.json({ error: { code, message } }, { status }));

/** Only the delivery project's key may start idle executors. Never forward its headers. */
async function checkCapacity(request: Request, env: IEnv, ctx: ExecutionContext) {
  if (!env.CAPACITY_CHECK_PROJECT) return refuse(404, 'not_found', 'Not found');
  const identity = await gateway(env, ctx, 'api').fetch(
    new Request(new URL('/v1/usage', request.url), {
      headers: { authorization: request.headers.get('authorization') ?? '' },
    }),
  );
  const usage = identity.ok ? ((await identity.json()) as { projectId?: string }) : undefined;
  if (usage?.projectId !== env.CAPACITY_CHECK_PROJECT)
    return refuse(403, 'forbidden', 'Delivery project required');
  const version = env.CF_VERSION_METADATA.id;
  try {
    const databaseBytes = await dataObject(env).databaseSize();
    if (!Number.isSafeInteger(databaseBytes) || databaseBytes <= 0)
      return refuse(503, 'internal', 'Database size unavailable');
    const executors = await Promise.all(
      RESERVED.map(async (name) => {
        const executor = getContainer(env.EXECUTOR, name);
        const before = await executor.attestedConfigState(version);
        if (before !== 'stopped' && before !== 'fresh') return undefined;
        const started = Date.now();
        const response = await executor.fetch(new Request('http://executor.internal/healthz'));
        if (!response.ok || (await response.json<{ ok?: boolean }>()).ok !== true) return undefined;
        const elapsedMs = Date.now() - started;
        const after = await executor.attestedConfigState(version);
        if (after !== 'fresh' || elapsedMs < 0) return undefined;
        return { name, before, after, elapsedMs };
      }),
    );
    if (executors.every(Boolean))
      return Response.json({ verified: executors.length, version, databaseBytes, executors });
  } catch {
    // An incomplete observation must not publish a partial readiness signal.
  }
  return refuse(503, 'internal', 'Reserved capacity unavailable');
}

async function answer(request: Request, env: IEnv, ctx: ExecutionContext): Promise<Response> {
  if (missingConfig(env).length > 0) return refuse(503, 'internal', 'The server is not configured');
  const role = roleOf(request, env);
  if (await tooManyAttempts(request, env))
    return refuse(429, 'quota_exceeded', 'Too many attempts; wait a minute and try again');
  if (!role) return refuse(404, 'not_found', 'Unknown host');
  if (
    role !== 'console' &&
    request.method === 'GET' &&
    new URL(request.url).pathname === '/readyz/executors'
  )
    return executorAttestation(env);
  if (
    role === 'api' &&
    request.method === 'POST' &&
    new URL(request.url).pathname === '/readyz/capacity'
  )
    return checkCapacity(request, env, ctx);
  if (role !== 'console' && new URL(request.url).pathname === RECOVERY_PATH)
    return recovery(request, env, ctx);
  return gateway(env, ctx, role).fetch(request);
}

const REFUSED: Partial<Record<DomainError['code'], number>> = {
  unauthenticated: 401,
  not_found: 404,
};

function recovery(request: Request, env: IEnv, ctx: ExecutionContext): Promise<Response> {
  return answerRecovery(request, {
    environment: env.ENVIRONMENT,
    operatorTokens: list(env.OPERATOR_TOKENS),
    data: dataObject(env),
    defer: (work) => ctx.waitUntil(work),
    log: (line) => console.log(JSON.stringify(line)),
  }).catch((error: unknown) => {
    if (!(error instanceof DomainError)) throw error;
    return refuse(REFUSED[error.code] ?? 400, error.code, error.message);
  });
}

/** A year, for this host only: what other hosts of the domain serve is not this Worker's to promise. */
const HTTPS_ONLY = 'max-age=31536000';

export default {
  fetch: async (request, env, ctx) => {
    const url = new URL(request.url);
    if (url.protocol === 'http:') {
      if (request.method !== 'GET' && request.method !== 'HEAD')
        return refuse(403, 'forbidden', 'Call this address over https');
      url.protocol = 'https:';
      return Response.redirect(url.toString(), 301);
    }
    // A HEAD asks what a GET would answer, without its body.
    const head = request.method === 'HEAD';
    const answered = await answer(
      head ? new Request(request, { method: 'GET' }) : request,
      env,
      ctx,
    );
    if (head) await answered.body?.cancel();
    const response = new Response(head ? null : answered.body, answered);
    response.headers.set('strict-transport-security', HTTPS_ONLY);
    return response;
  },
  scheduled: (controller, env, ctx) => {
    if (missingConfig(env).length > 0) return;
    // What the sweep recovered is the platform's health signal; a quiet minute logs nothing.
    ctx.waitUntil(
      gateway(env, ctx, 'all')
        .sweep()
        .then((swept) => {
          if (Object.values(swept).some((count) => count > 0))
            console.log(JSON.stringify({ signal: 'platform.sweep', ...swept }));
        })
        .catch((error: unknown) => report(error, 'recovery')),
    );
    ctx.waitUntil(
      refreshExecutors(env)
        .then((restarted) => {
          if (restarted)
            console.log(
              JSON.stringify({ signal: 'platform.executor', restarted, reason: 'config' }),
            );
        })
        .catch((error: unknown) => report(error, 'executor refresh')),
    );
    if (new Date(controller.scheduledTime).getUTCMinutes() === 0)
      ctx.waitUntil(
        dataObject(env)
          .databaseSize()
          .then((bytes) => console.log(JSON.stringify({ signal: 'platform.data', bytes })))
          .catch((error: unknown) => report(error, 'size')),
      );
  },
} satisfies ExportedHandler<IEnv>;
