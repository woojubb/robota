import { routeAuthorizer } from '../../application/authenticator.js';
import type { CapabilityRegistry } from '../../application/capabilities/registry.js';
import type {
  IAuthenticator,
  IAuthorizer,
  ISessions,
  TPrincipal,
  TReportError,
} from '../../application/ports.js';
import type { RunService } from '../../application/run-service.js';
import type { IDirectory, IRunEvents, IRunIntake } from '../../application/services.js';
import type { ISweeper } from '../../application/sweeper.js';
import {
  CONTRACT_VERSION,
  ID_PATTERN,
  MANAGEMENT_ROUTES,
  RUN_ROUTES,
  SYSTEM_ROUTES,
  matchRoute,
  type ICapabilitiesView,
  type IEventPage,
  type IRoute,
  type IRunPage,
  type TRouteName,
} from '../../contracts/index.js';
import {
  parseOpenSession,
  parseCreateProject,
  parseIssueKey,
  parseLimits,
  parseSubmitRun,
} from '../../contracts/schemas.js';
import { readJson } from '../../kernel/body.js';
import { DomainError } from '../../kernel/errors.js';
import type { TAssets } from './assets.js';
import { failure, failureFrom, json, MAX_BODY_BYTES } from './http.js';
import {
  capabilityView,
  issuedKeyView,
  keyView,
  projectView,
  runView,
  usageView,
} from './views.js';

export interface IGatewayDeps {
  directory: IDirectory;
  intake: IRunIntake;
  events: IRunEvents;
  runs: RunService;
  capabilities: CapabilityRegistry;
  authenticator: IAuthenticator;
  /** Defaults to each route's required principal, with a project limited to its own project. */
  authorizer?: IAuthorizer;
  /**
   * Browser sign-in; without it the session routes say sign-in is not offered. The authenticator must
   * accept the session it opens (the default `KeyAuthenticator` does both).
   */
  sessions?: ISessions;
  /** Run traffic triggers a rate-limited recovery sweep, for deployments without a timer. */
  sweeper?: ISweeper;
  /** Resolves when the data behind the gateway answers; without it readiness equals liveness. */
  ready?: () => Promise<void>;
  assets?: TAssets;
  report?: TReportError;
  /** A prefix the gateway is mounted under, such as `/platform`. */
  basePath?: string;
  /** Route groups to serve; both by default. A deployment can expose management on another host. */
  routes?: { management?: boolean; runs?: boolean };
  maxBodyBytes?: number;
}

interface IContext {
  req: Request;
  url: URL;
  params: Record<string, string>;
  principal: TPrincipal;
}
type THandler = (ctx: IContext) => Promise<Response> | Response;

const WAIT_MAX_SECONDS = 25;
const PAGE = 25;

