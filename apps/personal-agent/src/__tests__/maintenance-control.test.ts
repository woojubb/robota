import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUnitActivity } from '../unit-activity.js';
import { createMaintenanceControl, maintenanceSigningBytes } from '../maintenance-control.js';
import type { IMaintenanceBinding, IMaintenanceRequest } from '../maintenance-control.js';
import { startMaintenanceSocket } from '../maintenance-socket.js';

const directories: string[] = [];
afterEach(() => {
  for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const keys = generateKeyPairSync('ed25519');
  const now = 1000000;
  const binding: IMaintenanceBinding = {
    accountId: 'example-account',
    accountCreatedAt: '2026-01-01T00:00:00Z',
    providerRevision: 'revision-1',
    containerId: 'a'.repeat(64),
    processGeneration: randomUUID(),
  };
  const activity = createUnitActivity();
  const checkpoint = vi.fn(() => undefined);
  const control = createMaintenanceControl({
    binding,
    hostPublicKey: keys.publicKey,
    activity,
    checkpoint,
    now: () => now,
  });
  const request = (
    action: IMaintenanceRequest['action'],
    operationId: string,
    changes: Partial<IMaintenanceRequest> = {},
  ) => {
    const body: IMaintenanceRequest = {
      version: 1,
      action,
      ...binding,
      operationId,
      nonce: randomUUID(),
      expiresAt: now + 5000,
      token: null,
      ...changes,
    };
    return {
      ...body,
      signature: sign(null, maintenanceSigningBytes(body), keys.privateKey).toString('base64url'),
    };
  };
  return { keys, now, binding, activity, checkpoint, control, request };
}

describe('signed maintenance control', () => {
  it('rejects replay if the wall clock moves backward after nonce expiry', () => {
    const f = fixture();
    let clock = f.now;
    const control = createMaintenanceControl({
      binding: f.binding,
      hostPublicKey: f.keys.publicKey,
      activity: f.activity,
      checkpoint: f.checkpoint,
      now: () => clock,
    });
    const op = randomUUID();
    const request = f.request('freeze', op);
    expect(control.handle(request).status).toBe('frozen');
    clock += 10_000;
    expect(control.handle(f.request('status', op, { expiresAt: clock + 1_000 })).status).toBe('frozen');
    clock = f.now + 1;
    expect(control.handle(request)).toEqual({ status: 'denied' });
  });

  it('does not report a stale frozen receipt after another caller releases the actual gate', () => {
    const f = fixture();
    const op = randomUUID();
    const frozen = f.control.handle(f.request('freeze', op));
    if (frozen.status !== 'frozen') throw new Error('expected frozen');
    expect(f.activity.release(op, frozen.token)).toEqual({ status: 'released' });
    expect(f.control.handle(f.request('status', op))).toEqual({ status: 'released' });
  });

  it('recovers a lost response, forbids nonce replay and prevents a late freeze after release', () => {
    const f = fixture();
    const op = randomUUID();
    const initial = f.request('freeze', op);
    const frozen = f.control.handle(initial);
    expect(frozen.status).toBe('frozen');
    expect(f.control.handle(initial)).toEqual({ status: 'denied' });
    expect(f.control.handle(f.request('status', op))).toEqual(frozen);
    expect(f.control.handle(f.request('freeze', op))).toEqual(frozen);
    expect(f.checkpoint).toHaveBeenCalledTimes(1);
    if (frozen.status !== 'frozen') throw new Error('expected frozen');
    expect(f.control.handle(f.request('release', op))).toEqual({ status: 'conflict' });
    expect(f.control.handle(f.request('release', op, { token: randomUUID() }))).toEqual({
      status: 'conflict',
    });
    expect(f.control.handle(f.request('status', op))).toEqual(frozen);
    expect(f.control.handle(f.request('release', op, { token: frozen.token }))).toEqual({
      status: 'released',
    });
    expect(f.control.handle(f.request('freeze', op))).toEqual({ status: 'released' });
    expect(f.control.handle(f.request('status', op))).toEqual({ status: 'released' });
    expect(f.checkpoint).toHaveBeenCalledTimes(1);
  });

  it('cancels an unknown or busy operation and rejects its delayed freeze', () => {
    const f = fixture();
    const op = randomUUID();
    const held = f.activity.enter();
    expect(f.control.handle(f.request('freeze', op))).toEqual({ status: 'busy' });
    expect(f.control.handle(f.request('release', op))).toEqual({ status: 'released' });
    held?.();
    expect(f.control.handle(f.request('freeze', op))).toEqual({ status: 'released' });
    const neverArrived = randomUUID();
    expect(f.control.handle(f.request('status', neverArrived))).toEqual({ status: 'unknown' });
    expect(f.control.handle(f.request('release', neverArrived))).toEqual({ status: 'released' });
    expect(f.control.handle(f.request('freeze', neverArrived))).toEqual({ status: 'released' });
    expect(f.checkpoint).not.toHaveBeenCalled();
  });

  it('rejects invalid binding, expired or overlong requests, wrong keys, malformed signatures and private keys', () => {
    const f = fixture();
    const op = randomUUID();
    for (const changes of [
      { accountId: 'other' },
      { accountCreatedAt: 'other' },
      { providerRevision: 'other' },
      { containerId: 'b'.repeat(64) },
      { processGeneration: randomUUID() },
      { processGeneration: f.binding.processGeneration.toUpperCase() },
      { processGeneration: 'aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa' },
      { expiresAt: f.now },
      { expiresAt: f.now + 30001 },
    ])
      expect(f.control.handle(f.request('freeze', op, changes))).toEqual({ status: 'denied' });
    const signed = f.request('freeze', op);
    const wrongKeys = generateKeyPairSync('ed25519');
    expect(
      f.control.handle({
        ...signed,
        signature: sign(null, maintenanceSigningBytes(signed), wrongKeys.privateKey).toString(
          'base64url',
        ),
      }),
    ).toEqual({ status: 'denied' });
    expect(f.control.handle({ ...signed, signature: 'x' })).toEqual({ status: 'denied' });
    expect(f.control.handle({ ...signed, accountId: 'tampered' })).toEqual({ status: 'denied' });
    expect(f.control.handle({ ...signed, extra: true })).toEqual({ status: 'denied' });
    expect(() =>
      createMaintenanceControl({
        binding: f.binding,
        hostPublicKey: f.keys.privateKey,
        activity: f.activity,
        checkpoint: () => undefined,
      }),
    ).toThrow(/public key/i);
    expect(f.checkpoint).not.toHaveBeenCalled();
  });

  it('denies an old process generation and reports unknown after restart', () => {
    const f = fixture();
    const op = randomUUID();
    expect(f.control.handle(f.request('freeze', op)).status).toBe('frozen');
    const nextBinding = { ...f.binding, processGeneration: randomUUID() };
    const restarted = createMaintenanceControl({
      binding: nextBinding,
      hostPublicKey: f.keys.publicKey,
      activity: createUnitActivity(),
      checkpoint: () => undefined,
      now: () => f.now,
    });
    expect(restarted.handle(f.request('status', op))).toEqual({ status: 'denied' });
    expect(
      restarted.handle(
        f.request('status', op, { processGeneration: nextBinding.processGeneration }),
      ),
    ).toEqual({ status: 'unknown' });
  });

  it('does not report frozen when the synchronous checkpoint fails', () => {
    const f = fixture();
    f.checkpoint.mockImplementationOnce(() => {
      throw new Error('sensitive');
    });
    const op = randomUUID();
    expect(f.control.handle(f.request('freeze', op))).toEqual({ status: 'not_ready' });
    expect(f.control.handle(f.request('status', op))).toEqual({ status: 'not_ready' });
    expect(f.activity.enter()).toBeTypeOf('function');
  });
});

async function exchange(path: string, payload: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let response = '';
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.end(payload));
    socket.on('data', (chunk: string) => {
      response += chunk;
    });
    socket.on('end', () => resolve(response));
    socket.on('error', reject);
  });
}

describe('maintenance socket', () => {
  it('processes one bounded signed request and does not leak parser errors', async () => {
    const f = fixture();
    const dir = mkdtempSync(join(tmpdir(), 'maint-socket-'));
    directories.push(dir);
    const path = join(dir, 'control.sock');
    const server = await startMaintenanceSocket({ path, control: f.control });
    try {
      expect(
        JSON.parse(await exchange(path, JSON.stringify(f.request('status', randomUUID())))),
      ).toEqual({ status: 'unknown' });
      expect(JSON.parse(await exchange(path, '{sensitive'))).toEqual({ status: 'denied' });
      expect(await exchange(path, 'x'.repeat(4097)).catch(() => '')).toBe('');
      expect(f.checkpoint).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });
});
