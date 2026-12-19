import type { IConnection, IProject } from '../domain/records.js';
import { utf8Length } from '../kernel/body.js';
import { DomainError } from '../kernel/errors.js';
import type { IRunRecords } from './ports.js';

const KIB = 1024;
/** What the connections of one account may take together, as they are stored. */
const MAX_ACCOUNT_CONNECTION_BYTES = 64 * KIB;

const storedBytes = (connection: IConnection | undefined): number =>
  connection ? utf8Length(JSON.stringify(connection)) : 0;

/**
 * Refuses a connection that would take an account past its room. A backup carries every connection in one
 * document, so without this one person's settings, or what a service answers a renewal with, could make
 * the whole directory too large to export. Writing one smaller than it was is never refused.
 */
export async function checkConnectionRoom(
  tx: Pick<IRunRecords, 'ownedConnectionBytes'>,
  project: IProject,
  previous: IConnection | undefined,
  next: IConnection,
): Promise<void> {
  const added = storedBytes(next) - storedBytes(previous);
  if (project.ownerId === undefined || added <= 0) return;
  const total = (await tx.ownedConnectionBytes(project.ownerId)) + added;
  if (total > MAX_ACCOUNT_CONNECTION_BYTES)
    throw new DomainError(
      'quota_exceeded',
      `The connections of all your projects together may take ${MAX_ACCOUNT_CONNECTION_BYTES / KIB} KiB, and this would make them ${Math.ceil(total / KIB)} KiB. Remove one, or shorten its settings or secrets.`,
    );
}
