/**
 * A thin client over the public HTTP contract. It depends on the contract only, so the web console
 * and any other caller reach the server the same way.
 */
import {
  ROUTES,
  TERMINAL_RUN_STATUSES,
  type ICapabilities,
  type ICreateRunBody,
  type IIssuedKey,
  type IKeyView,
  type ILimits,
  type IProjectView,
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

export class ServerClient {
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: IServerClientOptions) {
    this.doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  withToken(token: string): ServerClient {
    return new ServerClient({ ...this.options, token });
  }

  capabilities(): Promise<ICapabilities> {
    return this.call('GET', ROUTES.capabilities);
  }

  async listProjects(): Promise<IProjectView[]> {
    return (await this.call<{ projects: IProjectView[] }>('GET', ROUTES.projects)).projects;
  }
  createProject(name: string, limits?: Partial<ILimits>): Promise<IProjectView> {
    return this.call('POST', ROUTES.projects, { name, ...(limits ? { limits } : {}) });
  }
  getProject(id: string): Promise<IProjectView> {
    return this.call('GET', ROUTES.project(id));
  }
  updateLimits(id: string, limits: Partial<ILimits>): Promise<IProjectView> {
    return this.call('PUT', ROUTES.projectLimits(id), limits);
  }
  suspendProject(id: string): Promise<IProjectView> {
    return this.call('POST', `${ROUTES.project(id)}/suspend`);
  }
  resumeProject(id: string): Promise<IProjectView> {
    return this.call('POST', `${ROUTES.project(id)}/resume`);
  }
  issueKey(projectId: string, label: string): Promise<IIssuedKey> {
    return this.call('POST', ROUTES.projectKeys(projectId), { label });
  }
  async listKeys(projectId: string): Promise<IKeyView[]> {
    return (await this.call<{ keys: IKeyView[] }>('GET', ROUTES.projectKeys(projectId))).keys;
  }
  revokeKey(projectId: string, keyId: string): Promise<IKeyView> {
    return this.call('DELETE', ROUTES.projectKey(projectId, keyId));
  }
  projectUsage(projectId: string): Promise<IUsageView> {
    return this.call('GET', ROUTES.projectUsage(projectId));
  }
  async listRuns(projectId: string): Promise<IRunView[]> {
    return (await this.call<{ runs: IRunView[] }>('GET', ROUTES.projectRuns(projectId))).runs;
  }

  usage(): Promise<IUsageView> {
    return this.call('GET', ROUTES.usage);
  }
  /** Idempotent: repeating the call with the same id and body returns the original run. */
  putRun(runId: string, body: ICreateRunBody): Promise<IRunView> {
    return this.call('PUT', ROUTES.run(runId), body);
  }
  getRun(runId: string, waitSeconds = 0): Promise<IRunView> {
    const query = waitSeconds > 0 ? `?wait=${waitSeconds}` : '';
    return this.call('GET', ROUTES.run(runId) + query);
  }
  cancelRun(runId: string): Promise<IRunView> {
    return this.call('POST', ROUTES.runCancel(runId));
  }

  /** Submit a run and wait until it settles, observing the original run on every retry. */
  async runToCompletion(
    runId: string,
    body: ICreateRunBody,
    options: { timeoutMs?: number } = {},
  ): Promise<IRunView> {
    const deadline = Date.now() + (options.timeoutMs ?? 120_000);
    let run = await this.putRun(runId, body);
    while (!TERMINAL_RUN_STATUSES.includes(run.status)) {
      if (Date.now() > deadline)
        throw new ServerApiError('network', 0, 'Timed out waiting for the run');
      run = await this.getRun(runId, 20);
    }
    return run;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.doFetch(new URL(path, this.options.baseUrl), {
        method,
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
