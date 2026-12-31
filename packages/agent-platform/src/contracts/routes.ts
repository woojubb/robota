/** One declaration of every public route: gateways bind handlers to it and clients build URLs from it. */
/** `account`: a signed-in account, for its own projects when the route names one; operators pass too. */
export type TRouteAuth = 'none' | 'operator' | 'account' | 'project';
export interface IRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  /** `:name` segments are parameters. */
  pattern: string;
  /** Which principal may call it; an authorizer may narrow this further. */
  auth: TRouteAuth;
}

const route = (method: IRoute['method'], pattern: string, auth: TRouteAuth): IRoute => ({
  method,
  pattern,
  auth,
});

/** Liveness, readiness and discovery. */
export const SYSTEM_ROUTES = {
  health: route('GET', '/healthz', 'none'),
  ready: route('GET', '/readyz', 'none'),
  capabilities: route('GET', '/v1/capabilities', 'none'),
} as const satisfies Record<string, IRoute>;

/** The service's own surface: accounts and sign-in, projects and their keys, usage and runs, and operating powers. */
export const MANAGEMENT_ROUTES = {
  pricing: route('GET', '/v1/pricing', 'none'),
  statement: route('GET', '/v1/account/statement', 'account'),
  setBudget: route('PUT', '/v1/account/budget', 'account'),
  sessionGet: route('GET', '/v1/session', 'none'),
  sessionOpen: route('POST', '/v1/session', 'none'),
  sessionClose: route('DELETE', '/v1/session', 'none'),
  accountCreate: route('POST', '/v1/accounts', 'none'),
  accountConfirm: route('POST', '/v1/accounts/confirm', 'none'),
  accountRecover: route('POST', '/v1/accounts/recover', 'none'),
  accountReset: route('POST', '/v1/accounts/reset', 'none'),
  accountGet: route('GET', '/v1/account', 'account'),
  accountDelete: route('DELETE', '/v1/account', 'account'),
  accountPassword: route('PUT', '/v1/account/password', 'account'),
  accountList: route('GET', '/v1/accounts', 'operator'),
  accountSetRole: route('PUT', '/v1/accounts/:accountId/role', 'operator'),
  accountRemove: route('DELETE', '/v1/accounts/:accountId', 'operator'),
  // Named in the body, since an address in a path would end up in logs.
  accountDisable: route('POST', '/v1/accounts/disable', 'operator'),
  accountEnable: route('POST', '/v1/accounts/enable', 'operator'),
  projectList: route('GET', '/v1/projects', 'account'),
  projectCreate: route('POST', '/v1/projects', 'account'),
  projectGet: route('GET', '/v1/projects/:projectId', 'account'),
  projectDelete: route('DELETE', '/v1/projects/:projectId', 'account'),
  projectSetLimits: route('PUT', '/v1/projects/:projectId/limits', 'operator'),
  projectSetRemoteBrowserNetwork: route('PUT', '/v1/projects/:projectId/remote-browser', 'account'),
  projectSuspend: route('POST', '/v1/projects/:projectId/suspend', 'operator'),
  projectResume: route('POST', '/v1/projects/:projectId/resume', 'operator'),
  keyIssue: route('POST', '/v1/projects/:projectId/keys', 'account'),
  keyList: route('GET', '/v1/projects/:projectId/keys', 'account'),
  keyRevoke: route('DELETE', '/v1/projects/:projectId/keys/:keyId', 'account'),
  projectUsage: route('GET', '/v1/projects/:projectId/usage', 'account'),
  projectResourceUsage: route('GET', '/v1/projects/:projectId/usage/resources', 'account'),
  projectRuns: route('GET', '/v1/projects/:projectId/runs', 'account'),
  projectRunPut: route('PUT', '/v1/projects/:projectId/runs/:runId', 'account'),
  projectRunGet: route('GET', '/v1/projects/:projectId/runs/:runId', 'account'),
  projectRunAnswer: route('POST', '/v1/projects/:projectId/runs/:runId/answer', 'account'),
  connectionList: route('GET', '/v1/projects/:projectId/connections', 'account'),
  connectionPut: route('PUT', '/v1/projects/:projectId/connections/:name', 'account'),
  connectionDelete: route('DELETE', '/v1/projects/:projectId/connections/:name', 'account'),
  connectionSignIn: route('POST', '/v1/projects/:projectId/connections/:name/sign-in', 'account'),
  // The browser comes back here from another site, so the session cookie (SameSite=Strict) is not
  // sent; the sign-in cookie, sealed and tied to the state, stands for the account that began it.
  connectionCallback: route('GET', '/v1/connections/callback', 'none'),
  clientMetadata: route('GET', '/v1/connections/client-metadata.json', 'none'),
  webhookGet: route('GET', '/v1/projects/:projectId/webhook', 'account'),
  webhookPut: route('PUT', '/v1/projects/:projectId/webhook', 'account'),
  webhookDelete: route('DELETE', '/v1/projects/:projectId/webhook', 'account'),
  eventList: route('GET', '/v1/events', 'operator'),
  keyringGet: route('GET', '/v1/keyring', 'operator'),
  keyringReseal: route('POST', '/v1/keyring/reseal', 'operator'),
  backupExport: route('GET', '/v1/backup', 'operator'),
  // For a key without operating power, so that what watches a deployment need not hold any.
  backupSize: route('GET', '/v1/backup/size', 'project'),
  backupRestore: route('POST', '/v1/backup/restore', 'operator'),
} as const satisfies Record<string, IRoute>;

