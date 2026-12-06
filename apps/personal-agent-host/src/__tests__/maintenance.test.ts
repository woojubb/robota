import { createPublicKey, randomUUID, verify } from 'node:crypto';
import { chmod, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import { HostError } from '../errors.js';
import {
  MAINTENANCE_SIGNING_DOMAIN,
  MaintenanceKey,
  type IMaintenanceRequestInput,
  REQUEST_TTL_MS,
} from '../maintenance.js';
import { cleanTempDirs, tempDir } from './harness.js';

afterEach(cleanTempDirs);

const NOW = Date.UTC(2026, 0, 1);
const INPUT: IMaintenanceRequestInput = {
  action: 'quiesce',
  accountId: 'alice',
  generation: randomUUID(),
  operationId: randomUUID(),
  leaseMs: 120_000,
  now: NOW,
};

function parsed(request: string): Record<string, unknown> {
  return JSON.parse(request) as Record<string, unknown>;
}

function genuine(publicKey: string, request: string): boolean {
  const data = parsed(request);
  const signed = JSON.stringify([
    data.version,
    data.action,
    data.accountId,
    data.generation,
    data.operationId,
    data.nonce,
    data.expiresAt,
    data.leaseMs,
  ]);
  return verify(
    null,
    Buffer.from(MAINTENANCE_SIGNING_DOMAIN + signed),
    createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' }),
    Buffer.from(String(data.signature), 'base64url'),
  );
}

describe('the maintenance request builder', () => {
  it('signs the fields in fixed positions under the protocol domain, checkable with the public key alone', () => {
    const key = MaintenanceKey.generate();
    const request = key.request(INPUT);
    const data = parsed(request);
    expect(Object.keys(data).sort()).toEqual(
      [
        'accountId',
        'action',
        'expiresAt',
        'generation',
        'leaseMs',
        'nonce',
        'operationId',
        'signature',
        'version',
      ].sort(),
    );
    expect(data).toMatchObject({
      version: 1,
      action: 'quiesce',
      accountId: 'alice',
      generation: INPUT.generation,
      operationId: INPUT.operationId,
      expiresAt: NOW + REQUEST_TTL_MS,
      leaseMs: 120_000,
    });
    expect(data.nonce).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u,
    );
    expect(data.signature).toMatch(/^[A-Za-z0-9_-]{86}$/u);
    expect(genuine(key.publicKey, request)).toBe(true);
  });

  it('is not genuine under another key, another domain or another field', () => {
    const key = MaintenanceKey.generate();
    const request = key.request(INPUT);
    expect(genuine(MaintenanceKey.generate().publicKey, request)).toBe(false);
    for (const [field, value] of [
      ['action', 'stop'],
      ['accountId', 'bob'],
      ['generation', randomUUID()],
      ['operationId', randomUUID()],
      ['nonce', randomUUID()],
      ['expiresAt', NOW + 1],
      ['leaseMs', 119_999],
    ] as const) {
      expect(genuine(key.publicKey, JSON.stringify({ ...parsed(request), [field]: value }))).toBe(
        false,
      );
    }
    const data = parsed(request);
    const signed = JSON.stringify([
      1,
      'quiesce',
      'alice',
      data.generation,
      data.operationId,
      data.nonce,
      data.expiresAt,
      120_000,
    ]);
    expect(
      verify(
        null,
        Buffer.from(signed),
        createPublicKey({ key: Buffer.from(key.publicKey, 'base64'), format: 'der', type: 'spki' }),
        Buffer.from(String(data.signature), 'base64url'),
      ),
    ).toBe(false);
  });

  it('gives every request a nonce of its own and a zero lease to resume and stop', () => {
    const key = MaintenanceKey.generate();
    const first = parsed(key.request(INPUT));
    const second = parsed(key.request(INPUT));
    expect(first.nonce).not.toBe(second.nonce);
    expect(first.signature).not.toBe(second.signature);
    for (const action of ['resume', 'stop'] as const) {
      const request = key.request({ ...INPUT, action, leaseMs: undefined });
      expect(parsed(request)).toMatchObject({ action, leaseMs: 0 });
      expect(genuine(key.publicKey, request)).toBe(true);
    }
  });

  it.each([
    ['an unknown action', { action: 'restart' as never }],
    ['an account id that is not a DNS label', { accountId: 'Alice_1' }],
    ['an empty account id', { accountId: '' }],
    ['an uppercase generation', { generation: randomUUID().toUpperCase() }],
    ['a generation that is not a UUID', { generation: 'g-1' }],
    ['an operation id that is not a UUID', { operationId: 'op' }],
    ['a clock that is not an integer', { now: 1.5 }],
    ['a clock that is negative', { now: -1 }],
    ['a lease under a second', { leaseMs: 999 }],
    ['a lease over five minutes', { leaseMs: 300_001 }],
    ['a lease that is not an integer', { leaseMs: 1_000.5 }],
    ['a quiesce with no lease', { leaseMs: undefined }],
    ['a resume with a lease', { action: 'resume' as const }],
    ['a stop with a lease', { action: 'stop' as const }],
  ])('refuses %s, and signs nothing', (_what, change) => {
    const key = MaintenanceKey.generate();
    expect(() => key.request({ ...INPUT, ...change })).toThrow(HostError);
    try {
      key.request({ ...INPUT, ...change });
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid-input' });
      expect((error as Error).message).toMatch(/^Invalid maintenance request: /u);
    }
  });
});

describe('the maintenance key file', () => {
  it('is created owner-only on first use and is the same key afterwards', async () => {
    const dir = await tempDir();
    const first = await MaintenanceKey.open(dir);
    const path = join(dir, 'maintenance-key.json');
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const second = await MaintenanceKey.open(dir);
    expect(second.publicKey).toBe(first.publicKey);
    expect(genuine(first.publicKey, second.request(INPUT))).toBe(true);
    expect((await MaintenanceKey.open(await tempDir())).publicKey).not.toBe(first.publicKey);
  });

  it('refuses a file that others can read and one that is not a key, saying nothing of its content', async () => {
    const dir = await tempDir();
    await MaintenanceKey.open(dir);
    const path = join(dir, 'maintenance-key.json');
    await chmod(path, 0o644);
    await expect(MaintenanceKey.open(dir)).rejects.toMatchObject({ code: 'store-corrupt' });
    await chmod(path, 0o600);
    await writeFile(path, '{"version":1,"privateKey":"c2VjcmV0LWJ5dGVz"}\n', { mode: 0o600 });
    const failure = await MaintenanceKey.open(dir).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'store-corrupt' });
    expect(String(failure)).not.toContain('c2VjcmV0');
    await writeFile(path, 'not json', { mode: 0o600 });
    await expect(MaintenanceKey.open(dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  });

  it('never shows its private half to a log, a JSON dump or an error', async () => {
    const dir = await tempDir();
    const key = await MaintenanceKey.open(dir);
    const stored = JSON.parse(await readFile(join(dir, 'maintenance-key.json'), 'utf8')) as {
      privateKey: string;
    };
    const shown = [
      String(key),
      JSON.stringify(key),
      inspect(key, { depth: 6, showHidden: true }),
      key.publicKey,
    ];
    for (const text of shown) expect(text).not.toContain(stored.privateKey);
    const request = key.request(INPUT);
    expect(request).not.toContain(stored.privateKey);
    try {
      key.request({ ...INPUT, accountId: 'BAD' });
    } catch (error) {
      expect((error as Error).message).not.toContain(stored.privateKey);
    }
  });
});
