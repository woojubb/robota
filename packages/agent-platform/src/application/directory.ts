import { DEFAULT_LIMITS, MEMBER_LIMITS, MEMBER_PROJECTS } from '../contracts/defaults.js';
import {
  CONNECTION_NAME_PATTERN,
  type ILimits,
  type TRemoteBrowserNetwork,
} from '../contracts/index.js';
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
import type {
  IAccountRecords,
  IDirectoryOptions,
  IDirectoryRecords,
  IRunRecords,
  ITransactional,
} from './ports.js';
import { checkConnectionRoom } from './connection-room.js';
import type { IDirectory } from './services.js';

/** Keys of one project that open it, and all it ever had: each stays listed after it is revoked. */
const MAX_ACTIVE_KEYS = 20;
const MAX_KEYS = 200;

export class Directory implements IDirectory {
  private readonly keyPrefix: string;
  private readonly defaultLimits: ILimits;
  private readonly memberLimits: ILimits;
  private readonly reserved: IDirectoryOptions['reserved'];
  private readonly maxProjectsPerAccount: number;
  private readonly maxConnectionsPerProject: number;
  private readonly lockConnectionKinds: boolean;
  private readonly newProjectId: () => string;
  private readonly secretBox: ISecretBox | undefined;
  private readonly onProjectRemoved: ((projectId: string) => void) | undefined;

