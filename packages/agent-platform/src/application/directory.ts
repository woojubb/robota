import { DEFAULT_LIMITS, MEMBER_LIMITS } from '../contracts/defaults.js';
import type { ILimits } from '../contracts/index.js';
import type { IApiKey, IProject } from '../domain/records.js';
import { systemClock, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { newApiKeySecret, newKeyId, newProjectId, sha256Hex } from '../kernel/ids.js';
import type { IDirectoryOptions, IDirectoryRecords, ITransactional } from './ports.js';
import type { IDirectory } from './services.js';

export class Directory implements IDirectory {
  private readonly keyPrefix: string;
  private readonly defaultLimits: ILimits;
  private readonly memberLimits: ILimits;
  private readonly maxProjectsPerAccount: number;
  private readonly newProjectId: () => string;

  constructor(
    private readonly storage: ITransactional<IDirectoryRecords>,
    private readonly clock: TClock = systemClock,
    options: IDirectoryOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? 'sk_';
    this.defaultLimits = options.defaultLimits ?? DEFAULT_LIMITS;
    this.memberLimits = options.memberLimits ?? MEMBER_LIMITS;
    this.maxProjectsPerAccount = options.maxProjectsPerAccount ?? 3;
    this.newProjectId = options.newProjectId ?? newProjectId;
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
}

function requireProject(project: IProject | undefined): IProject {
  if (!project) throw new DomainError('not_found', 'Project not found');
  return project;
}
