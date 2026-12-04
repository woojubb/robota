import { isDeepStrictEqual } from 'node:util';
import { HostError } from '../errors.js';
import { instanceBinding, NAME } from '../project-api/projects.js';
import { PROJECT_BINDING } from '../releases.js';
import { PROVIDER_REVISION } from './types.js';

export interface ICreationIntent {
  projectId: string;
  space: string;
  slot: string;
  operationId: string;
  slotGeneration: number;
  ownerGeneration: string;
  credentialVersion: string;
  release: string;
  keyProof: string;
}

const STATUSES = [
  'prepared',
  'executing',
  'recovery_required',
  'cancelled',
  'failed',
  'committed',
] as const;
export type CreationStatus = (typeof STATUSES)[number];
export interface ICreationOperation extends ICreationIntent {
  status: CreationStatus;
  createdAt: string;
  updatedAt: string;
  runtimeDispatched?: true;
  accountCreatedAt?: string;
  releaseRevision?: string;
  instanceGeneration?: string;
  credentialGeneration?: string;
}

export interface ICreationSlot {
  projectId: string;
  binding: string;
  generation: number;
}

export const CREATION_PROJECT_ID = /^[a-z][a-z0-9-]{0,30}$/u;
const RELEASE = /^[a-z][a-z0-9-]{0,47}@[a-z0-9][a-z0-9.-]{0,63}$/u;
const INTENT_FIELDS = [
  'projectId',
  'space',
  'slot',
  'operationId',
  'slotGeneration',
  'ownerGeneration',
  'credentialVersion',
  'release',
  'keyProof',
] as const;
const OP_FIELDS = new Set<string>([
  ...INTENT_FIELDS,
  'status',
  'createdAt',
  'updatedAt',
  'runtimeDispatched',
  'accountCreatedAt',
  'releaseRevision',
  'instanceGeneration',
  'credentialGeneration',
]);

export function creationBinding(
  intent: Pick<ICreationIntent, 'projectId' | 'space' | 'slot'>,
): string {
  return instanceBinding(intent.projectId, intent.space, intent.slot);
}
export function creationAccountId(binding: string): string {
  return `p-${binding.slice(0, 28)}`;
}
export function isTerminalCreationStatus(status: CreationStatus): boolean {
  return status === 'cancelled' || status === 'failed' || status === 'committed';
}
export function sameCreationIntent(a: ICreationIntent, b: ICreationIntent): boolean {
  return INTENT_FIELDS.every((field) => a[field] === b[field]);
}
export function validSlotGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}
function matches(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}
function timestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value))
    return false;
  return Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
export function parseCreationSlot(value: unknown): ICreationSlot {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const data = value as Record<string, unknown>;
    if (
      Object.keys(data).length === 3 &&
      matches(data.projectId, CREATION_PROJECT_ID) &&
      matches(data.binding, PROJECT_BINDING) &&
      validSlotGeneration(data.generation)
    )
      return { projectId: data.projectId, binding: data.binding, generation: data.generation };
  }
  throw new HostError('store-corrupt', 'Invalid protected creation slot');
}

function validIntentFields(d: Record<string, unknown>): boolean {
  return !(
    !matches(d.projectId, CREATION_PROJECT_ID) ||
    !matches(d.space, NAME) ||
    !matches(d.slot, NAME) ||
    !matches(d.operationId, PROVIDER_REVISION) ||
    !validSlotGeneration(d.slotGeneration) ||
    !matches(d.ownerGeneration, PROVIDER_REVISION) ||
    !matches(d.credentialVersion, PROVIDER_REVISION) ||
    !matches(d.release, RELEASE) ||
    !matches(d.keyProof, PROJECT_BINDING)
  );
}

export function parseCreationOperation(value: unknown): ICreationOperation {
  const invalid = (): never => {
    throw new HostError('store-corrupt', 'Invalid creation operation');
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return invalid();
  const d = value as Record<string, unknown>;
  const status = STATUSES.find((s) => s === d.status);
  if (
    Object.keys(d).some((f) => !OP_FIELDS.has(f)) ||
    !status ||
    !validIntentFields(d) ||
    !timestamp(d.createdAt) ||
    !timestamp(d.updatedAt) ||
    d.updatedAt < d.createdAt
  )
    return invalid();
  const owned = d.accountCreatedAt !== undefined || d.releaseRevision !== undefined;
  if (owned && (!timestamp(d.accountCreatedAt) || !matches(d.releaseRevision, PROVIDER_REVISION)))
    return invalid();
  if (status === 'executing' || status === 'recovery_required' || status === 'committed') {
    if (!owned) return invalid();
  } else if (status !== 'failed' && owned) return invalid();
  if (d.runtimeDispatched !== undefined && (d.runtimeDispatched !== true || !owned))
    return invalid();
  if (status === 'committed') {
    if (
      !d.runtimeDispatched ||
      !matches(d.instanceGeneration, PROJECT_BINDING) ||
      !matches(d.credentialGeneration, PROJECT_BINDING)
    )
      return invalid();
  } else if (d.instanceGeneration !== undefined || d.credentialGeneration !== undefined)
    return invalid();
  return structuredClone(value) as ICreationOperation;
}

export function validateCreationIntent(input: unknown): asserts input is ICreationIntent {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== INTENT_FIELDS.length
  )
    throw new HostError('invalid-input', 'Invalid creation intent');
  if (!validIntentFields(input as Record<string, unknown>))
    throw new HostError('invalid-input', 'Invalid creation intent');
}

