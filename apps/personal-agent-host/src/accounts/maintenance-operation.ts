import { HostError } from '../errors.js';
import { PROVIDER_REVISION } from './types.js';
import { ACCOUNT_ID_PATTERN } from './validate.js';

const CONTAINER_ID = /^[a-f0-9]{64}$/u;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const FIELDS = new Set([
  'accountId',
  'operationId',
  'accountCreatedAt',
  'expectedRevision',
  'containerId',
  'processGeneration',
  'status',
  'createdAt',
  'updatedAt',
]);

/** An inert reservation or terminal tombstone; neither proves a unit was frozen. */
export interface IMaintenanceOperation {
  readonly accountId: string;
  /** The same nonce as the prepared provider operation. */
  readonly operationId: string;
  readonly accountCreatedAt: string;
  readonly expectedRevision: string | null;
  readonly containerId: string;
  readonly processGeneration: string;
  readonly status: 'prepared' | 'cancelled';
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type IMaintenanceBinding = Pick<
  IMaintenanceOperation,
  'accountCreatedAt' | 'expectedRevision' | 'containerId' | 'processGeneration'
>;

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && TIMESTAMP.test(value) && Number.isFinite(Date.parse(value));
}

export function parseMaintenanceOperation(value: unknown, where: string): IMaintenanceOperation {
  const corrupt = (): never => {
    throw new HostError('store-corrupt', `${where}: invalid maintenance operation`);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return corrupt();
  const data = Object.fromEntries(Object.entries(value));
  if (Object.keys(data).some((key) => !FIELDS.has(key))) return corrupt();
  const {
    accountId,
    operationId,
    accountCreatedAt,
    expectedRevision,
    containerId,
    processGeneration,
    status,
    createdAt,
    updatedAt,
  } = data;
  if (
    typeof accountId !== 'string' ||
    !ACCOUNT_ID_PATTERN.test(accountId) ||
    typeof operationId !== 'string' ||
    !PROVIDER_REVISION.test(operationId) ||
    !timestamp(accountCreatedAt) ||
    (expectedRevision !== null &&
      (typeof expectedRevision !== 'string' || !PROVIDER_REVISION.test(expectedRevision))) ||
    typeof containerId !== 'string' ||
    !CONTAINER_ID.test(containerId) ||
    typeof processGeneration !== 'string' ||
    !PROVIDER_REVISION.test(processGeneration) ||
    (status !== 'prepared' && status !== 'cancelled') ||
    !timestamp(createdAt) ||
    !timestamp(updatedAt) ||
    Date.parse(updatedAt) < Date.parse(createdAt) ||
    Date.parse(createdAt) < Date.parse(accountCreatedAt)
  )
    return corrupt();
  return {
    accountId,
    operationId,
    accountCreatedAt,
    expectedRevision,
    containerId,
    processGeneration,
    status,
    createdAt,
    updatedAt,
  };
}
