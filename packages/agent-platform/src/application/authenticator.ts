import type { TRouteAuth } from '../contracts/index.js';
import { DomainError } from '../kernel/errors.js';
import { secretsEqual } from '../kernel/ids.js';
import type { IDirectory } from './faces.js';
import type { IAuthenticator, TPrincipal } from './ports.js';

/** The default authenticator: one operator token, and project keys resolved by the directory. */
export class KeyAuthenticator implements IAuthenticator {
  constructor(
    private readonly directory: Pick<IDirectory, 'resolveKey'>,
    private readonly operatorToken: string,
  ) {
    if (operatorToken.length < 16)
      throw new Error('The operator token must be at least 16 characters');
  }

  async authenticate(authorization: string | null, required: TRouteAuth): Promise<TPrincipal> {
    if (required === 'none') return { kind: 'anonymous' };
    const secret = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    if (required === 'operator') {
      if (secret && (await secretsEqual(secret, this.operatorToken)))
        return { kind: 'operator', subject: 'operator' };
      throw new DomainError('unauthenticated', 'Operator credential required');
    }
    const resolved = secret ? await this.directory.resolveKey(secret) : undefined;
    if (!resolved) throw new DomainError('unauthenticated', 'Invalid API key');
    return { kind: 'project', ...resolved };
  }
}