export function validateCreationTransition(
  next: ICreationOperation,
  previous?: ICreationOperation,
): void {
  if (previous === undefined) {
    if (next.status === 'prepared' || next.status === 'cancelled') return;
  } else if (
    sameCreationIntent(next, previous) &&
    next.createdAt === previous.createdAt &&
    next.updatedAt >= previous.updatedAt
  ) {
    if (isDeepStrictEqual(previous, next)) return;
    if (previous.status === 'prepared') {
      if (
        (next.status === 'executing' && !next.runtimeDispatched) ||
        next.status === 'cancelled' ||
        (next.status === 'failed' && next.accountCreatedAt === undefined)
      )
        return;
    } else if (
      (previous.status === 'executing' || previous.status === 'recovery_required') &&
      next.accountCreatedAt === previous.accountCreatedAt &&
      next.releaseRevision === previous.releaseRevision &&
      (previous.runtimeDispatched === next.runtimeDispatched ||
        (previous.status === 'executing' &&
          next.status === 'executing' &&
          next.runtimeDispatched === true)) &&
      ((previous.status === 'executing' &&
        next.status === 'executing' &&
        !previous.runtimeDispatched &&
        next.runtimeDispatched) ||
        next.status === 'recovery_required' ||
        next.status === 'committed' ||
        next.status === 'failed')
    )
      return;
  }
  throw new HostError('conflict', 'Creation operation intent or outcome cannot change');
}

export interface ICreationLedger {
  protectedCreationProjects: string[];
  creationSlots: ICreationSlot[];
  creationOperations: ICreationOperation[];
}

// Keep local state bounded while retaining every acknowledged fence. An exhausted installation
// refuses new work; existing operations remain queryable, executable and cancellable.
export const CREATION_LIMITS = {
  projects: 1024,
  slots: 8192,
  operations: 16384,
  perProject: 1024,
} as const;

export function parseCreationLedger(file: Record<string, unknown>): ICreationLedger {
  const invalid = (): never => {
    throw new HostError('store-corrupt', 'Invalid project creation ledger');
  };
  const {
    protectedCreationProjects,
    creationSlots: rawSlots,
    creationOperations: rawOperations,
  } = file;
  if (
    !Array.isArray(protectedCreationProjects) ||
    protectedCreationProjects.length > CREATION_LIMITS.projects ||
    !protectedCreationProjects.every((p: unknown): p is string =>
      matches(p, CREATION_PROJECT_ID),
    ) ||
    new Set(protectedCreationProjects).size !== protectedCreationProjects.length ||
    !Array.isArray(rawSlots) ||
    rawSlots.length > CREATION_LIMITS.slots ||
    !Array.isArray(rawOperations) ||
    rawOperations.length > CREATION_LIMITS.operations
  )
    return invalid();
  const projects = new Set(protectedCreationProjects);
  const creationSlots = rawSlots.map(parseCreationSlot);
  const slotsPerProject = new Map<string, number>();
  for (const slot of creationSlots) {
    const count = (slotsPerProject.get(slot.projectId) ?? 0) + 1;
    if (count > CREATION_LIMITS.perProject) return invalid();
    slotsPerProject.set(slot.projectId, count);
  }
  const byBinding = new Map(creationSlots.map((s) => [s.binding, s]));
  if (
    new Set(creationSlots.map((s) => creationAccountId(s.binding))).size !== creationSlots.length ||
    creationSlots.some((s) => !projects.has(s.projectId))
  )
    return invalid();
  const creationOperations = rawOperations.map(parseCreationOperation);
  const ids = new Set<string>();
  const epochs = new Set<string>();
  const counts = new Map<string, number>();
  for (const op of creationOperations) {
    const binding = creationBinding(op);
    const slot = byBinding.get(binding);
    const id = `${op.projectId}/${op.operationId}`;
    const epoch = `${binding}/${op.slotGeneration}`;
    const count = (counts.get(op.projectId) ?? 0) + 1;
    if (
      !slot ||
      slot.projectId !== op.projectId ||
      op.slotGeneration > slot.generation ||
      (!isTerminalCreationStatus(op.status) && op.slotGeneration !== slot.generation) ||
      ids.has(id) ||
      epochs.has(epoch) ||
      count > CREATION_LIMITS.perProject
    )
      return invalid();
    ids.add(id);
    epochs.add(epoch);
    counts.set(op.projectId, count);
  }
  return { protectedCreationProjects, creationSlots, creationOperations };
}
