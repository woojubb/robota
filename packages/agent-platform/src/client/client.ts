/**
 * A thin client over the public HTTP contract. It depends on the contract only, so the web console and
 * any other caller reach the server the same way.
 */
import {
  ROUTES,
  TERMINAL_RUN_STATUSES,
  pathFor,
  type IAnswerRunBody,
  type IConnectionView,
  type IErrorBody,
  type IPutConnectionBody,
  type IPutWebhookBody,
  type IPutWebhookResult,
  type IWebhookView,
  type ISubmitRunBody,
  type IAccountStanding,
  type IAccountView,
  type TAccountRole,
  type ICapabilitiesView,
  type IEventPage,
  type IRunDeletionView,
  type IRetireRunBody,
  type IRetireRunView,
  type IRunPage,
  type IIssuedKey,
  type IKeyView,
  type ILimits,
  type IProjectView,
  type IRoute,
  type IRunView,
  type ISessionView,
  type IUsageView,
  type TErrorCode,
} from '../contracts/index.js';

export class PlatformApiError extends Error {
  /** Which limit refused a run or an answer. */
  readonly reason?: string;
  /** When that limit starts over, for one of the day; without it the same call may pass shortly. */
  readonly resetsAt?: string;

  constructor(
    readonly code: TErrorCode | 'network',
    readonly status: number,
    message: string,
    detail: Pick<IErrorBody['error'], 'reason' | 'resetsAt'> = {},
  ) {
    super(message);
    this.name = 'PlatformApiError';
    if (detail.reason !== undefined) this.reason = detail.reason;
    if (detail.resetsAt !== undefined) this.resetsAt = detail.resetsAt;
  }
}

export interface IPlatformClientOptions {
  baseUrl: string;
  /** An operator credential for management calls, or a project API key for run calls. */
  token?: string;
  fetch?: typeof fetch;
}

