import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { access, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { HostError } from '../errors.js';
import {
  assertOwnerOnly,
  ensurePrivateDir,
  isNotFound,
  syncDirectory,
  writeFileAtomic,
} from '../fs-util.js';
import type { IProcessIdentity, IUnitSecrets } from '../runtime/port.js';
import { type IAccountRecord, PROVIDER_REVISION } from './types.js';
import { validateAccountId, validateApiKey } from './validate.js';

export interface IConfirmedCredential {
  instanceGeneration: string;
  credentialGeneration: string;
}

export function credentialsEqual(first: string, second: string): boolean {
  return timingSafeEqual(
    createHash('sha256').update(first).digest(),
    createHash('sha256').update(second).digest(),
  );
}

const SECRET_VERSION = 1;
const KEY_FILENAME = /^([a-z][a-z0-9-]*)\.(?:([a-f0-9-]{36})\.)?json(\.\d+\.[a-f0-9]{8}\.tmp)?$/u;

/**
 * Model keys, one owner-only file per account, apart from the account records so that listing and
 * showing accounts never loads one. A key is read only to start that account's unit.
 */
export class SecretStore {
  private constructor(private readonly dir: string) {}

  static async open(stateDir: string): Promise<SecretStore> {
    const dir = join(stateDir, 'secrets');
    await ensurePrivateDir(dir);
    return new SecretStore(dir);
  }

  private accountPath(id: string, revision?: string): string {
    if (revision !== undefined && !PROVIDER_REVISION.test(revision)) {
      throw new HostError('invalid-input', 'Invalid provider revision');
    }
    return join(
      this.dir,
      revision === undefined
        ? `${validateAccountId(id)}.json`
        : `${validateAccountId(id)}.${revision}.json`,
    );
  }

  private operatorPath(): string {
    return join(this.dir, '..', 'operator-key.json');
  }

  private async write(path: string, modelApiKey: string): Promise<void> {
    validateApiKey(modelApiKey);
    await writeFileAtomic(path, `${JSON.stringify({ version: SECRET_VERSION, modelApiKey })}\n`);
  }

  private async read(path: string, label: string): Promise<string | undefined> {
    let text: string;
    try {
      await assertOwnerOnly(path, label);
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new HostError('store-corrupt', `${label} is not valid JSON`);
    }
    const file = raw as { version?: unknown; modelApiKey?: unknown } | null;
    if (!file || file.version !== SECRET_VERSION || typeof file.modelApiKey !== 'string') {
      throw new HostError('store-corrupt', `${label} is malformed`);
    }
    return file.modelApiKey;
  }

  /** Both atomically renamed, fsynced secret files must survive the host's creation receipt. */
  async syncForCreation(): Promise<void> {
    await syncDirectory(this.dir, true);
  }

  async writeAccountKey(id: string, key: string, revision?: string): Promise<void> {
    await this.write(this.accountPath(id, revision), key);
  }

  async readAccountKey(id: string, revision?: string): Promise<string | undefined> {
    return this.read(this.accountPath(id, revision), `Secret file for ${id}`);
  }

  async hasAccountKey(id: string, revision?: string): Promise<boolean> {
    try {
      await access(this.accountPath(id, revision));
      return true;
    } catch {
      return false;
    }
  }

  private async remove(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }

  async removeAccountKey(id: string, revision?: string): Promise<void> {
    await this.remove(this.accountPath(id, revision));
  }

  /** Includes partial writes left by a previous owner, even without an account record. */
  async hasAccountMaterial(id: string): Promise<boolean> {
    const prefix = validateAccountId(id) + '.';
    return (await readdir(this.dir)).some((name) => name.startsWith(prefix));
  }

  async removeAccountKeys(id: string): Promise<void> {
    const checked = validateAccountId(id);
    await this.remove(join(this.dir, checked + '.agent-token'));
    for (const name of await readdir(this.dir)) {
      if (KEY_FILENAME.exec(name)?.[1] === checked) {
        await this.remove(join(this.dir, name));
      }
    }
  }

  /** Called under the host command lock, when no other command can be staging a key. */
  async pruneUnusedAccountKeys(
    records: readonly IAccountRecord[],
    protectOrphan?: (id: string) => boolean,
  ): Promise<void> {
    const byId = new Map(records.map((record) => [record.id, record]));
    for (const name of await readdir(this.dir)) {
      const match = KEY_FILENAME.exec(name);
      if (!match) continue;
      const [, id, revision, temporary] = match;
      const record = byId.get(id);
      if (!record && protectOrphan?.(id)) continue;
      if (revision === undefined && record?.providerRevision === undefined) continue;
      if (revision !== undefined && !PROVIDER_REVISION.test(revision)) continue;
      if (temporary || record?.keySource !== 'account' || record.providerRevision !== revision) {
        await this.remove(join(this.dir, name));
      }
    }
  }

  async writeOperatorKey(key: string): Promise<void> {
    await this.write(this.operatorPath(), key);
  }

  async hasOperatorKey(): Promise<boolean> {
    try {
      await access(this.operatorPath());
      return true;
    } catch {
      return false;
    }
  }

  async createAgentToken(id: string): Promise<void> {
    await writeFileAtomic(
      join(this.dir, validateAccountId(id) + '.agent-token'),
      randomBytes(32).toString('hex'),
    );
  }

  agentToken(id: string, revision: string): Promise<string> {
    return this.signInstance(id, 'basic-v1:' + revision);
  }

  archiveProof(record: IAccountRecord, contentSha256: string): Promise<string> {
    return this.signInstance(
      record.id,
      JSON.stringify([
        'backup-v1',
        record.id,
        record.projectBinding ?? null,
        record.createdAt,
        contentSha256,
      ]),
    );
  }

  async credentialProof(record: IAccountRecord, modelKey: string): Promise<IConfirmedCredential> {
    const key = await this.instanceKey(record.id);
    const subject = [record.id, record.projectId, record.projectBinding, record.createdAt];
    const proof = (domain: string, parts: readonly string[]) =>
      createHmac('sha256', key)
        .update(JSON.stringify([domain, subject, parts]))
        .digest('hex');
    return {
      instanceGeneration: proof('instance-generation-v1', []),
      credentialGeneration: proof('provider-credential-v1', [record.keySource, modelKey]),
    };
  }

  processProof(id: string, process: IProcessIdentity): Promise<string> {
    return this.signInstance(
      id,
      JSON.stringify(['runtime-generation-v1', process.containerId, process.startedAt]),
    );
  }

  private async signInstance(id: string, payload: string): Promise<string> {
    return createHmac('sha256', await this.instanceKey(id))
      .update(payload)
      .digest('hex');
  }

  private async instanceKey(id: string): Promise<Buffer> {
    const path = join(this.dir, validateAccountId(id) + '.agent-token');
    await assertOwnerOnly(path, 'Agent signing key');
    const token = await readFile(path, 'utf8');
    if (!/^[a-f0-9]{64}$/u.test(token))
      throw new HostError('store-corrupt', 'Invalid agent signing key');
    return Buffer.from(token, 'hex');
  }

  /** The secrets a unit of this account is started with, by the account's key source. */
  async resolve(record: IAccountRecord): Promise<IUnitSecrets> {
    const secrets: IUnitSecrets =
      record.release?.current.contract === 'basic-v1'
        ? { agentToken: await this.agentToken(record.id, record.release.revision) }
        : {};
    if (record.keySource === 'none') return secrets;
    const key =
      record.keySource === 'account'
        ? await this.readAccountKey(record.id, record.providerRevision)
        : await this.read(this.operatorPath(), 'Operator key file');
    if (key === undefined) {
      throw new HostError(
        'secret-missing',
        record.keySource === 'account'
          ? `The model key of ${record.id} is missing from the store`
          : 'The operator-wide model key is not set',
      );
    }
    return { ...secrets, modelApiKey: key };
  }
}
