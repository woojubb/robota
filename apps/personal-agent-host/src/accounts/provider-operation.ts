import { HostError } from '../errors.js';
import type { IProviderInfo } from '../runtime/port.js';
import { PROVIDER_REVISION } from './types.js';
import { ACCOUNT_ID_PATTERN, validateProvider } from './validate.js';

const STATUSES = [
  'prepared',
  'running',
  'recovery_required',
  'committed',
  'rolled_back',
  'cancelled',
] as const;
const REASONS = [
  'verification_failed',
  'candidate_start_failed',
  'interrupted',
  'runtime_failed',
] as const;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const OPERATION_FIELDS = new Set([
  'accountId',
  'operationId',
  'accountCreatedAt',
  'expectedRevision',
  'candidateRevision',
  'provider',
  'status',
  'createdAt',
  'updatedAt',
  'providerRevision',
  'changed',
  'reason',
]);
const PROVIDER_FIELDS = new Set(['type', 'model', 'baseUrl']);

export type TProviderOperationStatus = (typeof STATUSES)[number];
export type TProviderOperationReason = (typeof REASONS)[number];
type TTerminalStatus = 'committed' | 'rolled_back' | 'cancelled';

/** An owner-only model change receipt. Credentials belong to the secret store. */
export interface IProviderOperation {
  readonly accountId: string;
  readonly operationId: string;
  readonly accountCreatedAt: string;
  readonly expectedRevision: string | null;
  readonly candidateRevision: string;
  readonly provider: IProviderInfo & { readonly model: string };
  readonly status: TProviderOperationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly providerRevision?: string | null;
  readonly changed?: boolean;
  readonly reason?: TProviderOperationReason;
}

export function isTerminalProviderOperationStatus(
  status: TProviderOperationStatus,
): status is TTerminalStatus {
  return status === 'committed' || status === 'rolled_back' || status === 'cancelled';
}

export function canAdvanceProviderOperation(
  from: TProviderOperationStatus,
  to: TProviderOperationStatus,
): boolean {
  if (from === to) return true;
  switch (from) {
    case 'prepared':
      return to === 'running' || to === 'committed' || to === 'cancelled';
    case 'running':
      return to === 'recovery_required' || to === 'committed';
    case 'recovery_required':
      return to === 'rolled_back';
    default:
      return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value));
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && TIMESTAMP.test(value) && Number.isFinite(Date.parse(value));
}

function isRevision(value: unknown): value is string {
  return typeof value === 'string' && PROVIDER_REVISION.test(value);
}

export function parseProviderOperation(value: unknown, where: string): IProviderOperation {
  const corrupt = (message: string): never => {
    throw new HostError('store-corrupt', `${where}: ${message}`);
  };
  const data = asRecord(value);
  if (data === undefined || Object.keys(data).some((key) => !OPERATION_FIELDS.has(key))) {
    return corrupt('provider operation has invalid fields');
  }
  const {
    accountId,
    operationId,
    accountCreatedAt,
    expectedRevision,
    candidateRevision,
    createdAt,
    updatedAt,
    providerRevision,
    changed,
  } = data;
  const status = STATUSES.find((entry) => entry === data.status);
  const reason = REASONS.find((entry) => entry === data.reason);
  if (
    typeof accountId !== 'string' ||
    !ACCOUNT_ID_PATTERN.test(accountId) ||
    !isRevision(operationId) ||
    !isRevision(candidateRevision) ||
    (expectedRevision !== null && !isRevision(expectedRevision)) ||
    candidateRevision === expectedRevision
  )
    return corrupt('provider operation has invalid identifiers');
  if (!isTimestamp(accountCreatedAt) || !isTimestamp(createdAt) || !isTimestamp(updatedAt))
    return corrupt('provider operation has invalid timestamps');
  if (
    status === undefined ||
    (data.reason !== undefined && reason === undefined) ||
    (providerRevision !== undefined &&
      providerRevision !== null &&
      !isRevision(providerRevision)) ||
    (changed !== undefined && typeof changed !== 'boolean')
  )
    return corrupt('provider operation has an invalid status or outcome');

  const rawProvider = asRecord(data.provider);
  if (
    rawProvider === undefined ||
    Object.keys(rawProvider).some((key) => !PROVIDER_FIELDS.has(key))
  ) {
    return corrupt('provider target has invalid fields');
  }
  let provider: IProviderInfo;
  try {
    provider = validateProvider(rawProvider);
  } catch {
    return corrupt('provider target is invalid');
  }
  if (provider.model === undefined) return corrupt('provider target has no model');
  if (provider.baseUrl !== undefined) {
    const url = new URL(provider.baseUrl);
    if (url.search !== '' || url.hash !== '')
      return corrupt('provider target has an unsafe endpoint');
  }

  switch (status) {
    case 'prepared':
    case 'running':
      if (providerRevision !== undefined || changed !== undefined || reason !== undefined) {
        return corrupt('unfinished operation has a terminal outcome');
      }
      break;
    case 'recovery_required':
      if (providerRevision !== undefined || changed !== undefined || reason === undefined) {
        return corrupt('recovery requires a reason without a terminal outcome');
      }
      break;
    case 'committed':
      if (
        changed === undefined ||
        reason !== undefined ||
        providerRevision !== (changed ? candidateRevision : expectedRevision)
      )
        return corrupt('committed outcome does not identify its revision');
      break;
    case 'rolled_back':
      if (providerRevision !== expectedRevision || changed !== false || reason === undefined) {
        return corrupt('rolled back outcome does not identify the original revision and reason');
      }
      break;
    case 'cancelled':
      if (
        (providerRevision !== undefined && providerRevision !== expectedRevision) ||
        (changed !== undefined && changed !== false) ||
        reason !== undefined
      )
        return corrupt('cancelled outcome cannot change the provider');
      break;
  }

  return {
    accountId,
    operationId,
    accountCreatedAt,
    expectedRevision,
    candidateRevision,
    provider: { ...provider, model: provider.model },
    status,
    createdAt,
    updatedAt,
    ...(providerRevision !== undefined && { providerRevision }),
    ...(changed !== undefined && { changed }),
    ...(reason !== undefined && { reason }),
  };
}
