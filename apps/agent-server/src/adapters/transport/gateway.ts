import type { Authenticator } from '../../application/authenticator.js';
import { type TPrincipal } from '../../application/authenticator.js';
import type { CapabilityRegistry } from '../../application/capabilities/registry.js';
import type { IDirectory, IRunIntake, IRunRecovery } from '../../application/faces.js';
import type { IRunDispatcher } from '../../application/ports.js';
import {
  AGENT_TURN,
  CONTRACT_VERSION,
  KEY_ID_PATTERN,
  PROJECT_ID_PATTERN,
  ROUTES,
  RUN_ID_PATTERN,
  TERMINAL_RUN_STATUSES,
  matchRoute,
  type ICapabilitiesView,
  type IRoute,
  type TRouteName,
} from '../../contracts/index.js';
import {
  createProjectBodySchema,
  issueKeyBodySchema,
  updateLimitsBodySchema,
} from '../../contracts/schemas.js';
import { DomainError } from '../../kernel/errors.js';
import { sha256Hex, stableStringify } from '../../kernel/ids.js';
import { CONSOLE_FILES, consoleResponse, type TAssets } from './assets.js';
import { failure, failureFrom, json, readJson } from './http.js';
import { issuedKeyView, keyView, projectView, runView, usageView } from './views.js';

export interface IGatewayDeps {
  directory: IDirectory;
  intake: IRunIntake;
  recovery: IRunRecovery;
  dispatcher: IRunDispatcher;
  authenticator: Authenticator;
  capabilities: CapabilityRegistry;
  /** Whether the executor behind a capability can run now (its credential is configured). */
  available(capabilityId: string): boolean;
  /** Resolves when the data behind the gateway answers. */
  ready(): Promise<void>;
  assets?: TAssets;
  /** Minimum time between recovery sweeps that traffic triggers. */
  sweepEveryMs?: number;
}

interface IContext {
  req: Request;
  url: URL;
  params: Record<string, string>;
  principal: TPrincipal;
}
type THandler = (ctx: IContext) => Promise<Response> | Response;

const WAIT_MAX_SECONDS = 25;

export interface IGateway {
  fetch(req: Request): Promise<Response>;
  /** Dispatch lost runs again and settle abandoned ones; called by a timer and, rate-limited, by traffic. */
  sweep(): Promise<void>;
}

