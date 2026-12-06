import type { TRouteAuth } from '../contracts/index.js';
import type { IApiKey, IProject } from '../domain/records.js';
import { DomainError } from '../kernel/errors.js';
import { secretsEqual } from '../kernel/ids.js';
import type { IDirectory } from './faces.js';

export type TPrincipal =
  | { kind: 'anonymous' }
  | { kind: 'operator' }
  | { kind: 'project'; project: IProject; key: IApiKey };

/** Turns a presented credential into a principal and checks it against what the route requires. */
export class Authenticator {
  constructor(
    private readonly directory: Pick<IDirectory, 'resolveKey'>,
    private readonly operatorToken: string,
  ) {}

  async authenticate(authorization: string | null, required: TRouteAuth): Promise<TPrincipal> {
    if (required === 'none') return { kind: 'anonymous' };
    const secret = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1];
    if (required === 'operator') {
      if (secret && secretsEqual(secret, this.operatorToken)) return { kind: 'operator' };
      throw new DomainError('unauthenticated', 'Operator credential required');
    }
    const resolved = secret ? await this.directory.resolveKey(secret) : undefined;
    if (!resolved) throw new DomainError('unauthenticated', 'Invalid API key');
    return { kind: 'project', ...resolved };
  }
}
