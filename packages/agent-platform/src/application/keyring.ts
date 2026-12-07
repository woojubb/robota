import type { IKeyringView } from '../contracts/index.js';
import { connectionBinding, webhookBinding } from '../domain/records.js';
import { DomainError } from '../kernel/errors.js';
import { sealedKeyId, type ISecretBox } from '../kernel/secret-box.js';
import type { IDirectoryRecords, ITransactional, IWebhookRecords } from './ports.js';
import type { IKeyring } from './services.js';

type TSealedRecords = Pick<
  IDirectoryRecords,
  'listProjects' | 'listConnections' | 'getConnection' | 'putConnection'
> &
  Pick<IWebhookRecords, 'listWebhooks' | 'getWebhook' | 'putWebhook'>;

/** A stored sealed value and the record it belongs to. */
type TSealed =
  | { kind: 'connection'; projectId: string; name: string; sealed: string }
  | { kind: 'webhook'; projectId: string; sealed: string };

/** Values one reseal moves, so a call stays short. */
const BATCH = 100;

/**
 * Connection and webhook secrets, sealed with the deployment keyring. Resealing opens a value with the
 * key that sealed it and seals it again with the sealing key; the secrets stay the same, so neither the
 * record's version nor what it delivers changes.
 */
export class Keyring implements IKeyring {
  constructor(
    private readonly storage: ITransactional<TSealedRecords>,
    private readonly secretBox?: ISecretBox,
  ) {}

  async state(): Promise<IKeyringView> {
    const box = this.box();
    return { sealingKey: box.sealingKey, byKey: countByKey(await this.sealedValues()) };
  }

  async reseal(): Promise<IKeyringView> {
    const box = this.box();
    const stale = (await this.sealedValues()).filter(
      (value) => sealedKeyId(value.sealed) !== box.sealingKey,
    );
    let attempted = 0;
    let resealed = 0;
    for (const value of stale) {
      if (attempted === BATCH) break;
      const binding =
        value.kind === 'connection'
          ? connectionBinding(value.projectId, value.name)
          : webhookBinding(value.projectId);
      let fresh: string;
      try {
        fresh = await box.seal(await box.open(value.sealed, binding), binding);
      } catch {
        // A key the keyring no longer holds: the value stays counted under it, outside the batch.
        continue;
      }
      attempted += 1;
      // Sealed outside the transaction; written only over the value read, so a secret written since is
      // never replaced by an older one (it was sealed with the sealing key anyway).
      const wrote = await this.storage.transaction(async (tx) => {
        if (value.kind === 'connection') {
          const current = await tx.getConnection(value.projectId, value.name);
          if (current?.sealedSecrets !== value.sealed) return false;
          await tx.putConnection({ ...current, sealedSecrets: fresh });
        } else {
          const current = await tx.getWebhook(value.projectId);
          if (current?.sealedSecret !== value.sealed) return false;
          await tx.putWebhook({ ...current, sealedSecret: fresh });
        }
        return true;
      });
      if (wrote) resealed += 1;
    }
    return { ...(await this.state()), resealed };
  }

  private box(): ISecretBox {
    if (!this.secretBox)
      throw new DomainError('invalid_request', 'This deployment has no connection keyring');
    return this.secretBox;
  }

  private sealedValues(): Promise<TSealed[]> {
    return this.storage.transaction(async (tx) => {
      const values: TSealed[] = [];
      for (const project of await tx.listProjects()) {
        for (const connection of await tx.listConnections(project.id)) {
          if (connection.sealedSecrets !== undefined)
            values.push({
              kind: 'connection',
              projectId: project.id,
              name: connection.name,
              sealed: connection.sealedSecrets,
            });
        }
      }
      for (const webhook of await tx.listWebhooks())
        values.push({
          kind: 'webhook',
          projectId: webhook.projectId,
          sealed: webhook.sealedSecret,
        });
      return values;
    });
  }
}

function countByKey(values: readonly TSealed[]): Record<string, number> {
  const byKey: Record<string, number> = {};
  for (const value of values) {
    const key = sealedKeyId(value.sealed);
    byKey[key] = (byKey[key] ?? 0) + 1;
  }
  return byKey;
}
