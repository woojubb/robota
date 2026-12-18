/**
 * How a unit learns it is managed (its environment, and only that) and how it decides it may take live
 * changes (whether its own process files are root-owned, the visible effect of being non-dumpable).
 */
import { generateKeyPairSync, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  checkProcessProtection,
  GENERATION_VARIABLE,
  MAINTENANCE_KEY_VARIABLE,
  MAINTENANCE_PORT,
  maintenanceSettingsFrom,
} from '../maintenance-settings.js';

const GENERATION = '3f1c8a52-7b6e-4d29-9a41-0c5d2e7b9f10';
const key = (type: 'ed25519' | 'x25519' = 'ed25519'): string =>
  (type === 'ed25519' ? generateKeyPairSync('ed25519') : generateKeyPairSync('x25519')).publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64');

describe('the unit is managed exactly when the key variable is present', () => {
  it('has the contract port', () => {
    expect(MAINTENANCE_PORT).toBe(7362);
  });

  it('is unmanaged without the key, whatever else is set', () => {
    expect(maintenanceSettingsFrom({})).toBeUndefined();
    expect(maintenanceSettingsFrom({ [GENERATION_VARIABLE]: GENERATION })).toBeUndefined();
    expect(maintenanceSettingsFrom({ [MAINTENANCE_KEY_VARIABLE]: undefined })).toBeUndefined();
  });

  it('reads the key and the generation when both are valid', () => {
    const encoded = key();
    const settings = maintenanceSettingsFrom({
      [MAINTENANCE_KEY_VARIABLE]: encoded,
      [GENERATION_VARIABLE]: GENERATION,
    });
    expect(settings?.generation).toBe(GENERATION);
    expect(settings?.publicKey.asymmetricKeyType).toBe('ed25519');
    expect(settings?.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')).toBe(
      encoded,
    );
  });

  it.each([
    ['empty', ''],
    ['not base64', '!!!not-base64!!!'],
    ['base64 of something that is not a key', Buffer.from('hello').toString('base64')],
    ['a key of another type', key('x25519')],
    ['base64 with whitespace', `${key()}\n`],
    ['base64 without its padding', key().replace(/=+$/u, '')],
  ])('refuses to start with a key that is %s', (_name, value) => {
    expect(() =>
      maintenanceSettingsFrom({
        [MAINTENANCE_KEY_VARIABLE]: value,
        [GENERATION_VARIABLE]: GENERATION,
      }),
    ).toThrow(MAINTENANCE_KEY_VARIABLE);
  });

  it('does not repeat a malformed key in its error', () => {
    const secret = 'c2VjcmV0LXZhbHVlLW5vdC1hLWtleQ==';
    expect(() =>
      maintenanceSettingsFrom({
        [MAINTENANCE_KEY_VARIABLE]: secret,
        [GENERATION_VARIABLE]: GENERATION,
      }),
    ).toThrow(expect.objectContaining({ message: expect.not.stringContaining(secret) }));
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['not a UUID', 'generation-one'],
    ['upper case', GENERATION.toUpperCase()],
    ['a version 1 UUID', '3f1c8a52-7b6e-1d29-9a41-0c5d2e7b9f10'],
    ['a UUID with a bad variant', '3f1c8a52-7b6e-4d29-1a41-0c5d2e7b9f10'],
    ['padded', ` ${GENERATION}`],
  ])('refuses to start with a generation that is %s', (_name, value) => {
    expect(() =>
      maintenanceSettingsFrom({
        [MAINTENANCE_KEY_VARIABLE]: key(),
        ...(value !== undefined && { [GENERATION_VARIABLE]: value }),
      }),
    ).toThrow(GENERATION_VARIABLE);
  });

  it('accepts any lowercase UUID v4 the host may draw', () => {
    expect(
      maintenanceSettingsFrom({
        [MAINTENANCE_KEY_VARIABLE]: key(),
        [GENERATION_VARIABLE]: randomUUID(),
      }),
    ).toBeDefined();
  });
});

describe('the self-check of a protected process', () => {
  const rooted = (path: string): { uid: number } => ({ uid: path.startsWith('/proc/') ? 0 : 1000 });

  it('holds when both of the process files are root-owned and the process is not root', () => {
    expect(checkProcessProtection({ uid: 1000, stat: rooted })).toEqual({ protected: true });
  });

  it.each(['/proc/self/environ', '/proc/self/mem'])(
    'fails when %s is owned by the user',
    (file) => {
      const result = checkProcessProtection({
        uid: 1000,
        stat: (path) => ({ uid: path === file ? 1000 : 0 }),
      });
      expect(result).toMatchObject({ protected: false });
      expect(result.protected ? '' : result.reason).toContain(file);
    },
  );

  it('fails when a file cannot be examined, as on a system without that file system', () => {
    const result = checkProcessProtection({
      uid: 1000,
      stat: () => {
        throw new Error('ENOENT');
      },
    });
    expect(result).toMatchObject({ protected: false });
    expect(result.protected ? '' : result.reason).toContain('ENOENT');
  });

  it('fails for a process that is root, whose own files are root-owned anyway', () => {
    expect(checkProcessProtection({ uid: 0, stat: rooted })).toMatchObject({ protected: false });
  });

  it('fails when there is no user id to check', () => {
    expect(checkProcessProtection({ uid: undefined, stat: rooted })).toMatchObject({
      protected: false,
    });
  });

  it('is not satisfied by an ordinary process, which owns its own files', () => {
    // Where /proc has no such entries (macOS, Windows) the files cannot be examined at all; on Linux an
    // ordinary test process owns them.
    const result = checkProcessProtection();
    expect(result.protected).toBe(false);
  });
});