export function createGateway(deps: IGatewayDeps): IGateway {
  const sweepEveryMs = deps.sweepEveryMs ?? 30_000;
  let lastSweep = 0;

  const sweep = async (): Promise<void> => {
    const { redispatch } = await deps.recovery.recover(50);
    for (const ref of redispatch) deps.dispatcher.dispatch(ref);
  };
  const sweepIfDue = (): void => {
    if (Date.now() - lastSweep < sweepEveryMs) return;
    lastSweep = Date.now();
    void sweep().catch(() => undefined);
  };

  const projectId = ({ params }: IContext): string => {
    const id = params.projectId ?? '';
    if (!PROJECT_ID_PATTERN.test(id)) throw new DomainError('not_found', 'Project not found');
    return id;
  };
  const runId = ({ params }: IContext): string => {
    const id = params.runId ?? '';
    if (!RUN_ID_PATTERN.test(id)) throw new DomainError('invalid_request', 'Invalid run id');
    return id;
  };
  const caller = ({ principal }: IContext) => {
    if (principal.kind !== 'project') throw new DomainError('unauthenticated', 'API key required');
    return principal;
  };

  const handlers: Record<TRouteName, THandler> = {
    health: () => json(200, { ok: true }),
    ready: async () => {
      await deps.ready();
      return json(200, {
        ok: true,
        capabilities: Object.fromEntries(
          deps.capabilities.list().map((c) => [c.id, deps.available(c.id)]),
        ),
      });
    },
    capabilities: () => {
      const view: ICapabilitiesView = {
        contract: CONTRACT_VERSION,
        capabilities: deps.capabilities.list().map((c) => ({ id: c.id, ...c.describe() })),
      };
      return json(200, view);
    },

    projectList: async () =>
      json(200, { projects: (await deps.directory.listProjects()).map(projectView) }),
    projectCreate: async ({ req }) => {
      const body = createProjectBodySchema.safeParse(await readJson(req));
      if (!body.success)
        throw new DomainError('invalid_request', body.error.issues[0]?.message ?? 'invalid');
      return json(
        201,
        projectView(await deps.directory.createProject(body.data.name, body.data.limits)),
      );
    },
    projectGet: async (ctx) =>
      json(200, projectView(await deps.directory.getProject(projectId(ctx)))),
    projectSetLimits: async (ctx) => {
      const body = updateLimitsBodySchema.safeParse(await readJson(ctx.req));
      if (!body.success)
        throw new DomainError('invalid_request', body.error.issues[0]?.message ?? 'invalid');
      return json(200, projectView(await deps.directory.setLimits(projectId(ctx), body.data)));
    },
    projectSuspend: async (ctx) =>
      json(200, projectView(await deps.directory.setStatus(projectId(ctx), 'suspended'))),
    projectResume: async (ctx) =>
      json(200, projectView(await deps.directory.setStatus(projectId(ctx), 'active'))),
    keyIssue: async (ctx) => {
      const body = issueKeyBodySchema.safeParse(await readJson(ctx.req));
      if (!body.success)
        throw new DomainError('invalid_request', body.error.issues[0]?.message ?? 'invalid');
      const { key, secret } = await deps.directory.issueKey(projectId(ctx), body.data.label);
      return json(201, issuedKeyView(key, secret));
    },
    keyList: async (ctx) =>
      json(200, { keys: (await deps.directory.listKeys(projectId(ctx))).map(keyView) }),
    keyRevoke: async (ctx) => {
      const keyId = ctx.params.keyId ?? '';
      if (!KEY_ID_PATTERN.test(keyId)) throw new DomainError('not_found', 'Key not found');
      return json(200, keyView(await deps.directory.revokeKey(projectId(ctx), keyId)));
    },
    projectUsage: async (ctx) => {
      const project = await deps.directory.getProject(projectId(ctx));
      return json(200, usageView(project, await deps.intake.usage(project.id)));
    },
    projectRuns: async (ctx) => {
      const project = await deps.directory.getProject(projectId(ctx));
      return json(200, { runs: (await deps.intake.list(project.id, 25)).map(runView) });
    },

    usage: async (ctx) => {
      const { project } = caller(ctx);
      return json(200, usageView(project, await deps.intake.usage(project.id)));
    },
    runPut: async (ctx) => {
      const { project } = caller(ctx);
      const id = runId(ctx);
      const capability = deps.capabilities.require(AGENT_TURN);
      if (!deps.available(capability.id)) {
        throw new DomainError('provider_unavailable', 'No provider is configured on this server');
      }
      const request = capability.normalize(await readJson(ctx.req));
      const { run, created } = await deps.intake.admit({
        projectId: project.id,
        runId: id,
        capability: capability.id,
        request,
        requestDigest: sha256Hex(stableStringify([capability.id, request])),
      });
      if (created) deps.dispatcher.dispatch({ projectId: project.id, runId: id });
      sweepIfDue();
      return json(created ? 202 : 200, runView(run));
    },
    runGet: async (ctx) => {
      const { project } = caller(ctx);
      const id = runId(ctx);
      sweepIfDue();
      const waitSeconds = Math.min(
        Number(ctx.url.searchParams.get('wait') ?? 0) || 0,
        WAIT_MAX_SECONDS,
      );
      const deadline = Date.now() + waitSeconds * 1000;
      for (;;) {
        const run = await deps.intake.get(project.id, id);
        if (!run) throw new DomainError('not_found', 'Run not found');
        if (TERMINAL_RUN_STATUSES.includes(run.status) || Date.now() >= deadline)
          return json(200, runView(run));
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    },
    runCancel: async (ctx) => {
      const { project } = caller(ctx);
      const run = await deps.intake.cancel(project.id, runId(ctx));
      if (!run) throw new DomainError('not_found', 'Run not found');
      return json(200, runView(run));
    },
  };

  const routes = Object.entries(ROUTES) as [TRouteName, IRoute][];

  return {
    sweep,
    async fetch(req: Request): Promise<Response> {
      try {
        const url = new URL(req.url);
        if (req.method === 'GET' && deps.assets && CONSOLE_FILES[url.pathname]) {
          const asset = await deps.assets(url.pathname);
          if (asset) return asset;
          return failure('not_found', 'The console is not part of this build');
        }
        for (const [name, route] of routes) {
          const params = matchRoute(route, req.method, url.pathname);
          if (!params) continue;
          const principal = await deps.authenticator.authenticate(
            req.headers.get('authorization'),
            route.auth,
          );
          return await handlers[name]({ req, url, params, principal });
        }
        return failure('not_found', 'Unknown route');
      } catch (error) {
        return failureFrom(error);
      }
    },
  };
}

export { consoleResponse };
