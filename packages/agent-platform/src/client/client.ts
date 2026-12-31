/**
 * The client of the public HTTP contract. It depends on the contract only, so the web console, the
 * services on this platform and any other caller reach the server the same way.
 */
import {
  ROUTES,
  REMOTE_BROWSER_NETWORKS,
  type TRemoteBrowserNetwork,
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
  type IResourceEvent,
  type ISupplyCatalog,
  type ISupplyBudget,
  type ISupplyStatement,
  type ISupplyProject,
  type ISettlementView,
  type IResourceQuery,
  type IResourceReport,
  type TErrorCode,
} from '../contracts/index.js';

function resourceParams(query: IResourceQuery): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) params.set(name, value);
  }
  return `?${params}`;
}

export class PlatformApiError extends Error {
  /** The limit or access policy that refused the request, when reported. */
  readonly reason?: string;
  /** When a daily limit resets. Concurrency can clear, but permanent retirement caps require intervention. */
  readonly resetsAt?: string;

  /**
   * `network`: no answer came, so nobody knows whether the call arrived. `timeout`: a run was waited for
   * as long as the caller allowed, and goes on.
   */
  constructor(
    readonly code: TErrorCode | 'network' | 'timeout',
    readonly status: number,
    message: string,
    { reason, resetsAt }: Pick<IErrorBody['error'], 'reason' | 'resetsAt'> = {},
  ) {
    super(message);
    this.name = 'PlatformApiError';
    if (typeof reason === 'string') this.reason = reason;
    if (typeof resetsAt === 'string') this.resetsAt = resetsAt;
  }
}

/** Whether nothing is known of what became of a call: no connection, or a server that broke down. */
export const isUnanswered = (error: unknown): boolean =>
  error instanceof PlatformApiError && (error.code === 'network' || error.code === 'internal');

export interface IPlatformClientOptions {
  baseUrl: string;
  /** An operator credential for management calls, or a project API key for run calls. */
  token?: string;
  fetch?: typeof fetch;
  /** Passes the time before a call is made a second time. */
  pause?: (ms: number) => Promise<void>;
}

export interface IWaitOptions {
  timeoutMs?: number;
  /**
   * Answers what the run asks (`run.action`), in the shape its capability takes. Without it a run that
   * asks is given back.
   */
  answer?: (run: IRunView) => unknown;
}

/** For one try. A call that asks the server to wait has that time besides. */
const CALL_MS = 15_000;
/** The server asks another one, several times in turn, where to send the person. */
const SIGN_IN_MS = 60_000;
const PAUSE_MS = 500;
const WAIT_SECONDS = 20;
/** Each takes a few hundred runs. */
const MOST_DELETIONS = 50;

/**
 * Beside the reads: what names its run, and for an answer its action, so that a second call finds the
 * work of the first one done instead of doing it again.
 */
const REPEATABLE: ReadonlySet<IRoute> = new Set<IRoute>([
  ROUTES.runPut,
  ROUTES.runAnswer,
  ROUTES.runCancel,
  ROUTES.runDelete,
  ROUTES.runRetire,
  ROUTES.endUserRunsDelete,
  ROUTES.projectRunPut,
  ROUTES.projectRunAnswer,
]);

export class PlatformClient {
  private readonly doFetch: typeof fetch;
  private readonly pause: (ms: number) => Promise<void>;