  constructor(
    private readonly storage: ITransactional<
      IDirectoryRecords &
        Pick<IAccountRecords, 'getAccount'> &
        Pick<IRunRecords, 'ownedConnectionBytes'>
    >,
    private readonly clock: TClock = systemClock,
    options: IDirectoryOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? 'sk_';
    this.defaultLimits = options.defaultLimits ?? DEFAULT_LIMITS;
    this.reserved = options.reserved;
    this.memberLimits = options.memberLimits ?? MEMBER_LIMITS;
    this.maxProjectsPerAccount = options.maxProjectsPerAccount ?? MEMBER_PROJECTS;
    this.maxConnectionsPerProject = options.maxConnectionsPerProject ?? 20;
    this.lockConnectionKinds = options.lockConnectionKinds ?? false;
    this.newProjectId = options.newProjectId ?? newProjectId;
    this.secretBox = options.secretBox;
    this.onProjectRemoved = options.onProjectRemoved;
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
      if (ownerId && (await tx.getAccount(ownerId))?.status === 'disabled')
        throw new DomainError('forbidden', 'This account is disabled');
      // The cap is checked in the same transaction as the write, so parallel creates cannot pass it.
      if (ownerId && (await tx.listProjectsByOwner(ownerId)).length >= this.maxProjectsPerAccount) {
        throw new DomainError(
          'quota_exceeded',
          `An account can own at most ${this.maxProjectsPerAccount} projects`,
        );
      }
      await tx.putProject(project);
    });
    return this.present(project);
  }

  /** Only project responses carry an allocation. Mutations and backups read the original record. */
  private present(project: IProject): IProject {
    const grant = project.ownerId ? this.reserved?.(project.ownerId, project.id) : undefined;
    if (!grant) return project;
    const { units, concurrent } = grant.project;
    return {
      ...project,
      effectiveLimits: { dailyUnitLimit: units, maxConcurrentRuns: concurrent },
    };
  }

  async listProjects(ownerId?: string): Promise<IProject[]> {
    const projects = await this.storage.transaction((tx) =>
      ownerId ? tx.listProjectsByOwner(ownerId) : tx.listProjects(),
    );
    return projects.map((project) => this.present(project));
  }

  getProject(id: string): Promise<IProject> {
    return this.storage.transaction(async (tx) =>
      this.present(requireProject(await tx.getProject(id))),
    );
  }

  setLimits(id: string, limits: Partial<ILimits>): Promise<IProject> {
    return this.storage.transaction(async (tx) => {
      const project = requireProject(await tx.getProject(id));
      const next = { ...project, limits: { ...project.limits, ...limits } };
      await tx.putProject(next);
      return this.present(next);
    });
  }

  setRemoteBrowserNetwork(id: string, network: TRemoteBrowserNetwork): Promise<IProject> {
    return this.updateProject(id, { remoteBrowserNetwork: network });
  }

  setStatus(id: string, status: IProject['status']): Promise<IProject> {
    return this.updateProject(id, { status });
  }

  private updateProject(
    id: string,
    changes: Partial<Pick<IProject, 'status' | 'remoteBrowserNetwork'>>,
  ): Promise<IProject> {
    return this.storage.transaction(async (tx) => {
      const next = { ...requireProject(await tx.getProject(id)), ...changes };
      await tx.putProject(next);
      return this.present(next);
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
      const keys = await tx.listKeys(projectId);
      if (keys.length >= MAX_KEYS)
        throw new DomainError(
          'quota_exceeded',
          `A project can have at most ${MAX_KEYS} keys, revoked ones included; make another project`,
        );
      if (keys.filter((one) => one.revokedAt === undefined).length >= MAX_ACTIVE_KEYS)
        throw new DomainError(
          'quota_exceeded',
          `A project can have at most ${MAX_ACTIVE_KEYS} active keys; revoke one that is not used`,
        );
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
      if (!project) return undefined;
      const owner = project.ownerId ? await tx.getAccount(project.ownerId) : undefined;
      return owner?.status === 'disabled' ? undefined : { project, key };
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
    input: {
      kind: string;
      config: Record<string, unknown>;
      secrets?: Record<string, string>;
      keepSecrets?: readonly string[];
    },
  ): Promise<TConnectionSummary> {
    if (!CONNECTION_NAME_PATTERN.test(name)) {
      throw new DomainError(
        'invalid_request',
        'A connection name is a lowercase letter, then lowercase letters, digits or -, at most 32',
      );
    }
    const keep = input.secrets !== undefined ? (input.keepSecrets ?? []) : [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // Secrets kept from the stored ones are opened here, on the data host, and sealed again with the
      // new ones; the save then holds only if the connection is still the version they came from.
      const base =
        keep.length > 0 ? await this.keptSecrets(projectId, name, input.kind, keep) : undefined;
      const saved = await this.writeConnection(
        projectId,
        name,
        input,
        input.secrets && { ...base?.secrets, ...input.secrets },
        base && { version: base.version },
      );
      if (saved) return saved;
    }
    throw new DomainError('internal', 'The connection kept changing while it was saved');
  }

  private async keptSecrets(
    projectId: string,
    name: string,
    kind: string,
    names: readonly string[],
  ): Promise<{ version: string | undefined; secrets: Record<string, string> }> {
    const existing = await this.storage.transaction((tx) => tx.getConnection(projectId, name));
    const version = existing?.updatedAt;
    if (existing?.kind !== kind || existing.sealedSecrets === undefined || !this.secretBox)
      return { version, secrets: {} };
    const opened = await this.secretBox.open(
      existing.sealedSecrets,
      connectionBinding(projectId, name),
    );
    return {
      version,
      secrets: Object.fromEntries(
        names.flatMap((key) => (opened[key] !== undefined ? [[key, opened[key]]] : [])),
      ),
    };
  }

  /** Resolves undefined when `expected` names a version the connection has moved on from. */
  private async writeConnection(
    projectId: string,
    name: string,
    input: { kind: string; config: Record<string, unknown> },
    given: Record<string, string> | undefined,
    expected: { version: string | undefined } | undefined,
  ): Promise<TConnectionSummary | undefined> {
    // Secrets are sealed before the transaction, so no plaintext reaches storage or waits inside it.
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
      const project = requireProject(await tx.getProject(projectId));
      const existing = await tx.getConnection(projectId, name);
      if (expected && existing?.updatedAt !== expected.version) return undefined;
      if (this.lockConnectionKinds && existing && existing.kind !== input.kind)
        throw new DomainError(
          'invalid_request',
          'Another kind of connection already uses this name. Choose another name or delete the existing entry first.',
        );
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
      const secrets = sealed ?? (existing?.kind === input.kind ? existing : { secretNames: [] });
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
      await checkConnectionRoom(tx, project, existing, connection);
      await tx.putConnection(connection);
      return summarizeConnection(connection);
    });
  }

  async removeProject(id: string): Promise<void> {
    await this.storage.transaction(async (tx) => {
      requireProject(await tx.getProject(id));
      // A run still working would settle into nothing, and its spend would never be metered.
      if (await tx.hasBlockingRun(id))
        throw new DomainError(
          'run_conflict',
          'Cancel or finish active and reserved runs before deleting',
        );
      await tx.deleteProject(id);
    });
    this.onProjectRemoved?.(id);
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
