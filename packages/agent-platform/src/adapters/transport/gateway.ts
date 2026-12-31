import { requireKeyring } from '../../application/require-keyring.js';
import { AccountMail } from '../../application/account-mail.js';
import { accountView, isWellFormedEmail, setAccountDisabled } from '../../application/accounts.js';
import {
  accountPrincipal,
  createRouteAuthorizer,
  isAdmin,
} from '../../application/authorization.js';
import type { CapabilityRegistry } from '../../application/capabilities/registry.js';
import type {
  ICapabilityContext,
  IConnectionKind,
  ISignInOutcome,
} from '../../domain/capability.js';
import type { IProject, TConnectionSummary } from '../../domain/records.js';
import { derivedSecretBox, type ISecretBox } from '../../kernel/secret-box.js';
import type { IAccountState } from '../../application/services.js';
import type {
  IAuthorizer,
  IMailer,
  TDefer,
  TPrincipal,
  TReportError,
} from '../../application/ports.js';
import type { RunService } from '../../application/run-service.js';
import type {
  IAccounts,
  IBackup,
  IDirectory,
  IKeyring,
  IMembers,
  IRunEvents,
  IRunIntake,
  IWebhooks,
} from '../../application/services.js';
import type { ISweeper } from '../../application/sweeper.js';
import {
  isMemberField,
  CONTRACT_VERSION,
  ID_PATTERN,
  MANAGEMENT_ROUTES,
  MAX_BODY_BYTES,
  RUN_ROUTES,
  SYSTEM_ROUTES,
  matchRoute,
  type IAccountStanding,
  type ICapabilitiesView,
  type IEventPage,
  type IRoute,
  type IRunPage,
  type IUsageView,
  type TRouteName,
} from '../../contracts/index.js';
import { MAX_BACKUP_BYTES } from '../../contracts/internal.js';
import {
  parseChangePassword,
  parseCreateProject,
  parseCredentials,
  parseDeleteAccount,
  parseEnroll,
  parseRecover,
  parseTokenPassword,
  parseSetRole,
  parseIssueKey,
  parseNameAccount,
  parseBackup,
  parseLimits,
  parseRemoteBrowserNetwork,
  parseAnswerRun,
  parsePutConnection,
  parsePutWebhook,
  parseSubmitRun,
  parseResourceEvent,
  parseResourceQuery,
  parseSupplyBudget,
} from '../../contracts/schemas.js';
import { readJson } from '../http/body.js';
import { readRetireRun } from './retirement.js';
import { DomainError } from '../../kernel/errors.js';
import { sha256Hex } from '../../kernel/ids.js';
import type { TAssets } from './assets.js';
import { readCookie, type IAuthenticator, type ISessions } from './authenticator.js';
import { failure, failureFrom, json } from './http.js';
import {
  capabilityView,
  issuedKeyView,
  connectionView,
  keyView,
  projectView,
  runView,
  usageView,
  webhookView,
} from './views.js';

