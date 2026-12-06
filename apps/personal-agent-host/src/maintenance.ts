import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
  sign,
} from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { ACCOUNT_ID_PATTERN } from './accounts/validate.js';
import { HostError } from './errors.js';
import { assertOwnerOnly, isNotFound, writeFileAtomic } from './fs-util.js';

export type MaintenanceAction = 'quiesce' | 'resume' | 'stop';

/** Domain separation: a signature made for anything else never verifies as a maintenance request. */
export const MAINTENANCE_SIGNING_DOMAIN = 'robota.personal-agent.maintenance.v1\n';
const KEY_FILE = 'maintenance-key.json';
const KEY_VERSION = 1;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

const MIN_LEASE_MS = 1_000;
const MAX_LEASE_MS = 300_000;
/** A request is good for this long; it travels to the unit within seconds. */
export const REQUEST_TTL_MS = 60_000;

export interface IMaintenanceRequestInput {
  action: MaintenanceAction;
  accountId: string;
  /** The per-start identity of the unit's container, as the runtime reports it. */
  generation: string;
  operationId: string;
  /** For `quiesce` only: how long admission stays closed without a renewal. */
  leaseMs?: number;
  /** The control plane's clock, in Unix milliseconds. */
  now: number;
}

function refuse(what: string): never {
  throw new HostError('invalid-input', `Invalid maintenance request: ${what}`);
}

/**
 * The host's signing key for maintenance requests. The private half stays in this process and in
 * an owner-only file of the state directory; a unit is given only the public half. Nothing here
 * prints, logs or serializes the private key.
 */
export class MaintenanceKey {
  readonly #privateKey: KeyObject;

  private constructor(privateKey: KeyObject) {
    this.#privateKey = privateKey;
  }

  static generate(): MaintenanceKey {
    return new MaintenanceKey(generateKeyPairSync('ed25519').privateKey);
  }

  /** Reads the key of this state directory, creating it on first use. */
  static async open(stateDir: string): Promise<MaintenanceKey> {
    const path = join(stateDir, KEY_FILE);
    let text: string;
    try {
      await assertOwnerOnly(path, 'Maintenance key file');
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (!isNotFound(error)) throw error;
      const created = MaintenanceKey.generate();
      await writeFileAtomic(
        path,
        `${JSON.stringify({
          version: KEY_VERSION,
          privateKey: created.#privateKey
            .export({ type: 'pkcs8', format: 'der' })
            .toString('base64'),
        })}\n`,
      );
      return created;
    }
    const malformed = (): never => {
      throw new HostError('store-corrupt', 'The maintenance key file is malformed');
    };
    try {
      const file = JSON.parse(text) as { version?: unknown; privateKey?: unknown } | null;
      if (file?.version !== KEY_VERSION || typeof file.privateKey !== 'string') return malformed();
      const key = createPrivateKey({
        key: Buffer.from(file.privateKey, 'base64'),
        format: 'der',
        type: 'pkcs8',
      });
      return key.asymmetricKeyType === 'ed25519' ? new MaintenanceKey(key) : malformed();
    } catch {
      return malformed();
    }
  }

  /** What a unit is given to verify requests: the base64 of the DER SubjectPublicKeyInfo. */
  get publicKey(): string {
    return createPublicKey(this.#privateKey)
      .export({ type: 'spki', format: 'der' })
      .toString('base64');
  }

  /** The signed request as the one-line JSON a unit's channel takes. Refuses anything it would not accept. */
  request(input: IMaintenanceRequestInput): string {
    const { action, accountId, generation, operationId, now } = input;
    if (action !== 'quiesce' && action !== 'resume' && action !== 'stop') refuse('unknown action');
    if (!ACCOUNT_ID_PATTERN.test(accountId)) refuse('malformed account id');
    if (!UUID.test(generation)) refuse('malformed generation');
    if (!UUID.test(operationId)) refuse('malformed operation id');
    if (!Number.isSafeInteger(now) || now < 0) refuse('malformed clock');
    const leaseMs = input.leaseMs ?? 0;
    if (action === 'quiesce') {
      if (!Number.isInteger(leaseMs) || leaseMs < MIN_LEASE_MS || leaseMs > MAX_LEASE_MS) {
        refuse('lease out of range');
      }
    } else if (leaseMs !== 0) {
      refuse('only a quiesce has a lease');
    }
    const nonce = randomUUID();
    const expiresAt = now + REQUEST_TTL_MS;
    const signed = JSON.stringify([
      1,
      action,
      accountId,
      generation,
      operationId,
      nonce,
      expiresAt,
      leaseMs,
    ]);
    const signature = sign(
      null,
      Buffer.from(MAINTENANCE_SIGNING_DOMAIN + signed),
      this.#privateKey,
    );
    return JSON.stringify({
      version: 1,
      action,
      accountId,
      generation,
      operationId,
      nonce,
      expiresAt,
      leaseMs,
      signature: signature.toString('base64url'),
    });
  }
}