export class PlatformClient {
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: IPlatformClientOptions) {
    this.doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  }

  withToken(token: string): PlatformClient {
    return new PlatformClient({ ...this.options, token });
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
  async listConnections(projectId: string): Promise<IConnectionView[]> {
    return (
      await this.call<{ connections: IConnectionView[] }>(ROUTES.connectionList, { projectId })
    ).connections;
  }
  /** Create or replace a connection; without `secrets`, the stored ones are kept. */
  putConnection(
    projectId: string,
    name: string,
    body: IPutConnectionBody,
  ): Promise<IConnectionView> {
    return this.call(ROUTES.connectionPut, { projectId, name }, body);
  }
  async deleteConnection(projectId: string, name: string): Promise<void> {
    await this.call(ROUTES.connectionDelete, { projectId, name });
  }
  /** Where to send the person to sign a connection in; the browser comes back to the console. */
  signInConnection(projectId: string, name: string): Promise<{ url: string }> {
    return this.call(ROUTES.connectionSignIn, { projectId, name }, {});
  }
  getWebhook(projectId: string): Promise<IWebhookView> {
    return this.call(ROUTES.webhookGet, { projectId });
  }
  putWebhook(projectId: string, body: IPutWebhookBody): Promise<IPutWebhookResult> {
    return this.call(ROUTES.webhookPut, { projectId }, body);
  }
  async deleteWebhook(projectId: string): Promise<void> {
    await this.call(ROUTES.webhookDelete, { projectId });
  }
  projectUsage(projectId: string): Promise<IUsageView> {
    return this.call(ROUTES.projectUsage, { projectId });
  }
  listRuns(
    projectId: string,
    options: { before?: string; limit?: number } = {},
  ): Promise<IRunPage> {
    const query = new URLSearchParams();
    if (options.before) query.set('before', options.before);
    if (options.limit) query.set('limit', String(options.limit));
    return this.call(ROUTES.projectRuns, { projectId }, undefined, query.size ? `?${query}` : '');
  }
  /** Read the run event log in order; pass the returned `next` as `after` to continue. */
  events(after = 0, limit = 100): Promise<IEventPage> {
    return this.call(ROUTES.eventList, {}, undefined, `?after=${after}&limit=${limit}`);
  }

  /** Who the session cookie or token signs in as; in a browser the cookie travels by itself. */
  session(): Promise<ISessionView> {
    return this.call(ROUTES.sessionGet);
  }
  /** Sign in with an email and password; a browser keeps the session cookie. */
  openSession(email: string, password: string): Promise<ISessionView> {
    return this.call(ROUTES.sessionOpen, {}, { email, password });
  }
  /**
   * Create an account and sign in as it. Where mail proves the address (`recovery` in the session
   * view), pass only the address: the password is chosen from the mailed link.
   */
  signUp(email: string, password?: string): Promise<ISessionView> {
    return this.call(
      ROUTES.accountCreate,
      {},
      password === undefined ? { email } : { email, password },
    );
  }
  /** An operator creates an account for someone, even with sign-up closed; no session is opened. */
  createAccount(email: string, password: string): Promise<IAccountView> {
    return this.call(ROUTES.accountCreate, {}, { email, password });
  }
  account(): Promise<IAccountView> {
    return this.call(ROUTES.accountGet);
  }
  /** Ends every other session of the account; this one continues. */
  changePassword(current: string, next: string): Promise<ISessionView> {
    return this.call(ROUTES.accountPassword, {}, { current, next });
  }
  async listAccounts(): Promise<IAccountView[]> {
    return (await this.call<{ accounts: IAccountView[] }>(ROUTES.accountList)).accounts;
  }
  setAccountRole(accountId: string, role: TAccountRole): Promise<IAccountView> {
    return this.call(ROUTES.accountSetRole, { accountId }, { role });
  }
  /** Finish an account with the password chosen from a confirmation link, and sign in. */
  confirmAccount(token: string, password: string): Promise<ISessionView> {
    return this.call(ROUTES.accountConfirm, {}, { token, password });
  }
  /** Ask for a password reset link; the answer is the same whether or not the address has an account. */
  recoverAccount(email: string): Promise<{ sent: true }> {
    return this.call(ROUTES.accountRecover, {}, { email });
  }
  /** Choose a new password with a reset link, and sign in. */
  resetPassword(token: string, password: string): Promise<ISessionView> {
    return this.call(ROUTES.accountReset, {}, { token, password });
  }
  /** Delete the signed-in account and its projects; needs the password. */
  deleteAccount(password: string): Promise<ISessionView> {
    return this.call(ROUTES.accountDelete, {}, { password });
  }
  /** An operator deletes an account and its projects. */
  removeAccount(accountId: string): Promise<{ removed: true }> {
    return this.call(ROUTES.accountRemove, { accountId });
  }
  /** An operator stops an account, named by its id or its address, and keeps the address from another. */
  disableAccount(account: string): Promise<IAccountStanding> {
    return this.call(ROUTES.accountDisable, {}, { account });
  }
  /** An operator lets a disabled account or address work again. */
  enableAccount(account: string): Promise<IAccountStanding> {
    return this.call(ROUTES.accountEnable, {}, { account });
  }
  /** Delete a project with its keys, connections, webhook, runs and usage. */
  deleteProject(projectId: string): Promise<{ removed: true }> {
    return this.call(ROUTES.projectDelete, { projectId });
  }
  closeSession(): Promise<ISessionView> {
    return this.call(ROUTES.sessionClose);
  }

  /** An operator submits a run on behalf of a project, metered and limited as the project's own. */
  putProjectRun<TResult = unknown>(
    projectId: string,
    runId: string,
    body: ISubmitRunBody,
  ): Promise<IRunView<TResult>> {
    return this.call(ROUTES.projectRunPut, { projectId, runId }, body);
  }
  /** An operator or owner answers a waiting run of a project, as its key holder would. */
  answerProjectRun<TResult = unknown>(
    projectId: string,
    runId: string,
    body: IAnswerRunBody,
  ): Promise<IRunView<TResult>> {
    return this.call(ROUTES.projectRunAnswer, { projectId, runId }, body);
  }
  getProjectRun<TResult = unknown>(
    projectId: string,
    runId: string,
    waitSeconds = 0,
  ): Promise<IRunView<TResult>> {
    return this.call(
      ROUTES.projectRunGet,
      { projectId, runId },
      undefined,
      waitSeconds > 0 ? `?wait=${waitSeconds}` : '',
    );
  }

  usage(): Promise<IUsageView> {
    return this.call(ROUTES.usage);
  }
  /** Idempotent: repeating the call with the same id and body returns the original run. */
  putRun<TResult = unknown>(runId: string, body: ISubmitRunBody): Promise<IRunView<TResult>> {
    return this.call(ROUTES.runPut, { runId }, body);
  }
  getRun<TResult = unknown>(runId: string, waitSeconds = 0): Promise<IRunView<TResult>> {
    return this.call(
      ROUTES.runGet,
      { runId },
      undefined,
      waitSeconds > 0 ? `?wait=${waitSeconds}` : '',
    );
  }
  cancelRun<TResult = unknown>(runId: string): Promise<IRunView<TResult>> {
    return this.call(ROUTES.runCancel, { runId });
  }
  /**
   * Delete a run; its usage stays. One still working is asked to stop (`stopping`) and deleted when its
   * segment ends. The id is free again then, and submitting it would start a new run.
   */
  deleteRun(runId: string): Promise<IRunDeletionView> {
    return this.call(ROUTES.runDelete, { runId });
  }
  /** Permanently fence this id before cleanup; a delayed submission cannot recreate it. */
  async retireRun(runId: string, body: ISubmitRunBody | IRetireRunBody): Promise<IRetireRunView> {
    const request = 'legacy' in body || 'submission' in body ? body : { submission: body };
    const result = await this.call<Partial<IRetireRunView> | undefined>(
      ROUTES.runRetire,
      { runId },
      request,
    );
    if (typeof result?.present !== 'boolean')
      throw new PlatformApiError('internal', 200, 'The server did not say what it fenced');
    return { present: result.present };
  }
  /** Delete the runs of one end user; repeat until `more` is false and `stopping` is 0. */
  deleteEndUserRuns(endUserId: string): Promise<IRunDeletionView> {
    return this.call(ROUTES.endUserRunsDelete, { endUserId });
  }
  /** Answer the action a run is waiting on; the run then continues on its own. */
  answerRun<TResult = unknown>(runId: string, body: IAnswerRunBody): Promise<IRunView<TResult>> {
    return this.call(ROUTES.runAnswer, { runId }, body);
  }

  /**
   * Submit a run and wait until it settles or asks for an answer (`requires_action`), observing the
   * original run on every retry. A caller that serves actions answers and calls `waitForRun` again.
   */
  runToCompletion<TResult = unknown>(
    runId: string,
    body: ISubmitRunBody,
    options: { timeoutMs?: number } = {},
  ): Promise<IRunView<TResult>> {
    return this.settle(
      () => this.putRun<TResult>(runId, body),
      () => this.getRun<TResult>(runId, 20),
      options.timeoutMs,
    );
  }

  /** Wait for a run already submitted until it settles or asks for an answer. */
  waitForRun<TResult = unknown>(
    runId: string,
    options: { timeoutMs?: number } = {},
  ): Promise<IRunView<TResult>> {
    return this.settle(
      () => this.getRun<TResult>(runId, 20),
      () => this.getRun<TResult>(runId, 20),
      options.timeoutMs,
    );
  }

  /** As `runToCompletion`, for an operator running on behalf of a project. */
  runInProject<TResult = unknown>(
    projectId: string,
    runId: string,
    body: ISubmitRunBody,
    options: { timeoutMs?: number } = {},
  ): Promise<IRunView<TResult>> {
    return this.settle(
      () => this.putProjectRun<TResult>(projectId, runId, body),
      () => this.getProjectRun<TResult>(projectId, runId, 20),
      options.timeoutMs,
    );
  }

  private async settle<TResult>(
    submit: () => Promise<IRunView<TResult>>,
    observe: () => Promise<IRunView<TResult>>,
    timeoutMs = 120_000,
  ): Promise<IRunView<TResult>> {
    const deadline = Date.now() + timeoutMs;
    let run = await submit();
    while (!TERMINAL_RUN_STATUSES.includes(run.status) && run.status !== 'requires_action') {
      if (Date.now() > deadline)
        throw new PlatformApiError('network', 0, 'Timed out waiting for the run');
      run = await observe();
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
      throw new PlatformApiError('network', 0, 'Could not reach the server');
    }
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = undefined;
    }
    if (!response.ok) {
      const error = (parsed as { error?: Partial<IErrorBody['error']> } | undefined)?.error;
      throw new PlatformApiError(
        error?.code ?? 'internal',
        response.status,
        error?.message ?? 'Request failed',
        error,
      );
    }
    return parsed as T;
  }
}
