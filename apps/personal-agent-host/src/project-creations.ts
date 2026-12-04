import {
  creationAccountId,
  creationBinding,
  isTerminalCreationStatus,
  sameCreationIntent,
  validateCreationIntent,
  type ICreationIntent,
  type ICreationOperation,
} from './accounts/creation-operation.js';
import { verifyCreationKey } from './accounts/creation-key.js';
import type { SecretStore } from './accounts/secret-store.js';
import type { AccountStore } from './accounts/store.js';
import type { IAccountRecord } from './accounts/types.js';
import type { IAddAccountInput } from './control-plane.js';
import { HostError } from './errors.js';
import type { IAgentRelease } from './releases.js';
import { type IRuntimePort, RuntimePortError } from './runtime/port.js';

interface ICreationDeps {
  store: AccountStore;
  runtime: IRuntimePort;
  secrets: SecretStore;
  timestamp(minimum?: number): string;
  catalogRelease(id: string): Promise<IAgentRelease>;
  create(input: IAddAccountInput, operation: ICreationOperation): Promise<IAccountRecord>;
}

/** Called only inside the host command queue. The ledger owns each protected slot beyond account deletion. */
export class ProjectCreations {
  constructor(private readonly deps: ICreationDeps) {}

  requireProject(id: string): void {
    if (!this.deps.store.isCreationProjectProtected(id))
      throw new HostError('not-found', 'Project creation operations are unavailable');
  }

  protectsUnboundId(id: string): boolean {
    return /^p-[a-f0-9]{28}$/u.test(id) && this.deps.store.hasProtectedCreationProjects();
  }

  checkLegacyCreate(input: IAddAccountInput): void {
    const { store } = this.deps;
    if (
      (input.projectId && store.isCreationProjectProtected(input.projectId)) ||
      (input.projectBinding && store.isCreationSlotProtected(input.projectBinding)) ||
      store.isCreationAccountProtected(input.id) ||
      (!input.projectId && this.protectsUnboundId(input.id))
    )
      throw new HostError('conflict', 'This slot requires a project creation operation');
  }

  pendingAccount(id: string): boolean {
    if (!this.deps.store.isCreationAccountProtected(id)) return false;
    return this.deps.store
      .listCreationOperations()
      .some(
        (op) =>
          (op.status === 'executing' || op.status === 'recovery_required') &&
          creationAccountId(creationBinding(op)) === id,
      );
  }

  private async requireNoMaterial(id: string): Promise<void> {
    if (await this.deps.secrets.hasAccountMaterial(id))
      throw new HostError('conflict', 'Existing account material prevents slot creation');
    try {
      await this.deps.runtime.inspect(id);
    } catch (error) {
      if (error instanceof RuntimePortError && error.code === 'unknown-account') return;
      throw new HostError('busy', 'Cannot verify that the slot has no runtime resources');
    }
    throw new HostError('conflict', 'The slot already has runtime resources');
  }

  async requireEmpty(binding: string): Promise<void> {
    const id = creationAccountId(binding);
    if (this.deps.store.get(id)) throw new HostError('conflict', 'The slot already has an account');
    await this.requireNoMaterial(id);
  }

  private find(intent: ICreationIntent): ICreationOperation | undefined {
    validateCreationIntent(intent);
    this.requireProject(intent.projectId);
    const operation = this.deps.store.getCreationOperation(intent.projectId, intent.operationId);
    if (operation && !sameCreationIntent(operation, intent))
      throw new HostError('conflict', 'Creation operation belongs to a different intent');
    return operation;
  }

  private async newOperation(
    intent: ICreationIntent,
    status: 'prepared' | 'cancelled',
  ): Promise<ICreationOperation> {
    const binding = creationBinding(intent);
    if (
      this.deps.store.getCreationSlotGeneration(intent.projectId, binding) !== intent.slotGeneration
    )
      throw new HostError('conflict', 'The slot generation has changed');
    // Cancellation proves this intent was never dispatched. Unrelated runtime objects can exist.
    if (status === 'prepared') await this.requireEmpty(binding);
    const now = this.deps.timestamp();
    const op: ICreationOperation = { ...intent, status, createdAt: now, updatedAt: now };
    await this.deps.store.putCreationOperation(op);
    return op;
  }

