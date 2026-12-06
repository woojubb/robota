import { DomainError } from '../kernel/errors.js';
import { hmacSign, secretsEqual } from '../kernel/ids.js';
import type { IAccess, IAuthenticator, IAuthorizer, ISessions, TPrincipal } from './ports.js';
import type { IDirectory } from './services.js';

function bearer(req: Request): string | undefined {
  return /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
}

function cookie(req: Request, name: string): string | undefined {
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
  /** Whether a session cookie signs a request in; off for a host that serves machines only. */
  acceptSessions?: boolean;
  /** How long a browser session lasts. */
  sessionSeconds?: number;
  now?: () => number;
}

/**
 * The default authenticator: bearer operator tokens (several, for rotation), project keys, and browser
 * sessions opened with an operator token. A session is its expiry signed with an operator token, so it
 * needs no storage and rotating the token ends it.
 */
export class KeyAuthenticator implements IAuthenticator, ISessions {
  readonly cookieName = 'platform_session';
  readonly maxAgeSeconds: number;
  private readonly now: () => number;
  private readonly acceptSessions: boolean;

  constructor(
    private readonly directory: Pick<IDirectory, 'resolveKey'>,
    private readonly operatorTokens: readonly string[],
    options: IKeyAuthenticatorOptions = {},
  ) {
    if (operatorTokens.length === 0 || operatorTokens.some((token) => token.length < 16)) {
      throw new Error('Operator tokens must be given and at least 16 characters long');
    }
    this.maxAgeSeconds = options.sessionSeconds ?? 12 * 60 * 60;
    this.now = options.now ?? Date.now;
    this.acceptSessions = options.acceptSessions ?? true;
  }

  async open(credential: string): Promise<string | undefined> {
    if (!this.acceptSessions) return undefined;
    for (const token of this.operatorTokens) {
      if (await secretsEqual(credential, token)) {
        const expires = this.now() + this.maxAgeSeconds * 1000;
        return `${expires}.${await hmacSign(token, `operator-session.${expires}`)}`;
      }
    }
    return undefined;
  }

  async authenticate(req: Request): Promise<TPrincipal> {
    const secret = bearer(req);
    if (!secret) return this.acceptSessions ? this.fromSession(req) : { kind: 'anonymous' };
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
    const value = cookie(req, this.cookieName);
    if (!value) return { kind: 'anonymous' };
    const [expires = '', signature = ''] = value.split('.');
    let valid = false;
    if (/^\d+$/.test(expires) && Number(expires) > this.now()) {
      for (const token of this.operatorTokens) {
        if (await secretsEqual(signature, await hmacSign(token, `operator-session.${expires}`)))
          valid = true;
      }
    }
    // An expired or foreign session is no session: the caller is asked to sign in again.
    if (!valid) return { kind: 'anonymous' };
    // A cookie travels with any request the browser makes, so a state change must come from this origin.
    if (!SAFE_METHODS.has(req.method) && !sameOrigin(req)) {
      throw new DomainError('forbidden', 'A session can change state only from its own origin');
    }
    return OPERATOR;
  }
}

/** The default authorizer: a route's required principal, and a project only for its own project. */
export const routeAuthorizer: IAuthorizer = {
  async authorize(principal: TPrincipal, access: IAccess) {
    if (access.auth === 'none') return;
    if (principal.kind === 'anonymous')
      throw new DomainError('unauthenticated', 'A credential is required');
    if (access.auth === 'operator' && principal.kind !== 'operator') {
      throw new DomainError('forbidden', 'This route is for operators');
    }
    if (access.auth === 'project') {
      if (principal.kind !== 'project')
        throw new DomainError('forbidden', 'This route is for project keys');
      if (access.projectId !== undefined && access.projectId !== principal.project.id) {
        throw new DomainError('forbidden', 'Not your project');
      }
    }
  },
};
