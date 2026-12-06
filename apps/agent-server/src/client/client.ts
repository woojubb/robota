/**
 * A thin client over the public HTTP contract. It depends on the contract only, so the web console and
 * any other caller reach the server the same way.
 */
import {
  AGENT_TURN,
  ROUTES,
  TERMINAL_RUN_STATUSES,
  pathFor,
  type IAgentTurnRequest,
  type IAgentTurnResult,
  type ICapabilitiesView,
  type IIssuedKey,
  type IKeyView,
  type ILimits,
  type IProjectView,
  type IRoute,
  type IRunView,
  type IUsageView,
  type TErrorCode,
} from '../contracts/index.js';

export class ServerApiError extends Error {
  constructor(
    readonly code: TErrorCode | 'network',
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ServerApiError';
  }
}

export interface IServerClientOptions {
  baseUrl: string;
  /** An operator token for management calls, or a project API key for run calls. */
  token?: string;
  fetch?: typeof fetch;
}

export type TAgentTurnRun = IRunView<IAgentTurnResult>;

export class ServerClient {
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: IServerClientOptions) {
    this.doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  withToken(token: string): ServerClient {
    return new ServerClient({ ...this.options, token });
  }

  capabilities(): Promise<ICapabilitiesView> {
    return this.call(ROUTES.capabilities);
  }

  async listProjects(): Promise<IProjectView[]> {
    return (await this.call<{ projects: IProjectView[] }>(ROUTES.projectList)).projects;
  }
  createProject(name: string, limits?: Partial<ILimits>): Promise<IProjectView> {
    return this.call(ROUTES.projectCreate, {}, { name, ...(limits ? { limits } : {}) });
  }
  getProject(projectId: string): Promise<IProjectView> {
    return this.call(ROUTES.projectGet, { projectId });
  }
  updateLimits(projectId: string, limits: Partial<ILimits>): Promise<IProjectView> {
    return this.call(ROUTES.projectSetLimits, { projectId }, limits);
  }
  suspendProject(projectId: string): Promise<IProjectView> {
    return this.call(ROUTES.projectSuspend, { projectId });
  }
  resumeProject(projectId: string): Promise<IProjectView> {
    return this.call(ROUTES.projectResume, { projectId });
  }
  issueKey(projectId: string, label: string): Promise<IIssuedKey> {
    return this.call(ROUTES.keyIssue, { projectId }, { label });
  }
  async listKeys(projectId: string): Promise<IKeyView[]> {
    return (await this.call<{ keys: IKeyView[] }>(ROUTES.keyList, { projectId })).keys;
  }
  revokeKey(projectId: string, keyId: string): Promise<IKeyView> {
    return this.call(ROUTES.keyRevoke, { projectId, keyId });
  }
  projectUsage(projectId: string): Promise<IUsageView> {
    return this.call(ROUTES.projectUsage, { projectId });
  }
  async listRuns(projectId: string): Promise<IRunView[]> {
    return (await this.call<{ runs: IRunView[] }>(ROUTES.projectRuns, { projectId })).runs;
  }

  usage(): Promise<IUsageView> {
    return this.call(ROUTES.usage);
  }
  /** Idempotent: repeating the call with the same id and body returns the original run. */
  putRun(runId: string, body: IAgentTurnRequest): Promise<TAgentTurnRun> {
    return this.call(ROUTES.runPut, { runId }, body);
  }
  getRun(runId: string, waitSeconds = 0): Promise<TAgentTurnRun> {
    return this.call(
      ROUTES.runGet,
      { runId },
      undefined,
      waitSeconds > 0 ? `?wait=${waitSeconds}` : '',
    );
  }
  cancelRun(runId: string): Promise<TAgentTurnRun> {
    return this.call(ROUTES.runCancel, { runId });
  }

  /** Submit a run and wait until it settles, observing the original run on every retry. */
  async runToCompletion(
    runId: string,
    body: IAgentTurnRequest,
    options: { timeoutMs?: number } = {},
  ): Promise<TAgentTurnRun> {
    const deadline = Date.now() + (options.timeoutMs ?? 120_000);
    let run = await this.putRun(runId, body);
    while (!TERMINAL_RUN_STATUSES.includes(run.status)) {
      if (Date.now() > deadline)
        throw new ServerApiError('network', 0, 'Timed out waiting for the run');
      run = await this.getRun(runId, 20);
    }
    return run;
  }

  private async call<T>(
    route: IRoute,
    params: Record<string, string> = {},
    body?: unknown,
    query = '',
  ): Promise<T> {
    let response: Response;
    try {
      response = await this.doFetch(new URL(pathFor(route, params) + query, this.options.baseUrl), {
        method: route.method,
        headers: {
          ...(this.options.token ? { authorization: `Bearer ${this.options.token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ServerApiError('network', 0, 'Could not reach the server');
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const error = (parsed as { error?: { code?: TErrorCode; message?: string } } | undefined)
        ?.error;
      throw new ServerApiError(
        error?.code ?? 'internal',
        response.status,
        error?.message ?? 'Request failed',
      );
    }
    return parsed as T;
  }
}

export { AGENT_TURN };