/** What a project's backend calls with its key. */
export const RUN_ROUTES = {
  projectCapabilities: route('GET', '/v1/project/capabilities', 'project'),
  remoteBrowserNetwork: route('GET', '/v1/project/remote-browser', 'project'),
  usage: route('GET', '/v1/usage', 'project'),
  quote: route('GET', '/v1/usage/quote', 'project'),
  resourceUsage: route('GET', '/v1/usage/resources', 'project'),
  recordResource: route('POST', '/v1/usage/events', 'project'),
  runPut: route('PUT', '/v1/runs/:runId', 'project'),
  runGet: route('GET', '/v1/runs/:runId', 'project'),
  runDelete: route('DELETE', '/v1/runs/:runId', 'project'),
  runRetire: route('POST', '/v1/runs/:runId/retire', 'project'),
  runCancel: route('POST', '/v1/runs/:runId/cancel', 'project'),
  runAnswer: route('POST', '/v1/runs/:runId/answer', 'project'),
  endUserRunsDelete: route('DELETE', '/v1/end-users/:endUserId/runs', 'project'),
} as const satisfies Record<string, IRoute>;

export const ROUTES = { ...SYSTEM_ROUTES, ...MANAGEMENT_ROUTES, ...RUN_ROUTES } as const;
export type TRouteName = keyof typeof ROUTES;

export function pathFor(route: IRoute, params: Record<string, string> = {}): string {
  return route.pattern.replace(/:(\w+)/g, (_, name: string) =>
    encodeURIComponent(params[name] ?? ''),
  );
}

/** The parameters of `path` when it matches the route, otherwise undefined. */
export function matchRoute(
  route: IRoute,
  method: string,
  path: string,
): Record<string, string> | undefined {
  if (route.method !== method) return undefined;
  const want = route.pattern.split('/');
  const have = path.split('/');
  if (want.length !== have.length) return undefined;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i += 1) {
    const w = want[i] ?? '';
    const h = have[i] ?? '';
    if (w.startsWith(':')) {
      if (h === '') return undefined;
      try {
        params[w.slice(1)] = decodeURIComponent(h);
      } catch {
        return undefined;
      }
    } else if (w !== h) return undefined;
  }
  return params;
}