export interface IGatewayDeps {
  directory: IDirectory;
  intake: IRunIntake;
  events: IRunEvents;
  runs: RunService;
  capabilities: CapabilityRegistry;
  capabilityDetails?: ReadonlyMap<string, Record<string, unknown>>;
  /** The kinds of connection projects may define here; none when absent. */
  connectionKinds?: readonly IConnectionKind[];
  /** What members share; without it a usage view tells only of the project. */
  members?: IMembers;
  /** Projects' webhooks; without them the webhook routes say the deployment does not deliver any. */
  webhooks?: IWebhooks;
  /** The values the keyring sealed, for an operator rotating keys. */
  keyring?: IKeyring;
  /** The directory sealed as one document, for an operator moving or restoring a deployment. */
  backup?: IBackup;
  authenticator: IAuthenticator;
  /** Accounts that sign up and sign in; without them the account routes are not offered. */
  accounts?: IAccounts;
  /** Defaults to each route's required principal, with accounts and keys limited to their projects. */
  authorizer?: IAuthorizer;
  /**
   * Browser sign-in; without it the session routes say sign-in is not offered. The authenticator must
   * accept the session it opens (the default `KeyAuthenticator` does both).
   */
  sessions?: ISessions;
  /**
   * Seals the cookie that carries a connection sign-in between leaving for a service and coming back;
   * without it no connection signs in through the browser.
   */
  signInSecret?: string;
  /** The name a connection sign-in shows the service, in this platform's client metadata and in mail. */
  clientName?: string;
  /**
   * Mail that proves an address and recovers a password. `publicUrl` is the console's configured
   * address, where every mailed link points; `signInSecret` signs the links. Without it accounts are
   * active at once and no recovery is offered.
   */
  accountMail?: { mailer: IMailer; publicUrl: string };
  /** Keeps a mail being sent alive past the response, where the runtime needs to be told. */
  defer?: TDefer;
  /** What mailed links and a connection sign-in expire by. */
  now?: () => number;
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
const SIGN_IN_COOKIE = 'platform_connection_sign_in';
type TSignInResult = 'signed-in' | 'expired' | 'declined' | 'changed' | 'failed';
const SIGN_IN_BINDING = 'connection-sign-in';
/** How long a person has to finish signing in at the service. */
const SIGN_IN_MS = 10 * 60_000;

function newSignInState(): string {
  let binary = '';
  for (const byte of crypto.getRandomValues(new Uint8Array(24)))
    binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const PAGE = 25;
const LINK_REFUSAL = 'This link is no longer valid; request a new one';

/** The public HTTP surface: it parses, authorizes and renders; every rule lives in the services it calls. */
export function createGateway(deps: IGatewayDeps): (req: Request) => Promise<Response> {
  const authorizer = deps.authorizer ?? createRouteAuthorizer(deps.directory);
  const basePath = (deps.basePath ?? '').replace(/\/$/, '');
  const maxBodyBytes = deps.maxBodyBytes ?? MAX_BODY_BYTES;
  const now = deps.now ?? Date.now;
  const mail = deps.accountMail
    ? new AccountMail({
        mailer: deps.accountMail.mailer,
        publicUrl: deps.accountMail.publicUrl,
        secret: deps.signInSecret ?? '',
        title: deps.clientName ?? 'Platform',
        now,
        ...(deps.defer ? { defer: deps.defer } : {}),
        ...(deps.report ? { report: deps.report } : {}),
      })
    : undefined;
  const body = (ctx: IContext) => readJson(ctx.req, maxBodyBytes);
  const id = (ctx: IContext, name: string): string => {
    const value = ctx.params[name] ?? '';
    if (!ID_PATTERN.test(value)) throw new DomainError('not_found', 'Not found');
    return value;
  };
  const keyring = (): IKeyring => requireKeyring(deps.keyring);
  const backup = (): IBackup => requireKeyring(deps.backup);
  const webhooks = (): IWebhooks => {
    if (!deps.webhooks)
      throw new DomainError('invalid_request', 'This deployment does not deliver webhooks');
    return deps.webhooks;
  };
  const project = (ctx: IContext) => {
    if (ctx.principal.kind !== 'project')
      throw new DomainError('forbidden', 'This route is for project keys');
    return ctx.principal.project;
  };
  const activeProject = (ctx: IContext) => {
    const found = project(ctx);
    if (found.status === 'suspended')
      throw new DomainError('project_suspended', 'This project is suspended');
    return found;
  };
  const month = (ctx: IContext) => {
    const params = ctx.url.searchParams;
    if (params.size > 1 || (params.size && !params.has('month')))
      throw new DomainError('invalid_request', 'Use only one month');
    return params.get('month') ?? undefined;
  };
  const resourcesOf = async (ctx: IContext, projectId: string) => {
    const params = ctx.url.searchParams;
    if (new Set(params.keys()).size !== params.size)
      throw new DomainError('invalid_request', 'Use each filter once');
    return json(
      200,
      await deps.intake.resourceUsage(projectId, parseResourceQuery(Object.fromEntries(params))),
    );
  };
  const usageOf = async (found: IProject): Promise<IUsageView> => {
    const capabilities = deps.capabilities.list().map((offer) => offer.capability.id);
    const [own, member] = await Promise.all([
      deps.intake.usage(found.id),
      found.ownerId === undefined ? undefined : deps.members?.usage(found.id, capabilities),
    ]);
    return usageView(found, own, member);
  };
  const number = (url: URL, name: string, fallback: number): number => {
    const value = Number(url.searchParams.get(name) ?? fallback);
    return Number.isFinite(value) ? value : fallback;
  };

  const waitMs = (ctx: IContext): number =>
    Math.min(Math.max(0, number(ctx.url, 'wait', 0)), WAIT_MAX_SECONDS) * 1000;

  const catalogue = (scope?: ICapabilityContext): ICapabilitiesView => ({
    contract: CONTRACT_VERSION,
    capabilities: deps.capabilities
      .list()
      .map((offer) =>
        capabilityView(offer, scope, deps.capabilityDetails?.get(offer.capability.id)),
      ),
    connectionKinds: (deps.connectionKinds ?? []).map((kind) => ({
      kind: kind.kind,
      ...kind.describe(),
    })),
  });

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
    capabilities: () => json(200, catalogue()),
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
  const signInOffered = (): boolean => Boolean(deps.sessions?.offered && deps.accounts);
  const signInOf = (kind: string) =>
    deps.connectionKinds?.find((entry) => entry.kind === kind)?.signIn;
  const viewOf = (connection: TConnectionSummary) => {
    const status = signInOf(connection.kind)?.status(
      connection.config,
      connection.secretNames,
      connection.attention,
    );
    return {
      ...connectionView(connection),
      ...(status && status !== 'none' ? { signIn: status } : {}),
    };
  };
  let box: ISecretBox | undefined;
  /** The cookie's key is derived from the session secret, so a deployment configures nothing new. */
  const signInBox = (): ISecretBox => {
    const secret = deps.signInSecret;
    if (!secret || !signInOffered())
      throw new DomainError('invalid_request', 'Connections cannot sign in here');
    box ??= derivedSecretBox(`connection-sign-in\u0000${secret}`);
    return box;
  };
  /**
   * The origin the browser sees. Behind a proxy that ends TLS the gateway sees http, but a sign-in's
   * return address must be the https one the service was told.
   */
  const publicOrigin = (ctx: IContext): string =>
    ctx.req.headers.get('x-forwarded-proto') === 'https' && ctx.url.protocol === 'http:'
      ? `https://${ctx.url.host}`
      : ctx.url.origin;
  const signInEndpoints = (ctx: IContext) => {
    const origin = `${publicOrigin(ctx)}${basePath}`;
    return {
      redirectUri: `${origin}${MANAGEMENT_ROUTES.connectionCallback.pattern}`,
      clientMetadataUrl: `${origin}${MANAGEMENT_ROUTES.clientMetadata.pattern}`,
    };
  };
  /** Lax, unlike the session: it has to come back with the service's redirect from another site. */
  const signInCookie = (ctx: IContext, value: string, maxAge: number): string => {
    const secure = publicOrigin(ctx).startsWith('https:') ? '; Secure' : '';
    return `${SIGN_IN_COOKIE}=${value}; Path=${basePath}${MANAGEMENT_ROUTES.connectionCallback.pattern}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
  };
  /** Accounts for operating on them (list, roles), wherever an operator calls from. */
  const accounts = (): IAccounts => {
    if (!deps.accounts) throw new DomainError('not_found', 'Accounts are not offered here');
    return deps.accounts;
  };
  /** Accounts for signing up and in, only where browser sign-in is offered. */
  const signInAccounts = (): IAccounts => {
    if (!signInOffered()) throw new DomainError('not_found', 'Sign-in is not offered here');
    return accounts();
  };
  const sessionView = async (principal: TPrincipal) => ({
    signedIn: principal.kind !== 'anonymous',
    principal: principal.kind,
    ...(principal.kind === 'account' ? { account: accountView(principal.account) } : {}),
    signIn: signInOffered(),
    signUp: signInOffered() && (await deps.accounts?.signUpOpen()) === true,
    recovery: signInOffered() && mail !== undefined,
  });
  const signedInAs = async (ctx: IContext, account: IAccountState, status: number) => {
    const sessions = deps.sessions;
    if (!sessions) throw new DomainError('not_found', 'Sign-in is not offered here');
    return withCookie(
      json(status, await sessionView(accountPrincipal(account))),
      sessionCookie(ctx, await sessions.issue(account), sessions.maxAgeSeconds),
    );
  };
  /**
   * Signing in or up from another site's page would sign the browser into an account that page chose;
   * the browser's fetch metadata, when sent, must say the request comes from this origin.
   */
  const fromThisOrigin = (ctx: IContext): void => {
    const site = ctx.req.headers.get('sec-fetch-site');
    if (site !== null && site !== 'same-origin' && site !== 'none')
      throw new DomainError('forbidden', 'Sign in from this site');
  };
  const setDisabled = async (ctx: IContext, disabled: boolean): Promise<Response> => {
    const { account } = parseNameAccount(await body(ctx));
    const found = await setAccountDisabled(account, disabled, {
      accounts: accounts(),
      directory: deps.directory,
      runs: deps.runs,
    });
    const standing: IAccountStanding = {
      disabled,
      ...(found ? { account: accountView(found) } : {}),
      ...(disabled && !found
        ? { message: 'No account has this address; nobody can sign up with it now' }
        : {}),
    };
    return json(200, standing);
  };
  const signedInAccount = (ctx: IContext) => {
    if (ctx.principal.kind !== 'account')
      throw new DomainError('forbidden', 'This route is for a signed-in account');
    return ctx.principal.account;
  };

  /** Mail to an address when the data host's throttle allows one now; what to send depends on the account. */
  const sendTo = async (
    email: string,
    compose: (account: IAccountState) => Promise<void> | undefined,
    kind: 'link' | 'signup' = 'link',
  ): Promise<void> => {
    if (!mail) return;
    const claimed = await accounts().claimMail(email, kind);
    if (claimed) await compose(claimed);
  };
  const linkRefusal = () => new DomainError('invalid_request', LINK_REFUSAL);
  const requireMail = (what: string): AccountMail => {
    if (!mail) throw new DomainError('not_found', `${what} is not offered here`);
    return mail;
  };

  const management: Record<keyof typeof MANAGEMENT_ROUTES, THandler> = {
    pricing: async () => json(200, await deps.intake.pricing()),
    statement: async (ctx) =>
      json(200, await deps.intake.statement(signedInAccount(ctx).id, month(ctx))),
    setBudget: async (ctx) => {
      fromThisOrigin(ctx);
      return json(
        200,
        await deps.intake.setBudget(signedInAccount(ctx).id, parseSupplyBudget(await body(ctx))),
      );
    },
    sessionGet: async (ctx) => json(200, await sessionView(ctx.principal)),
    sessionOpen: async (ctx) => {
      signInAccounts();
      fromThisOrigin(ctx);
      const { email, password } = parseCredentials(await body(ctx));
      const opened = await deps.sessions?.open(email, password);
      if (!opened) throw new DomainError('unauthenticated', 'The email or password is not correct');
      return signedInAs(ctx, opened.account, 200);
    },
    sessionClose: async (ctx) => {
      const signedOut = json(200, await sessionView({ kind: 'anonymous' }));
      return deps.sessions ? withCookie(signedOut, sessionCookie(ctx, '', 0)) : signedOut;
    },
    accountCreate: async (ctx) => {
      const raw = await body(ctx);
      // An operator creates an account for someone else, even with sign-up closed, and stays itself.
      if (isAdmin(ctx.principal)) {
        const { email, password } = parseCredentials(raw);
        return json(201, accountView(await accounts().create(email, password)));
      }
      fromThisOrigin(ctx);
      if (!mail) {
        const { email, password } = parseCredentials(raw);
        return signedInAs(ctx, await signInAccounts().signUp(email, password), 201);
      }
      // Nobody can prepare an account for another's address: the password is chosen from the mailed
      // link. The answer is the same whether or not the address had an account; the mail tells the owner.
      if (typeof raw === 'object' && raw !== null && 'password' in raw)
        throw new DomainError('invalid_request', 'Choose your password from the link we send');
      const { email } = parseEnroll(raw);
      await signInAccounts().enroll(email);
      await sendTo(
        email,
        (account) =>
          account.status === 'unconfirmed'
            ? mail.confirmation(account)
            : mail.alreadyRegistered(account),
        'signup',
      );
      return json(202, { ...(await sessionView({ kind: 'anonymous' })), confirmationSent: true });
    },
    accountConfirm: async (ctx) => {
      const confirmer = requireMail('Confirming an address');
      fromThisOrigin(ctx);
      const { token, password } = parseTokenPassword(await body(ctx));
      const opened = await confirmer.open('confirm', token);
      const confirmed =
        opened &&
        (await signInAccounts().confirm(opened.accountId, opened.sessionVersion, password));
      if (!confirmed) throw linkRefusal();
      return signedInAs(ctx, confirmed, 200);
    },
    accountRecover: async (ctx) => {
      const recovery = requireMail('Password recovery');
      fromThisOrigin(ctx);
      const { email } = parseRecover(await body(ctx));
      if (!isWellFormedEmail(email))
        throw new DomainError('invalid_request', 'Enter a valid email address');
      signInAccounts();
      await sendTo(email, (account) => recovery.reset(account));
      return json(202, { sent: true });
    },
    accountReset: async (ctx) => {
      const recovery = requireMail('Password recovery');
      fromThisOrigin(ctx);
      const { token, password } = parseTokenPassword(await body(ctx));
      const opened = await recovery.open('reset', token);
      const reset =
        opened &&
        (await signInAccounts().resetPassword(opened.accountId, opened.sessionVersion, password));
      if (!reset) throw linkRefusal();
      return signedInAs(ctx, reset, 200);
    },
    accountDelete: async (ctx) => {
      const { password } = parseDeleteAccount(await body(ctx));
      await signInAccounts().remove(signedInAccount(ctx).id, password);
      return withCookie(
        json(200, await sessionView({ kind: 'anonymous' })),
        sessionCookie(ctx, '', 0),
      );
    },
    accountRemove: async (ctx) => {
      const target = id(ctx, 'accountId');
      // A session cannot delete its own account without the password; that is the account route's job.
      if (ctx.principal.kind === 'account' && ctx.principal.account.id === target)
        throw new DomainError(
          'invalid_request',
          'Delete your own account from your account settings',
        );
      await accounts().remove(target);
      return json(200, { removed: true });
    },
    accountDisable: (ctx) => setDisabled(ctx, true),
    accountEnable: (ctx) => setDisabled(ctx, false),
    projectDelete: async (ctx) => {
      await deps.directory.removeProject(id(ctx, 'projectId'));
      return json(200, { removed: true });
    },
    accountGet: (ctx) => json(200, accountView(signedInAccount(ctx))),
    accountPassword: async (ctx) => {
      const { current, next } = parseChangePassword(await body(ctx));
      const changed = await signInAccounts().changePassword(signedInAccount(ctx).id, current, next);
      // Every other session ended with the change; this browser stays signed in with a fresh one.
      return signedInAs(ctx, changed, 200);
    },
    accountList: async () => json(200, { accounts: (await accounts().list()).map(accountView) }),
    accountSetRole: async (ctx) =>
      json(
        200,
        accountView(
          await accounts().setRole(id(ctx, 'accountId'), parseSetRole(await body(ctx)).role),
        ),
      ),
    projectList: async (ctx) => {
      const own = ctx.principal.kind === 'account' && !ctx.principal.admin;
      const projects = own
        ? await deps.directory.listProjects(signedInAccount(ctx).id)
        : await deps.directory.listProjects();
      // A deployment's authorizer may narrow what an operator sees further.
      const visible = await authorizer.visibleProjects?.(ctx.principal);
      return json(200, {
        projects: projects.filter((p) => !visible || visible.includes(p.id)).map(projectView),
      });
    },
    projectCreate: async (ctx) => {
      const input = parseCreateProject(await body(ctx));
      // A member's project is theirs and takes the member limits; only operators choose limits.
      const project = isAdmin(ctx.principal)
        ? await deps.directory.createProject(input.name, input.limits)
        : await deps.directory.createProject(input.name, undefined, signedInAccount(ctx).id);
      return json(201, projectView(project));
    },
    projectGet: async (ctx) =>
      json(200, projectView(await deps.directory.getProject(id(ctx, 'projectId')))),
    projectSetRemoteBrowserNetwork: async (ctx) => {
      const network = parseRemoteBrowserNetwork(await body(ctx));
      const saved = await deps.directory.setRemoteBrowserNetwork(id(ctx, 'projectId'), network);
      return json(200, projectView(saved));
    },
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
    connectionList: async (ctx) => {
      const connections = await deps.directory.listConnections(id(ctx, 'projectId'));
      return json(200, { connections: connections.map(viewOf) });
    },
    connectionPut: async (ctx) => {
      const projectId = id(ctx, 'projectId');
      const input = parsePutConnection(await body(ctx));
      const kind = deps.connectionKinds?.find((entry) => entry.kind === input.kind);
      if (!kind)
        throw new DomainError('invalid_request', `kind: ${input.kind} is not offered here`);
      const { fields, secrets } = kind.describe();
      if (secrets.enabled === false && input.secrets && Object.keys(input.secrets).length)
        throw new DomainError('invalid_request', 'This connection does not take credentials');
      const normalized = kind.normalize(input.config, input.secrets);
      const selected = fields.filter(
        (field) =>
          normalized.config[field.key] === true && (field.operatorOnly || isMemberField(field)),
      );
      if (selected.length > 0) {
        const member = (await deps.directory.getProject(projectId)).ownerId !== undefined;
        const restricted = selected.find((field) =>
          member ? field.operatorOnly : isMemberField(field),
        );
        if (restricted)
          throw new DomainError(
            'forbidden',
            `config.${restricted.key}: only ${member ? 'operator' : 'member'} projects can enable this option`,
            { reason: 'project_restricted' },
          );
      }
      const saved = await deps.directory.putConnection(projectId, ctx.params.name ?? '', {
        kind: kind.kind,
        config: normalized.config,
        ...(normalized.secrets !== undefined ? { secrets: normalized.secrets } : {}),
      });
      return json(200, viewOf(saved));
    },
    connectionSignIn: async (ctx) => {
      const projectId = id(ctx, 'projectId');
      const name = ctx.params.name ?? '';
      const found = (await deps.directory.listConnections(projectId)).find(
        (entry) => entry.name === name,
      );
      if (!found) throw new DomainError('not_found', 'Connection not found');
      const signIn = signInOf(found.kind);
      if (!signIn || signIn.status(found.config, found.secretNames, found.attention) === 'none')
        throw new DomainError('invalid_request', 'This connection does not sign in');
      const box = signInBox();
      const state = newSignInState();
      const endpoints = signInEndpoints(ctx);
      let started: { url: string; pending: Record<string, string> };
      try {
        started = await signIn.begin({
          ...endpoints,
          config: found.config,
          secretNames: found.secretNames,
          state,
          ...(found.attention ? { attention: found.attention } : {}),
        });
      } catch (error) {
        if (error instanceof DomainError) throw error;
        // The kind's reasons name the service and what it lacks, never a secret.
        throw new DomainError(
          'invalid_request',
          `Could not start signing in to ${name}: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
      const { url, pending } = started;
      const sealed = await box.seal(
        {
          state,
          projectId,
          name,
          kind: found.kind,
          // A digest, not the config: a cookie has to stay under the browser's size limit.
          config: await sha256Hex(JSON.stringify(found.config)),
          pending: JSON.stringify(pending),
          expires: String(now() + SIGN_IN_MS),
        },
        SIGN_IN_BINDING,
      );
      return withCookie(json(200, { url }), signInCookie(ctx, sealed, SIGN_IN_MS / 1000));
    },
    connectionCallback: async (ctx) => {
      // Only a result code and the connection's name travel back, so a crafted link cannot put words
      // in the console's mouth.
      const back = (projectId: string | undefined, result: TSignInResult, name?: string) =>
        withCookie(
          new Response(null, {
            status: 302,
            headers: {
              location: `${basePath}/?${new URLSearchParams({ 'sign-in': result, ...(name ? { connection: name } : {}) })}#/projects${projectId ? `/${projectId}/connections` : ''}`,
              'cache-control': 'no-store',
            },
          }),
          signInCookie(ctx, '', 0),
        );
      const query = Object.fromEntries(ctx.url.searchParams);
      const cookie = readCookie(ctx.req, SIGN_IN_COOKIE);
      let kept: Record<string, string> | undefined;
      try {
        kept = cookie ? await signInBox().open(cookie, SIGN_IN_BINDING) : undefined;
      } catch {
        kept = undefined;
      }
      // The state ties this return to the browser that left; anything else is someone else's return.
      if (!kept || kept.state !== query.state || Number(kept.expires) < now())
        return back(undefined, 'expired');
      const { projectId, name } = kept as { projectId: string; name: string };
      if (query.error) return back(projectId, 'declined', name);
      const found = (await deps.directory.listConnections(projectId)).find(
        (entry) => entry.name === name,
      );
      const signIn = found && signInOf(found.kind);
      if (
        !found ||
        !signIn ||
        found.kind !== kept.kind ||
        (await sha256Hex(JSON.stringify(found.config))) !== kept.config
      )
        return back(projectId, 'changed', name);
      let outcome: ISignInOutcome;
      try {
        outcome = await signIn.complete({
          ...signInEndpoints(ctx),
          name,
          config: found.config,
          secretNames: found.secretNames,
          pending: JSON.parse(kept.pending ?? '{}') as Record<string, string>,
          query,
        });
      } catch (error) {
        deps.report?.(error, 'connection sign-in');
        return back(projectId, 'failed', name);
      }
      try {
        await deps.directory.putConnection(projectId, name, {
          kind: found.kind,
          config: found.config,
          secrets: outcome.secrets,
          ...(outcome.keepSecrets ? { keepSecrets: outcome.keepSecrets } : {}),
        });
      } catch (error) {
        // Such as tokens larger than the account has room for.
        if (!(error instanceof DomainError)) throw error;
        return back(projectId, 'failed', name);
      }
      if (outcome.finish) {
        // The gateway may not read a stored secret, so a step that needs one runs on an executor.
        try {
          await deps.runs.submit(
            await deps.directory.getProject(projectId),
            `connection-sign-in-${newSignInState().slice(0, 32)}`,
            outcome.finish,
          );
        } catch (error) {
          deps.report?.(error, 'connection sign-in');
          // What was stored for that run is dropped, so the connection does not wait for it.
          await deps.directory.putConnection(projectId, name, {
            kind: found.kind,
            config: found.config,
            secrets: {},
            keepSecrets: outcome.keepSecrets ?? [],
          });
          return back(projectId, 'failed', name);
        }
      }
      return back(projectId, 'signed-in', name);
    },
    clientMetadata: (ctx) => {
      // The kit only serves the document; a kind that signs in decides what it says.
      const document = (deps.connectionKinds ?? [])
        .map((kind) => kind.signIn?.clientMetadata)
        .find((describe) => describe !== undefined);
      if (!signInOffered() || !deps.signInSecret || !document)
        throw new DomainError('not_found', 'Sign-in is not offered here');
      return json(
        200,
        document({ ...signInEndpoints(ctx), clientName: deps.clientName ?? 'Platform' }),
      );
    },
    connectionDelete: async (ctx) => {
      await deps.directory.deleteConnection(id(ctx, 'projectId'), ctx.params.name ?? '');
      return json(200, { deleted: true });
    },
    webhookGet: async (ctx) =>
      json(200, webhookView(await webhooks().getWebhook(id(ctx, 'projectId')))),
    webhookPut: async (ctx) => {
      const projectId = id(ctx, 'projectId');
      const { webhook, secret } = await webhooks().putWebhook(
        projectId,
        parsePutWebhook(await body(ctx)),
      );
      return json(200, { ...webhookView(webhook), ...(secret ? { secret } : {}) });
    },
    webhookDelete: async (ctx) => {
      await webhooks().deleteWebhook(id(ctx, 'projectId'));
      return json(200, { deleted: true });
    },
    keyRevoke: async (ctx) =>
      json(200, keyView(await deps.directory.revokeKey(id(ctx, 'projectId'), id(ctx, 'keyId')))),
    projectResourceUsage: (ctx) => resourcesOf(ctx, id(ctx, 'projectId')),
    projectUsage: async (ctx) => {
      return json(200, await usageOf(await deps.directory.getProject(id(ctx, 'projectId'))));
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
    projectRunAnswer: async (ctx) => {
      const found = await deps.directory.getProject(id(ctx, 'projectId'));
      return json(
        200,
        runView(
          await deps.runs.answer(found.id, ctx.params.runId ?? '', parseAnswerRun(await body(ctx))),
        ),
      );
    },
    keyringGet: async () => json(200, await keyring().state()),
    keyringReseal: async () => json(200, await keyring().reseal()),
    backupExport: async () => json(200, await backup().export()),
    backupSize: async (ctx) => {
      if (project(ctx).ownerId !== undefined)
        throw new DomainError('forbidden', 'This route is for the projects of the operator');
      return json(200, await backup().size());
    },
    // A backup may exceed an ordinary request.
    backupRestore: async (ctx) =>
      json(200, {
        counts: await backup().restore(parseBackup(await readJson(ctx.req, MAX_BACKUP_BYTES))),
      }),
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
    projectCapabilities: async (ctx) =>
      json(200, catalogue(await deps.runs.capabilityContext(activeProject(ctx)))),
    remoteBrowserNetwork: (ctx) =>
      json(200, { network: activeProject(ctx).remoteBrowserNetwork ?? 'application' }),
    usage: async (ctx) => json(200, await usageOf(project(ctx))),
    quote: async (ctx) => json(200, await deps.intake.quote(project(ctx).id, month(ctx))),
    resourceUsage: (ctx) => resourcesOf(ctx, project(ctx).id),
    recordResource: async (ctx) =>
      json(
        200,
        await deps.intake.recordResource(project(ctx).id, parseResourceEvent(await body(ctx))),
      ),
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
    // Deleting sweeps too: a run whose executor vanished goes with recovery, and a caller that only
    // repeats this call until nothing is left may be all the traffic there is.
    runDelete: async (ctx) => {
      deps.sweeper?.sweepIfDue();
      return json(200, await deps.runs.discard(project(ctx).id, ctx.params.runId ?? ''));
    },
    runRetire: async (ctx) =>
      json(
        200,
        await deps.runs.retire(
          project(ctx),
          ctx.params.runId ?? '',
          await readRetireRun(ctx.req, maxBodyBytes),
        ),
      ),
    runCancel: async (ctx) =>
      json(200, runView(await deps.runs.cancel(project(ctx).id, ctx.params.runId ?? ''))),
    runAnswer: async (ctx) =>
      json(
        200,
        runView(
          await deps.runs.answer(
            project(ctx).id,
            ctx.params.runId ?? '',
            parseAnswerRun(await body(ctx)),
          ),
        ),
      ),
    endUserRunsDelete: async (ctx) => {
      deps.sweeper?.sweepIfDue();
      return json(
        200,
        await deps.runs.discardOfEndUser(project(ctx).id, ctx.params.endUserId ?? ''),
      );
    },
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
