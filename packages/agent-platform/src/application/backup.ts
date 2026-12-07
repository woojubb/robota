import type { IBackupView } from '../contracts/index.js';
import { MAX_BACKUP_BYTES } from '../contracts/internal.js';
import {
  RECORD_SCHEMA_VERSION,
  type IAccount,
  type IApiKey,
  type IConnection,
  type IProject,
  type IWebhook,
} from '../domain/records.js';
import { DomainError } from '../kernel/errors.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import type { IRecordStorage } from './ports.js';
import type { IBackup } from './services.js';

/** What a backup holds: who may sign in, and every project with its keys, connections and webhook. */
interface IDirectoryDocument {
  accounts: IAccount[];
  projects: IProject[];
  keys: IApiKey[];
  connections: Omit<IConnection, 'renewal'>[];
  webhooks: Pick<
    IWebhook,
    'projectId' | 'url' | 'events' | 'sealedSecret' | 'createdAt' | 'updatedAt'
  >[];
}

const BINDING = 'backup:directory';
/** Records are restored as they were stored, so a backup restores only where they have the same shape. */
const FORMAT = `robota-directory@${RECORD_SCHEMA_VERSION}`;

/**
 * The directory as one document sealed with the deployment keyring, so a gateway that carries it holds
 * no credential, not even a sealed one, and only a data host with the same keyring restores it. Runs,
 * their events and usage are not part of it.
 */
export class Backup implements IBackup {
  constructor(
    private readonly storage: IRecordStorage,
    private readonly secretBox?: ISecretBox,
  ) {}

  async export(): Promise<IBackupView> {
    const box = this.box();
    const document = await this.storage.transaction(async (tx): Promise<IDirectoryDocument> => {
      const projects = await tx.listProjects();
      const keys: IApiKey[] = [];
      const connections: IDirectoryDocument['connections'] = [];
      for (const project of projects) {
        keys.push(...(await tx.listKeys(project.id)));
        // A renewal in flight belongs to a run, which a backup does not hold.
        for (const { renewal: _held, ...connection } of await tx.listConnections(project.id))
          connections.push(connection);
      }
      const webhooks = (await tx.listWebhooks()).map(
        ({ projectId, url, events, sealedSecret, createdAt, updatedAt }) => ({
          projectId,
          url,
          events,
          sealedSecret,
          createdAt,
          updatedAt,
        }),
      );
      return { accounts: await tx.listAccounts(), projects, keys, connections, webhooks };
    });
    const backup = {
      format: FORMAT,
      counts: countsOf(document),
      sealed: await box.seal({ directory: JSON.stringify(document) }, BINDING),
    };
    // Refused now rather than when it is needed: a restore could not take it.
    if (JSON.stringify(backup).length > MAX_BACKUP_BYTES)
      throw new DomainError('payload_too_large', 'The directory is larger than a restore accepts');
    return backup;
  }

  async restore(backup: IBackupView): Promise<IBackupView['counts']> {
    const box = this.box();
    if (backup.format !== FORMAT) throw new DomainError('invalid_request', `A backup is ${FORMAT}`);
    let document: IDirectoryDocument;
    try {
      document = JSON.parse((await box.open(backup.sealed, BINDING)).directory ?? '');
    } catch {
      throw new DomainError('invalid_request', 'This backup does not open with this keyring');
    }
    await this.storage.transaction(async (tx) => {
      if ((await tx.listAccounts()).length > 0 || (await tx.listProjects()).length > 0)
        throw new DomainError('invalid_request', 'A backup restores only into an empty deployment');
      // Event numbers start over here, so each webhook delivers from this deployment's next event.
      const after = await tx.lastEventSeq();
      for (const account of document.accounts) await tx.putAccount(account);
      for (const project of document.projects) await tx.putProject(project);
      for (const key of document.keys) await tx.putKey(key);
      for (const connection of document.connections) await tx.putConnection(connection);
      for (const webhook of document.webhooks)
        await tx.putWebhook({ ...webhook, after, failures: 0 });
    });
    return countsOf(document);
  }

  private box(): ISecretBox {
    if (!this.secretBox)
      throw new DomainError('invalid_request', 'This deployment has no connection keyring');
    return this.secretBox;
  }
}

function countsOf(document: IDirectoryDocument): IBackupView['counts'] {
  return {
    accounts: document.accounts.length,
    projects: document.projects.length,
    keys: document.keys.length,
    connections: document.connections.length,
    webhooks: document.webhooks.length,
  };
}