  constructor(private readonly options: IPlatformClientOptions) {
    this.doFetch = options.fetch ?? ((input, init) => fetch(input, init));
    this.pause = options.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  withToken(token: string): PlatformClient {
    return new PlatformClient({ ...this.options, token });
  }

  pricing(): Promise<ISupplyCatalog | null> {
    return this.call(ROUTES.pricing);
  }
  statement(month?: string): Promise<ISupplyStatement> {
    return this.call(
      ROUTES.statement,
      {},
      undefined,
      month === undefined ? '' : '?month=' + encodeURIComponent(month),
    );
  }
  setBudget(input: ISupplyBudget): Promise<ISettlementView> {
    return this.call(ROUTES.setBudget, {}, input);
  }
  quote(month?: string): Promise<ISupplyProject> {
    return this.call(
      ROUTES.quote,
      {},
      undefined,
      month === undefined ? '' : '?month=' + encodeURIComponent(month),
    );
  }
  capabilities(): Promise<ICapabilitiesView> {
    return this.call(ROUTES.capabilities);
  }

  projectCapabilities(): Promise<ICapabilitiesView> {
    return this.call(ROUTES.projectCapabilities);
  }

  /** A new private tab needs an explicit decision from the configured project endpoint. */
  async remoteBrowserNetwork(): Promise<{ network: TRemoteBrowserNetwork }> {
    const body = await this.attempt<unknown>(ROUTES.remoteBrowserNetwork, {}, undefined, '', CALL_MS);
    if (body && typeof body === 'object' && 'network' in body && Object.keys(body).length === 1) {
      const network = REMOTE_BROWSER_NETWORKS.find((value) => value === body.network);
      if (network) return { network };
    }
    throw new PlatformApiError('internal', 200, 'Invalid remote browser network');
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
  setRemoteBrowserNetwork(projectId: string, network: TRemoteBrowserNetwork): Promise<IProjectView> {
    return this.call(ROUTES.projectSetRemoteBrowserNetwork, { projectId }, { network });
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
  /** Create or replace a connection. Without `secrets`, the same kind keeps the stored ones. */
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
    return this.call(ROUTES.connectionSignIn, { projectId, name }, {}, '', SIGN_IN_MS);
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

  projectResourceUsage(projectId: string, query: IResourceQuery): Promise<IResourceReport> {
    return this.call(ROUTES.projectResourceUsage, { projectId }, undefined, resourceParams(query));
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
    return this.answerOnce(
      body,
      () => this.call(ROUTES.projectRunAnswer, { projectId, runId }, body),
      () => this.getProjectRun<TResult>(projectId, runId),
    );
  }
  getProjectRun<TResult = unknown>(
    projectId: string,
    runId: string,
    waitSeconds = 0,
  ): Promise<IRunView<TResult>> {
    return this.read(ROUTES.projectRunGet, { projectId, runId }, waitSeconds);
  }

  usage(): Promise<IUsageView> {
    return this.call(ROUTES.usage);
  }

  resourceUsage(query: IResourceQuery): Promise<IResourceReport> {
    return this.call(ROUTES.resourceUsage, {}, undefined, resourceParams(query));
  }

  /** Only for hosts that accept this application's measurements. */
  recordResource(event: IResourceEvent): Promise<{ recorded: boolean }> {
    return this.call(ROUTES.recordResource, {}, event);
  }
  /** Idempotent: repeating the call with the same id and body returns the original run. */
  putRun<TResult = unknown>(runId: string, body: ISubmitRunBody): Promise<IRunView<TResult>> {
    return this.call(ROUTES.runPut, { runId }, body);
  }
  /** With `waitSeconds` the server holds the reply until the run changes or that time is over. */
  getRun<TResult = unknown>(runId: string, waitSeconds = 0): Promise<IRunView<TResult>> {
    return this.read(ROUTES.runGet, { runId }, waitSeconds);
  }
  cancelRun<TResult = unknown>(runId: string): Promise<IRunView<TResult>> {
    return this.call(ROUTES.runCancel, { runId });
  }
  /**
   * Delete a run; its usage stays. One still working is asked to stop (`stopping`) and deleted when its
   * segment ends. The id is free again then, and submitting it would start a new run.
   */
  deleteRun(runId: string): Promise<IRunDeletionView> {
    return this.remove(ROUTES.runDelete, { runId });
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
  /** Delete the runs of one end user. None is left once `stopping` is 0 and `more` is false. */
  async deleteEndUserRuns(endUserId: string): Promise<IRunDeletionView> {
    let deleted = 0;
    for (let calls = 1; ; calls += 1) {
      const view = await this.remove(ROUTES.endUserRunsDelete, { endUserId });
      deleted += view.deleted;
      if (!view.more || calls === MOST_DELETIONS) return { ...view, deleted };
    }
  }
  /**
   * Answer the action a run is waiting on; the run then continues on its own. An action is answered once:
   * when it was answered before, or has passed, this gives the run back as it is now.
   */
  answerRun<TResult = unknown>(runId: string, body: IAnswerRunBody): Promise<IRunView<TResult>> {
    return this.answerOnce(
      body,
      () => this.call(ROUTES.runAnswer, { runId }, body),
      () => this.getRun<TResult>(runId),
    );
  }

  /**
   * Submit a run and wait until it settles or asks something `options` do not answer (`requires_action`),
   * observing the original run on every retry.
   */
  runToCompletion<TResult = unknown>(
    runId: string,
    body: ISubmitRunBody,
    options: IWaitOptions = {},
  ): Promise<IRunView<TResult>> {
    return this.settle(
      () => this.putRun<TResult>(runId, body),
      () => this.getRun<TResult>(runId, WAIT_SECONDS),
      (answer) => this.answerRun<TResult>(runId, answer),
      options,
    );
  }

  /** As `runToCompletion`, for a run already submitted. */
  waitForRun<TResult = unknown>(
    runId: string,
    options: IWaitOptions = {},
  ): Promise<IRunView<TResult>> {
    const observe = () => this.getRun<TResult>(runId, WAIT_SECONDS);
    return this.settle(
      () => this.twice(observe),
      observe,
      (answer) => this.answerRun<TResult>(runId, answer),
      options,
    );
  }

  /** As `runToCompletion`, for an operator running on behalf of a project. */
  runInProject<TResult = unknown>(
    projectId: string,
    runId: string,
    body: ISubmitRunBody,
    options: IWaitOptions = {},
  ): Promise<IRunView<TResult>> {
    return this.settle(
      () => this.putProjectRun<TResult>(projectId, runId, body),
      () => this.getProjectRun<TResult>(projectId, runId, WAIT_SECONDS),
      (answer) => this.answerProjectRun<TResult>(projectId, runId, answer),
      options,
    );
  }

  private async settle<TResult>(
    submit: () => Promise<IRunView<TResult>>,
    observe: () => Promise<IRunView<TResult>>,
    send: (body: IAnswerRunBody) => Promise<IRunView<TResult>>,
    { timeoutMs = 120_000, answer }: IWaitOptions,
  ): Promise<IRunView<TResult>> {
    const deadline = Date.now() + timeoutMs;
    let run = await submit();
    while (!TERMINAL_RUN_STATUSES.includes(run.status)) {
      const { action } = run;
      if (run.status === 'requires_action' && !(action && answer)) return run;
      if (Date.now() > deadline)
        throw new PlatformApiError('timeout', 0, 'Timed out waiting for the run');
      run =
        action && answer
          ? await send({ actionId: action.id, answer: await answer(run) })
          : await this.twice(observe);
    }
    return run;
  }

  /**
   * The receipt of an answer can be lost, and another sender can be faster: either way the server refuses
   * this one. The run tells which it was, since one that was refused for good still waits on the action.
   */
  private async answerOnce<TResult>(
    { actionId }: IAnswerRunBody,
    send: () => Promise<IRunView<TResult>>,
    read: () => Promise<IRunView<TResult>>,
  ): Promise<IRunView<TResult>> {
    try {
      return await send();
    } catch (error) {
      const unsure =
        isUnanswered(error) || (error instanceof PlatformApiError && error.code === 'run_conflict');
      const run = unsure ? await read().catch(() => undefined) : undefined;
      if (run && run.action?.id !== actionId) return run;
      throw error;
    }
  }

  /** Somebody was promised that this is gone, so only an answer that says so counts. */
  private async remove(route: IRoute, params: Record<string, string>): Promise<IRunDeletionView> {
    const view = await this.call<Partial<IRunDeletionView> | undefined>(route, params);
    const { deleted, stopping, more } = view ?? {};
    if (typeof deleted === 'number' && typeof stopping === 'number' && typeof more === 'boolean')
      return { deleted, stopping, more };
    throw new PlatformApiError('internal', 200, 'The server did not say what it deleted');
  }

  private read<T>(route: IRoute, params: Record<string, string>, waitSeconds: number): Promise<T> {
    if (waitSeconds <= 0) return this.call(route, params);
    // Once: whoever waits for a run asks again anyway, and a second wait is as long as the first.
    const limit = CALL_MS + waitSeconds * 1_000;
    return this.attempt(route, params, undefined, `?wait=${waitSeconds}`, limit);
  }

  private call<T>(
    route: IRoute,
    params: Record<string, string> = {},
    body?: unknown,
    query = '',
    limitMs = CALL_MS,
  ): Promise<T> {
    const attempt = () => this.attempt<T>(route, params, body, query, limitMs);
    return route.method === 'GET' || REPEATABLE.has(route) ? this.twice(attempt) : attempt();
  }

  private async twice<T>(attempt: () => Promise<T>): Promise<T> {
    try {
      return await attempt();
    } catch (error) {
      if (!isUnanswered(error)) throw error;
      await this.pause(PAUSE_MS);
      return attempt();
    }
  }

  private async attempt<T>(
    route: IRoute,
    params: Record<string, string>,
    body: unknown,
    query: string,
    limitMs: number,
  ): Promise<T> {
    const { token, baseUrl } = this.options;
    let response: Response;
    let text: string;
    try {
      response = await this.doFetch(new URL(pathFor(route, params) + query, baseUrl), {
        method: route.method,
        ...(route === ROUTES.remoteBrowserNetwork ? { redirect: 'manual' } : {}),
        signal: AbortSignal.timeout(limitMs),
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      text = await response.text();
    } catch {
      throw new PlatformApiError('network', 0, 'Could not reach the server');
    }
    if (route === ROUTES.remoteBrowserNetwork && response.ok && response.status !== 200)
      throw new PlatformApiError('internal', response.status, 'Expected a remote browser policy');
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      if (response.ok)
        throw new PlatformApiError(
          'internal',
          response.status,
          'The server answered something other than JSON',
        );
    }
    if (response.ok) return parsed as T;
    const error = (parsed as { error?: Partial<IErrorBody['error']> } | null | undefined)?.error;
    throw new PlatformApiError(
      error?.code ?? 'internal',
      response.status,
      error?.message ?? `Request failed with status ${response.status}`,
      error,
    );
  }
}
