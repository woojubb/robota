import { DomainError } from '../kernel/errors.js';

/** Connection secrets, backups and their management routes require an installed keyring. */
export function requireKeyring<T>(service: T | undefined): T {
  if (!service)
    throw new DomainError('invalid_request', 'This deployment has no connection keyring');
  return service;
}
