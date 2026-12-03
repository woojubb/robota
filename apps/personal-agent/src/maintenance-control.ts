import { createPublicKey, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { createUnitActivity } from './unit-activity.js';

const DOMAIN = 'robota.personal-agent.maintenance.v1\n';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const MAX_LIFETIME_MS = 30_000;
const MAX_NONCES = 4096;
const MAX_OPERATIONS = 1024;

export interface IMaintenanceBinding {
  readonly accountId: string;
  readonly accountCreatedAt: string;
  readonly providerRevision: string | null;
  readonly containerId: string;
  readonly processGeneration: string;
}

export interface IMaintenanceRequest extends IMaintenanceBinding {
  readonly version: 1;
  readonly action: 'freeze' | 'release' | 'status';
  readonly operationId: string;
  readonly nonce: string;
  /** Unix milliseconds; expires at this instant, and is at most 30 seconds away. */
  readonly expiresAt: number;
  /** A frozen token for release, or null to cancel a request that has not frozen. */
  readonly token: string | null;
}

export type TMaintenanceResponse =
  | { readonly status: 'unknown' | 'busy' | 'released' | 'conflict' | 'not_ready' | 'denied' }
  | { readonly status: 'frozen'; readonly token: string };

const fields = [
  'version',
  'action',
  'accountId',
  'accountCreatedAt',
  'providerRevision',
  'containerId',
  'processGeneration',
  'operationId',
  'nonce',
  'expiresAt',
  'token',
  'signature',
] as const;

/** Fixed-position canonical form. The host signs these exact UTF-8 bytes, never JSON key order. */
export function maintenanceSigningBytes(request: IMaintenanceRequest): Buffer {
  return Buffer.from(
    DOMAIN +
      JSON.stringify([
        request.version,
        request.action,
        request.accountId,
        request.accountCreatedAt,
        request.providerRevision,
        request.containerId,
        request.processGeneration,
        request.operationId,
        request.nonce,
        request.expiresAt,
        request.token,
      ]),
    'utf8',
  );
}

function parseRequest(
  value: unknown,
): { request: IMaintenanceRequest; signature: Buffer } | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const object: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  if (Object.keys(object).length !== fields.length || fields.some((field) => !(field in object)))
    return undefined;
  const {
    version,
    action,
    accountId,
    accountCreatedAt,
    providerRevision,
    containerId,
    processGeneration,
    operationId,
    nonce,
    expiresAt,
    token,
    signature,
  } = object;
  if (
    version !== 1 ||
    (action !== 'freeze' && action !== 'release' && action !== 'status') ||
    typeof accountId !== 'string' ||
    accountId.length === 0 ||
    accountId.length > 128 ||
    typeof accountCreatedAt !== 'string' ||
    accountCreatedAt.length === 0 ||
    accountCreatedAt.length > 128 ||
    (providerRevision !== null &&
      (typeof providerRevision !== 'string' || providerRevision.length > 128)) ||
    typeof containerId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(containerId) ||
    typeof processGeneration !== 'string' ||
    !UUID_V4.test(processGeneration) ||
    typeof operationId !== 'string' ||
    !UUID.test(operationId) ||
    typeof nonce !== 'string' ||
    !UUID.test(nonce) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    (token !== null && (typeof token !== 'string' || !UUID.test(token))) ||
    (action !== 'release' && token !== null) ||
    typeof signature !== 'string' ||
    !SIGNATURE.test(signature)
  )
    return undefined;
  const signatureBytes = Buffer.from(signature, 'base64url');
  if (signatureBytes.length !== 64 || signatureBytes.toString('base64url') !== signature)
    return undefined;
  return {
    request: {
      version,
      action,
      accountId,
      accountCreatedAt,
      providerRevision,
      containerId,
      processGeneration,
      operationId,
      nonce,
      expiresAt,
      token,
    },
    signature: signatureBytes,
  };
}

export interface IMaintenanceControlOptions {
  readonly binding: IMaintenanceBinding;
  /** Host public key only; the host keeps the signing private key outside the unit. */
  readonly hostPublicKey: string | KeyObject;
  readonly activity: ReturnType<typeof createUnitActivity>;
  /** Synchronous, checked account-wide checkpoint; it must throw on any uncertainty. */
  readonly checkpoint: () => undefined;
  readonly now?: () => number;
}

/** Process-local control. Restart loses these observations; it never replaces host durable receipts. */
export function createMaintenanceControl(options: IMaintenanceControlOptions) {
  if (
    typeof options.hostPublicKey === 'string' &&
    !/^\s*-----BEGIN PUBLIC KEY-----/.test(options.hostPublicKey)
  ) {
    throw new Error('An Ed25519 public key is required.');
  }
  const key =
    typeof options.hostPublicKey === 'string'
      ? createPublicKey(options.hostPublicKey)
      : options.hostPublicKey;
  if (key.type !== 'public' || key.asymmetricKeyType !== 'ed25519')
    throw new Error('An Ed25519 public key is required.');
  const now = options.now ?? Date.now;
  const nonces = new Map<string, number>();
  const operations = new Map<string, TMaintenanceResponse>();
  const binding = Object.freeze({ ...options.binding });
  let latestTime = 0;

  return {
    handle(value: unknown): TMaintenanceResponse {
      const parsed = parseRequest(value);
      if (parsed === undefined) return { status: 'denied' };
      const { request, signature } = parsed;
      const instant = now();
      if (
        !Number.isSafeInteger(instant) ||
        instant < latestTime ||
        request.expiresAt <= instant ||
        request.expiresAt > instant + MAX_LIFETIME_MS ||
        request.accountId !== binding.accountId ||
        request.accountCreatedAt !== binding.accountCreatedAt ||
        request.providerRevision !== binding.providerRevision ||
        request.containerId !== binding.containerId ||
        request.processGeneration !== binding.processGeneration ||
        !verify(null, maintenanceSigningBytes(request), key, signature)
      )
        return { status: 'denied' };
      latestTime = instant;
      for (const [nonce, expiry] of nonces) if (expiry <= instant) nonces.delete(nonce);
      if (nonces.has(request.nonce) || nonces.size >= MAX_NONCES) return { status: 'denied' };
      nonces.set(request.nonce, request.expiresAt);
      if (request.action === 'status') {
        const actual = options.activity.operationStatus(request.operationId);
        if (actual.status !== 'unknown') return actual;
        const observed = operations.get(request.operationId);
        // A cached frozen response cannot outlive the gate's actual seal.
        return observed?.status === 'frozen' || observed?.status === 'released'
          ? { status: 'unknown' }
          : (observed ?? { status: 'unknown' });
      }
      if (!operations.has(request.operationId) && operations.size >= MAX_OPERATIONS)
        return { status: 'denied' };
      if (request.action === 'freeze') {
        try {
          const result = options.activity.freezeIfIdle(request.operationId, options.checkpoint);
          if (result.status !== 'conflict') operations.set(request.operationId, result);
          return result;
        } catch {
          operations.set(request.operationId, { status: 'not_ready' });
          return { status: 'not_ready' };
        }
      }
      const result =
        request.token === null
          ? options.activity.cancel(request.operationId)
          : options.activity.release(request.operationId, request.token);
      if (result.status === 'released') operations.set(request.operationId, result);
      return result;
    },
  };
}
