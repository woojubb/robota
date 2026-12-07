import { DomainError } from '../kernel/errors.js';
import { hmacSign, secretsEqual } from '../kernel/ids.js';
import type { IAccess, IAuthenticator, IAuthorizer, ISessions, TPrincipal } from './ports.js';
import type { IAccounts, IAccountState, IDirectory } from './services.js';

function bearer(req: Request): string | undefined {
  return /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
}

/** A cookie's value from a request, or undefined. */
export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * Whether the browser says the request comes from the page's own origin. `Sec-Fetch-Site` is set by the
 * browser and cannot be forged by a page, and it survives a proxy that rewrites the scheme or host;
 * without it, the `Origin` must match the URL the gateway sees.
 */
function sameOrigin(req: Request): boolean {
  const site = req.headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin';
  return req.headers.get('origin') === new URL(req.url).origin;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const OPERATOR: TPrincipal = { kind: 'operator', subject: 'operator', claims: {} };

export interface IKeyAuthenticatorOptions {
  /** Accounts that sign in with a password; with a session secret they enable browser sign-in. */
  accounts?: Pick<IAccounts, 'verify' | 'get'>;
  /** Signs browser sessions (at least 32 characters); without it no sign-in is offered. */
  sessionSecret?: string;
  /** How long a browser session lasts. */
  sessionSeconds?: number;
  now?: () => number;
}

function accountPrincipal(account: IAccountState): TPrincipal {
  const { sessionVersion: _version, ...view } = account;
  return {
    kind: 'account',
    account: view,
    admin: account.role === 'admin',
    subject: `account:${account.id}`,
    claims: {},
  };
}

/**
 * The default authenticator: bearer operator tokens (several, for rotation), project keys, and browser
 * sessions of accounts. A session names its account and the account's session version and is signed
 * with the deployment's secret, so it needs no storage and a password change ends it.
 */
export class KeyAuthenticator implements IAuthenticator, ISessions {
  readonly cookieName = 'platform_session';
  readonly maxAgeSeconds: number;
  private readonly now: () => number;
  private readonly accounts: Pick<IAccounts, 'verify' | 'get'> | undefined;
  private readonly sessionSecret: string | undefined;

  constructor(
    private readonly directory: Pick<IDirectory, 'resolveKey'>,
    private readonly operatorTokens: readonly string[],
    options: IKeyAuthenticatorOptions = {},
  ) {
    if (operatorTokens.length === 0 || operatorTokens.some((token) => token.length < 16)) {
      throw new Error('Operator tokens must be given and at least 16 characters long');
    }
    if (options.sessionSecret !== undefined && options.sessionSecret.length < 32) {
      throw new Error('A session secret must be at least 32 characters long');
    }
    this.maxAgeSeconds = options.sessionSeconds ?? 12 * 60 * 60;
    this.now = options.now ?? Date.now;
    this.accounts = options.accounts;
    this.sessionSecret = options.accounts ? options.sessionSecret : undefined;
  }

  /** Whether browser sign-in is offered: accounts and a session secret are both configured. */
  get offered(): boolean {
    return this.sessionSecret !== undefined;
  }

  async open(email: string, password: string) {
    if (!this.offered || !this.accounts) return undefined;
    const account = await this.accounts.verify(email, password);
    return account ? { value: await this.issue(account), account } : undefined;
  }

  async issue(account: IAccountState): Promise<string> {
    const expires = this.now() + this.maxAgeSeconds * 1000;
    const claim = `${account.id}.${account.sessionVersion}.${expires}`;
    return `${claim}.${await hmacSign(this.sessionSecret ?? '', `account-session.${claim}`)}`;
  }

  async authenticate(req: Request): Promise<TPrincipal> {
    const secret = bearer(req);
    if (!secret) return this.fromSession(req);
    for (const token of this.operatorTokens) {
      if (await secretsEqual(secret, token)) return OPERATOR;
    }
    const resolved = await this.directory.resolveKey(secret);
    if (!resolved) throw new DomainError('unauthenticated', 'Invalid credential');
    return {
      kind: 'project',
      project: resolved.project,
      keyId: resolved.key.id,
      subject: `key:${resolved.key.id}`,
      claims: {},
    };
  }

  private async fromSession(req: Request): Promise<TPrincipal> {
    const value = readCookie(req, this.cookieName);
    if (!value || !this.offered || !this.accounts) return { kind: 'anonymous' };
    const [id = '', version = '', expires = '', signature = ''] = value.split('.');
    const claim = `${id}.${version}.${expires}`;
    const signed =
      /^\d+$/.test(expires) &&
      Number(expires) > this.now() &&
      (await secretsEqual(
        signature,
        await hmacSign(this.sessionSecret ?? '', `account-session.${claim}`),
      ));
    // An expired, foreign or outdated session is no session: the caller is asked to sign in again.
    if (!signed) return { kind: 'anonymous' };
    const account = await this.accounts.get(id);
    if (!account || account.status !== 'active' || String(account.sessionVersion) !== version) {
      return { kind: 'anonymous' };
    }
    // A cookie travels with any request the browser makes, so a state change must come from this origin.
    if (!SAFE_METHODS.has(req.method) && !sameOrigin(req)) {
      throw new DomainError('forbidden', 'A session can change state only from its own origin');
    }
    return accountPrincipal(account);
  }
}

/** Operators and admin accounts hold every operating power. */
export const isAdmin = (principal: TPrincipal): boolean =>
  principal.kind === 'operator' || (principal.kind === 'account' && principal.admin);

/**
 * The default authorizer. A route names the least principal it needs: an operator (or admin account), a
 * signed-in account for its own projects, or a project key for its own project. Another account's
 * project is answered as not found, so its existence does not leak.
 */
export function createRouteAuthorizer(
  directory: Pick<IDirectory, 'getProject' | 'listProjects'>,
): IAuthorizer {
  return {
    async authorize(principal: TPrincipal, access: IAccess) {
      if (access.auth === 'none') return;
      if (principal.kind === 'anonymous')
        throw new DomainError('unauthenticated', 'A credential is required');
      if (access.auth === 'operator') {
        if (!isAdmin(principal)) throw new DomainError('forbidden', 'This route is for operators');
        return;
      }
      if (access.auth === 'account') {
        if (isAdmin(principal)) return;
        if (principal.kind !== 'account')
          throw new DomainError('forbidden', 'This route is for signed-in accounts');
        if (access.projectId !== undefined) {
          const project = await directory.getProject(access.projectId);
          if (project.ownerId !== principal.account.id)
            throw new DomainError('not_found', 'Project not found');
        }
        return;
      }
      if (principal.kind !== 'project')
        throw new DomainError('forbidden', 'This route is for project keys');
      if (access.projectId !== undefined && access.projectId !== principal.project.id) {
        throw new DomainError('forbidden', 'Not your project');
      }
    },
    async visibleProjects(principal: TPrincipal) {
      if (principal.kind !== 'account' || principal.admin) return undefined;
      return (await directory.listProjects(principal.account.id)).map((project) => project.id);
    },
  };
}
