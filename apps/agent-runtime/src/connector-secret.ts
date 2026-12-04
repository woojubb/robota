import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// The database already holds its exclusive writer lock. Publish the wrapping key before the
// first encrypted database row so a power loss cannot leave a committed but unreadable secret.
export function loadVolumeKey(dir: string): Buffer {
  const path = join(dir, 'connector-key');
  try {
    const key = readFileSync(path);
    if (key.length !== 32) throw new Error('Invalid connector key');
    return key;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const key = randomBytes(32),
    tmp = join(dir, '.connector-key-' + randomBytes(8).toString('hex'));
  const file = openSync(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeFileSync(file, key);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(tmp, path);
  const directory = openSync(dir, 'r');
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
  return key;
}
export function seal(key: Buffer, binding: string, value: string): Buffer {
  const iv = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(binding));
  return Buffer.concat([iv, cipher.update(value, 'utf8'), cipher.final(), cipher.getAuthTag()]);
}
export function unseal(key: Buffer, binding: string, bytes: Uint8Array): string {
  const value = Buffer.from(bytes),
    cipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
  cipher.setAAD(Buffer.from(binding));
  cipher.setAuthTag(value.subarray(-16));
  return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString('utf8');
}
