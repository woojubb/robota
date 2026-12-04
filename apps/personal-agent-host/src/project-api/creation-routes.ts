import {
  validateCreationIntent,
  type ICreationIntent,
  type ICreationOperation,
} from '../accounts/creation-operation.js';
import { creationIntentDigest } from '../accounts/creation-key.js';
import { PROVIDER_REVISION } from '../accounts/types.js';
import type { ControlPlane } from '../control-plane.js';
import { HostError } from '../errors.js';
import { creationProviderKey, instanceBinding, type IProject } from './projects.js';
import { canUsePublished } from './recipes.js';

export type CreationPlane = Pick<
  ControlPlane,
  | 'protectCreationProjects'
  | 'prepareCreation'
  | 'cancelCreation'
  | 'executeCreation'
  | 'getCreationOperation'
  | 'getCreationSlotGeneration'
  | 'advanceCreationSlot'
>;

interface ICreationRequest {
  plane: CreationPlane;
  project: IProject;
  refreshProject(): Promise<IProject>;
  stateDir: string;
  space: string;
  slot: string;
  tail: string[];
  method?: string;
  body: Record<string, unknown>;
}

function badInput(): never {
  throw new HostError('bad-request', 'Invalid creation request');
}
function missing(): never {
  throw new HostError('not-found', 'Unknown creation route');
}
function generation(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) badInput();
  return value;
}
function uuid(value: unknown): string {
  if (typeof value !== 'string' || !PROVIDER_REVISION.test(value)) badInput();
  return value;
}
function readIntent(r: ICreationRequest, operationId: string): ICreationIntent {
  if (Object.keys(r.body).length !== 5) badInput();
  const intent = { ...r.body, projectId: r.project.id, space: r.space, slot: r.slot, operationId };
  validateCreationIntent(intent);
  return intent;
}

function receipt(op: ICreationOperation) {
  return {
    projectId: op.projectId,
    space: op.space,
    slot: op.slot,
    projectBinding: instanceBinding(op.projectId, op.space, op.slot),
    operationId: op.operationId,
    slotGeneration: op.slotGeneration,
    ownerGeneration: op.ownerGeneration,
    credentialVersion: op.credentialVersion,
    release: op.release,
    intentDigest: creationIntentDigest(op),
    status: op.status,
    createdAt: op.createdAt,
    updatedAt: op.updatedAt,
    ...(op.status === 'committed' && {
      accountCreatedAt: op.accountCreatedAt,
      releaseRevision: op.releaseRevision,
      instanceGeneration: op.instanceGeneration,
      credentialGeneration: op.credentialGeneration,
    }),
  };
}

export async function creationRequest(r: ICreationRequest) {
  const { plane, project, space, slot, tail, method, body } = r;
  const binding = instanceBinding(project.id, space, slot);
  const actor = `project:${project.id}`;
  const authenticate = async () => {
    await r.refreshProject();
  };
  if (tail[0] === 'creation-slot') {
    if (tail.length === 1 && method === 'GET' && !Object.keys(body).length)
      return {
        slotGeneration: await plane.getCreationSlotGeneration(
          project.id,
          binding,
          actor,
          authenticate,
        ),
      };
    if (
      tail.length === 2 &&
      tail[1] === 'advance' &&
      method === 'POST' &&
      Object.keys(body).length === 1
    )
      return {
        slotGeneration: await plane.advanceCreationSlot(
          project.id,
          binding,
          generation(body.expectedGeneration),
          actor,
          authenticate,
        ),
      };
    return missing();
  }
  if (tail[0] !== 'creation-operations' || tail.length < 2 || tail.length > 3) return missing();
  const id = uuid(tail[1]);
  if (tail.length === 2 && method === 'GET') {
    if (Object.keys(body).length) badInput();
    return receipt(await plane.getCreationOperation(project.id, id, binding, actor, authenticate));
  }
  const intent = readIntent(r, id);
  if (tail.length === 3 && tail[2] === 'cancellation' && method === 'PUT')
    return receipt(await plane.cancelCreation(intent, actor, authenticate));
  const approvedProject = async () => {
    const current = await r.refreshProject();
    if (
      current.creationMode !== 'operations' ||
      (!current.releases.includes(intent.release) &&
        !(await canUsePublished(r.stateDir, intent.release, current.id, current.templates)))
    )
      throw new HostError('refused', 'Project creation is outside current policy');
    return current;
  };
  if (tail.length === 2 && method === 'PUT')
    return receipt(
      await plane.prepareCreation(
        intent,
        actor,
        async () => {
          await approvedProject();
        },
        authenticate,
      ),
    );
  if (tail.length === 3 && tail[2] === 'execute' && method === 'POST') {
    const account = {
      id: `p-${binding.slice(0, 28)}`,
      projectId: project.id,
      projectBinding: binding,
      maxProjectAccounts: project.maxInstances,
      provider: project.provider,
      keySource: project.keySource,
      release: intent.release,
    };
    return receipt(
      await plane.executeCreation(
        intent,
        account,
        async () => {
          const current = await approvedProject();
          if (
            current.maxInstances !== project.maxInstances ||
            current.provider.type !== project.provider.type ||
            current.provider.model !== project.provider.model ||
            current.provider.baseUrl !== project.provider.baseUrl
          )
            throw new HostError('conflict', 'Project configuration changed during the request');
          return creationProviderKey(current, binding, id, intent.credentialVersion);
        },
        actor,
        authenticate,
      ),
    );
  }
  return missing();
}
