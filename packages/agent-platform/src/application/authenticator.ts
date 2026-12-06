import { DomainError } from '../kernel/errors.js';
import { secretsEqual } from '../kernel/ids.js';
import type { IAccess, IAuthenticator, IAuthorizer, TPrincipal } from './ports.js';
import type { IDirectory } from './services.js';

function bearer(req: Request): string | undefined {
  return /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
}

/** The default authenticator: bearer operator tokens (several, for rotation) and project keys. */
export class KeyAuthenticator implements IAuthenticator {
  constructor(
    private readonly directory: Pick<IDirectory, 'resolveKey'>,
    private readonly operatorTokens: readonly string[],
  ) {
    if (operatorTokens.length === 0 || operatorTokens.some((token) => token.length < 16)) {
      throw new Error('Operator tokens must be given and at least 16 characters long');
    }
  }

  async authenticate(req: Request): Promise<TPrincipal> {
    const secret = bearer(req);
    if (!secret) return { kind: 'anonymous' };
    for (const token of this.operatorTokens) {
      if (await secretsEqual(secret, token))
        return { kind: 'operator', subject: 'operator', claims: {} };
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
