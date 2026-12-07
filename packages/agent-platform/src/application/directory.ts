import { DEFAULT_LIMITS, MEMBER_LIMITS } from '../contracts/defaults.js';
import { CONNECTION_NAME_PATTERN, type ILimits } from '../contracts/index.js';
import {
  connectionBinding,
  nextConnectionUpdate,
  summarizeConnection,
  type IApiKey,
  type IConnection,
  type IProject,
  type TConnectionSummary,
} from '../domain/records.js';
import { systemClock, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { newApiKeySecret, newKeyId, newProjectId, sha256Hex } from '../kernel/ids.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import type { IDirectoryOptions, IDirectoryRecords, ITransactional } from './ports.js';
import type { IDirectory } from './services.js';

export class Directory implements IDirectory {
  private readonly keyPrefix: string;
  private readonly defaultLimits: ILimits;
  private readonly memberLimits: ILimits;
  private readonly maxProjectsPerAccount: number;
  private readonly maxConnectionsPerProject: number;
  private readonly newProjectId: () => string;
  private readonly secretBox: ISecretBox | undefined;

  constructor(
    private readonly storage: ITransactional<IDirectoryRecords>,
    private readonly clock: TClock = systemClock,
    options: IDirectoryOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? 'sk_';
    this.defaultLimits = options.defaultLimits ?? DEFAULT_LIMITS;
    this.memberLimits = options.memberLimits ?? MEMBER_LIMITS;
    this.maxProjectsPerAccount = options.maxProjectsPerAccount ?? 3;
    this.maxConnectionsPerProject = options.maxConnectionsPerProject ?? 20;
    this.newProjectId = options.newProjectId ?? newProjectId;
    this.secretBox = options.secretBox;
  }

  async createProject(
    name: string,
    limits?: Partial<ILimits>,
    ownerId?: string,
  ): Promise<IProject> {
    const project: IProject = {
      id: this.newProjectId(),
      name,
      status: 'active',
      limits: { ...(ownerId ? this.memberLimits : this.defaultLimits), ...limits },
      createdAt: this.clock().toISOString(),
      ...(ownerId ? { ownerId } : {}),
    };
    await this.storage.transaction(async (tx) => {
      // The cap is checked in the same transaction as the write, so parallel creates cannot pass it.
      if (ownerId && (await tx.listProjectsByOwner(ownerId)).length >= this.maxProjectsPerAccount) {
        throw new DomainError(
          'quota_exceeded',
          `An account can own at most ${this.maxProjectsPerAccount} projects`,
        );
      }
      await tx.putProject(project);
    });
    return project;
  }

  listProjects(ownerId?: string): Promise<IProject[]> {
    return this.storage.transaction((tx) =>
      ownerId ? tx.listProjectsByOwner(ownerId) : tx.listProjects(),
    );
  }

  getProject(id: string): Promise<IProject> {
    return this.storage.transaction(async (tx) => requireProject(await tx.getProject(id)));
  }

  setLimits(id: string, limits: Partial<ILimits>): Promise<IProject> {
    return this.storage.transaction(async (tx) => {
      const project = requireProject(await tx.getProject(id));
      const next = { ...project, limits: { ...project.limits, ...limits } };
      await tx.putProject(next);
      return next;
    });
  }

  setStatus(id: string, status: IProject['status']): Promise<IProject> {
    return this.storage.transaction(async (tx) => {
      const next = { ...requireProject(await tx.getProject(id)), status };
      await tx.putProject(next);
      return next;
    });
  }

  async issueKey(projectId: string, label: string): Promise<{ key: IApiKey; secret: string }> {
    const secret = newApiKeySecret(this.keyPrefix);
    const key: IApiKey = {
      id: newKeyId(),
      projectId,
      label,
      digest: await sha256Hex(secret),
      prefix: secret.slice(0, this.keyPrefix.length + 5),
      createdAt: this.clock().toISOString(),
    };
    await this.storage.transaction(async (tx) => {
      requireProject(await tx.getProject(projectId));
      await tx.putKey(key);
    });
    return { key, secret };
  }

  listKeys(projectId: string): Promise<IApiKey[]> {
    return this.storage.transaction(async (tx) => {
      requireProject(await tx.getProject(projectId));
      return tx.listKeys(projectId);
    });
  }

  revokeKey(projectId: string, keyId: string): Promise<IApiKey> {
    return this.storage.transaction(async (tx) => {
      const key = await tx.getKey(projectId, keyId);
      if (!key) throw new DomainError('not_found', 'Key not found');
      if (key.revokedAt !== undefined) return key;
      const revoked = { ...key, revokedAt: this.clock().toISOString() };
      await tx.putKey(revoked);
      return revoked;
    });
  }

  async resolveKey(secret: string): Promise<{ project: IProject; key: IApiKey } | undefined> {
    const digest = await sha256Hex(secret);
    return this.storage.transaction(async (tx) => {
      const key = await tx.findKeyByDigest(digest);
      if (!key || key.revokedAt !== undefined) return undefined;
      const project = await tx.getProject(key.projectId);
      return project ? { project, key } : undefined;
    });
  }

  listConnections(projectId: string): Promise<TConnectionSummary[]> {
    return this.storage.transaction(async (tx) => {
      requireProject(await tx.getProject(projectId));
      return (await tx.listConnections(projectId)).map(summarizeConnection);
    });
  }

  async putConnection(
    projectId: string,
    name: string,
    input: { kind: string; config: Record<string, unknown>; secrets?: Record<string, string> },
  ): Promise<TConnectionSummary> {
    if (!CONNECTION_NAME_PATTERN.test(name)) {
      throw new DomainError(
        'invalid_request',
        'A connection name is a lowercase letter, then lowercase letters, digits or -, at most 32',
      );
    }
    // Secrets are sealed before the transaction, so no plaintext reaches storage or waits inside it.
    const given = input.secrets;
    let sealed: Pick<IConnection, 'secretNames' | 'sealedSecrets'> | undefined;
    if (given !== undefined) {
      const secretNames = Object.keys(given).sort();
      if (secretNames.length === 0) sealed = { secretNames };
      else if (!this.secretBox) {
        throw new DomainError(
          'invalid_request',
          'This deployment has no connection keyring, so it cannot store connection secrets',
        );
      } else {
        sealed = {
          secretNames,
          sealedSecrets: await this.secretBox.seal(given, connectionBinding(projectId, name)),
        };
      }
    }
    const now = this.clock().toISOString();
    return this.storage.transaction(async (tx) => {
      requireProject(await tx.getProject(projectId));
      const existing = await tx.getConnection(projectId, name);
      if (
        !existing &&
        (await tx.listConnections(projectId)).length >= this.maxConnectionsPerProject
      ) {
        throw new DomainError(
          'invalid_request',
          `A project can define at most ${this.maxConnectionsPerProject} connections`,
        );
      }
      // Secrets are written, never read back, so a form that does not resend them keeps them.
      const kept =
        existing?.kind === input.kind
          ? {
              secretNames: existing.secretNames,
              ...(existing.sealedSecrets !== undefined
                ? { sealedSecrets: existing.sealedSecrets }
                : {}),
            }
          : { secretNames: [] };
      const secrets = sealed ?? kept;
      const connection: IConnection = {
        projectId,
        name,
        kind: input.kind,
        config: input.config,
        secretNames: secrets.secretNames,
        ...(secrets.sealedSecrets !== undefined ? { sealedSecrets: secrets.sealedSecrets } : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: nextConnectionUpdate(now, existing?.updatedAt),
      };
      await tx.putConnection(connection);
      return summarizeConnection(connection);
    });
  }

  deleteConnection(projectId: string, name: string): Promise<void> {
    return this.storage.transaction(async (tx) => {
      requireProject(await tx.getProject(projectId));
      if (!(await tx.getConnection(projectId, name)))
        throw new DomainError('not_found', 'Connection not found');
      await tx.deleteConnection(projectId, name);
    });
  }
}

function requireProject(project: IProject | undefined): IProject {
  if (!project) throw new DomainError('not_found', 'Project not found');
  return project;
}
