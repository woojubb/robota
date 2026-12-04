import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { ICreationIntent } from './creation-operation.js';

function bindingFields(intent: ICreationIntent): (string | number)[] {
  return [
    intent.projectId,
    intent.space,
    intent.slot,
    intent.operationId,
    intent.slotGeneration,
    intent.ownerGeneration,
    intent.credentialVersion,
    intent.release,
  ];
}

/** The service and host commit to exactly the same UTF-8 fields using the per-intent relay key. */
export function verifyCreationKey(intent: ICreationIntent, key: string): boolean {
  if (Buffer.byteLength(key) < 32 || !/^[a-f0-9]{64}$/u.test(intent.keyProof)) return false;
  const expected = createHmac('sha256', key)
    .update(JSON.stringify(['robota-create-key-v1', ...bindingFields(intent)]))
    .digest();
  return timingSafeEqual(expected, Buffer.from(intent.keyProof, 'hex'));
}

export function creationIntentDigest(intent: ICreationIntent): string {
  return createHash('sha256')
    .update(JSON.stringify(['robota-create-intent-v1', ...bindingFields(intent), intent.keyProof]))
    .digest('hex');
}
