import type { IAccountView } from '../contracts/index.js';
import { DomainError } from '../kernel/errors.js';
import { accountView } from './accounts.js';
import type { IAccess, IAuthorizer, TPrincipal } from './ports.js';
import type { IDirectory } from './services.js';

export function accountPrincipal(account: IAccountView): TPrincipal {
  return {
    kind: 'account',
    account: accountView(account),
    admin: account.role === 'admin',
    subject: `account:${account.id}`,
    claims: {},
  };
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