  async prepare(
    intent: ICreationIntent,
    authorize?: () => Promise<void>,
  ): Promise<ICreationOperation> {
    const previous = this.find(intent);
    if (previous) return previous;
    await authorize?.();
    if ((await this.deps.catalogRelease(intent.release)).contract !== 'basic-v1')
      throw new HostError('invalid-input', 'Creation operations require a basic agent release');
    return this.newOperation(intent, 'prepared');
  }

  async cancel(intent: ICreationIntent): Promise<ICreationOperation> {
    const previous = this.find(intent);
    if (!previous) return this.newOperation(intent, 'cancelled');
    if (previous.status !== 'prepared') return previous;
    return this.transition(previous, 'cancelled');
  }

  private async transition(
    operation: ICreationOperation,
    status: 'cancelled' | 'failed' | 'recovery_required',
  ): Promise<ICreationOperation> {
    const updated = {
      ...operation,
      status,
      updatedAt: this.deps.timestamp(Date.parse(operation.updatedAt)),
    };
    await this.deps.store.putCreationOperation(updated);
    return updated;
  }

  async execute(
    intent: ICreationIntent,
    input: Omit<IAddAccountInput, 'apiKey'>,
    readStagedKey: () => Promise<string>,
  ): Promise<ICreationOperation> {
    const prepared = this.find(intent);
    if (!prepared) throw new HostError('not-found', 'No such creation operation');
    if (prepared.status !== 'prepared') return prepared;
    const binding = creationBinding(intent);
    if (
      input.projectBinding !== binding ||
      input.projectId !== intent.projectId ||
      input.id !== creationAccountId(binding) ||
      input.release !== intent.release ||
      input.keySource !== 'account' ||
      input.provider.type !== 'openai'
    )
      throw new HostError('conflict', 'Creation settings do not match the prepared slot');
    await this.requireEmpty(binding);
    const apiKey = await readStagedKey();
    if (!verifyCreationKey(intent, apiKey))
      throw new HostError('conflict', 'Staged credential does not match the creation commitment');
    try {
      await this.deps.create({ ...input, apiKey }, prepared);
    } catch (error) {
      const latest = this.deps.store.getCreationOperation(intent.projectId, intent.operationId)!;
      if (latest.status === 'prepared') throw error;
      if (isTerminalCreationStatus(latest.status)) return latest;
      return this.recover(latest);
    }
    return this.deps.store.getCreationOperation(intent.projectId, intent.operationId)!;
  }

  /** A missing object after dispatch cannot prove a delayed engine request will never create it. */
  private async recover(operation: ICreationOperation): Promise<ICreationOperation> {
    const binding = creationBinding(operation);
    const id = creationAccountId(binding);
    const account = this.deps.store.get(id);
    if (
      !operation.runtimeDispatched &&
      account?.state === 'provisioning' &&
      account.createdAt === operation.accountCreatedAt &&
      account.release?.revision === operation.releaseRevision &&
      account.projectId === operation.projectId &&
      account.projectBinding === binding
    ) {
      try {
        await this.requireNoMaterial(id);
      } catch {
        return operation.status === 'recovery_required'
          ? operation
          : this.transition(operation, 'recovery_required');
      }
      return this.transition(operation, 'failed');
    }
    return operation.status === 'recovery_required'
      ? operation
      : this.transition(operation, 'recovery_required');
  }

  async recoverPending(): Promise<void> {
    for (const operation of this.deps.store.listCreationOperations()) {
      if (operation.status === 'executing' || operation.status === 'recovery_required')
        await this.recover(operation);
    }
  }
}