/** The public HTTP surface: it parses, authorizes and renders; every rule lives in the services it calls. */
export function createGateway(deps: IGatewayDeps): (req: Request) => Promise<Response> {
  const authorizer = deps.authorizer ?? routeAuthorizer;
  const basePath = (deps.basePath ?? '').replace(/\/$/, '');
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_BODY_BYTES;
  const body = (ctx: IContext) => readJson(ctx.req, maxBodyBytes);
  const id = (ctx: IContext, name: string): string => {
    const value = ctx.params[name] ?? '';
    if (!ID_PATTERN.test(value)) throw new DomainError('not_found', 'Not found');
    return value;
  };
  const project = (ctx: IContext) => {
    if (ctx.principal.kind !== 'project')
      throw new DomainError('forbidden', 'This route is for project keys');
    return ctx.principal.project;
  };
  const number = (url: URL, name: string, fallback: number): number => {
    const value = Number(url.searchParams.get(name) ?? fallback);
    return Number.isFinite(value) ? value : fallback;
  };

  const waitMs = (ctx: IContext): number =>
    Math.min(Math.max(0, number(ctx.url, 'wait', 0)), WAIT_MAX_SECONDS) * 1000;

  const system: Record<keyof typeof SYSTEM_ROUTES, THandler> = {
    health: () => json(200, { ok: true }),
    ready: async () => {
      await deps.ready?.();
      return json(200, {
        ok: true,
        capabilities: Object.fromEntries(
          deps.capabilities.list().map((o) => [o.capability.id, o.isAvailable()]),
        ),
      });
    },
    capabilities: () => {
      const view: ICapabilitiesView = {
        contract: CONTRACT_VERSION,
        capabilities: deps.capabilities.list().map(capabilityView),
      };
      return json(200, view);
    },
  };

  const sessionCookie = (ctx: IContext, value: string, maxAge: number): string => {
    const sessions = deps.sessions;
    if (!sessions) throw new DomainError('not_found', 'Sign-in is not offered here');
    // Behind a proxy that ends TLS the gateway sees http, but the browser's own origin still says https.
    const https =
      ctx.url.protocol === 'https:' ||
      ctx.req.headers.get('x-forwarded-proto') === 'https' ||
      (ctx.req.headers.get('origin') ?? '').startsWith('https://');
    const secure = https ? '; Secure' : '';
    return `${sessions.cookieName}=${value}; Path=${basePath || '/'}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
  };
  const withCookie = (response: Response, setCookie: string): Response => {
    response.headers.append('set-cookie', setCookie);
    return response;
  };
  const sessionView = (principal: TPrincipal) => ({
    signedIn: principal.kind !== 'anonymous',
    principal: principal.kind,
    signIn: deps.sessions !== undefined,
  });

  const management: Record<keyof typeof MANAGEMENT_ROUTES, THandler> = {
    sessionGet: (ctx) => json(200, sessionView(ctx.principal)),
    sessionOpen: async (ctx) => {
      if (!deps.sessions) throw new DomainError('not_found', 'Sign-in is not offered here');
      const value = await deps.sessions.open(parseOpenSession(await body(ctx)).token);
      if (!value) throw new DomainError('unauthenticated', 'Invalid operator token');
      return withCookie(
        json(200, sessionView({ kind: 'operator', subject: 'operator', claims: {} })),
        sessionCookie(ctx, value, deps.sessions.maxAgeSeconds),
      );
    },
    sessionClose: (ctx) => {
      const signedOut = json(200, sessionView({ kind: 'anonymous' }));
      return deps.sessions ? withCookie(signedOut, sessionCookie(ctx, '', 0)) : signedOut;
    },
    projectList: async (ctx) => {
      const visible = await authorizer.visibleProjects?.(ctx.principal);
      const projects = (await deps.directory.listProjects()).filter(
        (p) => !visible || visible.includes(p.id),
      );
      return json(200, { projects: projects.map(projectView) });
    },
    projectCreate: async (ctx) => {
      const input = parseCreateProject(await body(ctx));
      return json(201, projectView(await deps.directory.createProject(input.name, input.limits)));
    },
    projectGet: async (ctx) =>
      json(200, projectView(await deps.directory.getProject(id(ctx, 'projectId')))),
    projectSetLimits: async (ctx) =>
      json(
        200,
        projectView(
          await deps.directory.setLimits(id(ctx, 'projectId'), parseLimits(await body(ctx))),
        ),
      ),
    projectSuspend: async (ctx) =>
      json(200, projectView(await deps.directory.setStatus(id(ctx, 'projectId'), 'suspended'))),
    projectResume: async (ctx) =>
      json(200, projectView(await deps.directory.setStatus(id(ctx, 'projectId'), 'active'))),
    keyIssue: async (ctx) => {
      const { key, secret } = await deps.directory.issueKey(
        id(ctx, 'projectId'),
        parseIssueKey(await body(ctx)).label,
      );
      return json(201, issuedKeyView(key, secret));
    },
    keyList: async (ctx) =>
      json(200, { keys: (await deps.directory.listKeys(id(ctx, 'projectId'))).map(keyView) }),
    keyRevoke: async (ctx) =>
      json(200, keyView(await deps.directory.revokeKey(id(ctx, 'projectId'), id(ctx, 'keyId')))),
    projectUsage: async (ctx) => {
      const found = await deps.directory.getProject(id(ctx, 'projectId'));
      return json(200, usageView(found, await deps.intake.usage(found.id)));
    },
    projectRuns: async (ctx) => {
      const found = await deps.directory.getProject(id(ctx, 'projectId'));
      const before = ctx.url.searchParams.get('before');
      const page = await deps.intake.list(found.id, {
        limit: number(ctx.url, 'limit', PAGE),
        ...(before ? { before } : {}),
      });
      const view: IRunPage = {
        runs: page.runs.map(runView),
        ...(page.next ? { next: page.next } : {}),
      };
      return json(200, view);
    },
    projectRunPut: async (ctx) => {
      deps.sweeper?.sweepIfDue();
      const found = await deps.directory.getProject(id(ctx, 'projectId'));
      const { run, created } = await deps.runs.submit(
        found,
        ctx.params.runId ?? '',
        parseSubmitRun(await body(ctx)),
      );
      return json(created ? 202 : 200, runView(run));
    },
    projectRunGet: async (ctx) => {
      deps.sweeper?.sweepIfDue();
      const found = await deps.directory.getProject(id(ctx, 'projectId'));
      return json(
        200,
        runView(await deps.runs.observe(found.id, ctx.params.runId ?? '', waitMs(ctx))),
      );
    },
    eventList: async (ctx) => {
      const page: IEventPage = await deps.events.readEvents(
        number(ctx.url, 'after', 0),
        number(ctx.url, 'limit', 100),
      );
      const visible = await authorizer.visibleProjects?.(ctx.principal);
      // `next` still advances past events this principal does not see, so its export never stalls.
      return json(
        200,
        visible
          ? { ...page, events: page.events.filter((e) => visible.includes(e.projectId)) }
          : page,
      );
    },
  };

  const runs: Record<keyof typeof RUN_ROUTES, THandler> = {
    usage: async (ctx) => {
      const own = project(ctx);
      return json(200, usageView(own, await deps.intake.usage(own.id)));
    },
    runPut: async (ctx) => {
      deps.sweeper?.sweepIfDue();
      const { run, created } = await deps.runs.submit(
        project(ctx),
        ctx.params.runId ?? '',
        parseSubmitRun(await body(ctx)),
      );
      return json(created ? 202 : 200, runView(run));
    },
    runGet: async (ctx) => {
      deps.sweeper?.sweepIfDue();
      return json(
        200,
        runView(await deps.runs.observe(project(ctx).id, ctx.params.runId ?? '', waitMs(ctx))),
      );
    },
    runCancel: async (ctx) =>
      json(200, runView(await deps.runs.cancel(project(ctx).id, ctx.params.runId ?? ''))),
  };

  const table: [TRouteName, IRoute, THandler][] = [
    ...entries(SYSTEM_ROUTES, system),
    ...(deps.routes?.management === false ? [] : entries(MANAGEMENT_ROUTES, management)),
    ...(deps.routes?.runs === false ? [] : entries(RUN_ROUTES, runs)),
  ];
  return async (req: Request): Promise<Response> => {
    try {
      const url = new URL(req.url);
      if (basePath && !url.pathname.startsWith(basePath))
        return failure('not_found', 'Unknown route');
      const path = url.pathname.slice(basePath.length) || '/';
      if (req.method === 'GET' && deps.assets) {
        const asset = await deps.assets(path);
        if (asset) return asset;
      }
      for (const [name, route, handler] of table) {
        const params = matchRoute(route, req.method, path);
        if (!params) continue;
        const principal = await deps.authenticator.authenticate(req);
        const projectId =
          params.projectId ?? (principal.kind === 'project' ? principal.project.id : undefined);
        await authorizer.authorize(principal, {
          route: name,
          auth: route.auth,
          ...(projectId ? { projectId } : {}),
        });
        return await handler({ req, url, params, principal });
      }
      return failure('not_found', 'Unknown route');
    } catch (error) {
      return failureFrom(error, (cause) => deps.report?.(cause, 'gateway'));
    }
  };
}

function entries<K extends string>(
  routes: Record<K, IRoute>,
  handlers: Record<K, THandler>,
): [TRouteName, IRoute, THandler][] {
  return (Object.keys(routes) as K[]).map((name) => [
    name as unknown as TRouteName,
    routes[name],
    handlers[name],
  ]);
}
