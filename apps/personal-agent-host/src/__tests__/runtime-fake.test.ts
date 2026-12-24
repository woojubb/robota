import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { MaintenanceKey, type MaintenanceAction } from '../maintenance.js';
import { FakeRuntime } from '../runtime/fake.js';
import { RuntimePortError } from '../runtime/port.js';
import { describeRuntimePortContract, unitSpecFor } from '../runtime/testing/contract.js';

describeRuntimePortContract('fake runtime', () => new FakeRuntime(), {
  makeUnverified: () => {
    const runtime = new FakeRuntime();
    runtime.setGuard('unverified');
    return runtime;
  },
});

describe('fake runtime specifics', () => {
  it('uses documentation-range addresses, never loopback', async () => {
    const runtime = new FakeRuntime();
    const a = await runtime.provision(unitSpecFor('a'));
    const b = await runtime.provision(unitSpecFor('b'));
    expect(a.endpoints.host).toMatch(/^198\.51\.100\.\d+$/u);
    expect(b.endpoints.host).not.toBe(a.endpoints.host);
    expect([a.endpoints.guiPort, a.endpoints.wsPort]).toEqual([8360, 8361]);
  });

  it('refuses to start while the guard is unverified', async () => {
    const runtime = new FakeRuntime();
    await runtime.provision(unitSpecFor('a'));
    runtime.setGuard('unverified');
    expect((await runtime.describe()).guard.state).toBe('unverified');
    await expect(runtime.start(unitSpecFor('a'), {})).rejects.toMatchObject({
      code: 'guard-unverified',
    });
    runtime.setGuard('verified');
    expect((await runtime.start(unitSpecFor('a'), {})).state).toBe('running');
  });

  it('injects a failure once per step', async () => {
    const runtime = new FakeRuntime();
    runtime.failNext('provision', new Error('boom'));
    await expect(runtime.provision(unitSpecFor('a'))).rejects.toThrow('boom');
    await expect(runtime.provision(unitSpecFor('a'))).resolves.toMatchObject({ account: 'a' });
  });

  it('simulates a crash and reports the unit unhealthy', async () => {
    const runtime = new FakeRuntime();
    await runtime.provision(unitSpecFor('a'));
    await runtime.start(unitSpecFor('a'), {});
    runtime.crash('a');
    expect(await runtime.inspect('a')).toMatchObject({ state: 'exited', healthy: false });
  });

  it('records which key started which unit but never returns it', async () => {
    const runtime = new FakeRuntime();
    await runtime.provision(unitSpecFor('a'));
    await runtime.provision(unitSpecFor('b'));
    await runtime.start(unitSpecFor('a'), { modelApiKey: 'key-a' });
    await runtime.start(unitSpecFor('b'), { modelApiKey: 'key-b' });
    expect(runtime.wasStartedWithKey('a', 'key-a')).toBe(true);
    expect(runtime.wasStartedWithKey('a', 'key-b')).toBe(false);
    expect(JSON.stringify([await runtime.list(), await runtime.inspect('a')])).not.toContain(
      'key-',
    );
    await runtime.stop('a');
    expect(runtime.wasStartedWithKey('a', 'key-a')).toBe(false);
  });

  it('gives a typed error for an access code before the first start', async () => {
    const runtime = new FakeRuntime();
    await runtime.provision(unitSpecFor('a'));
    await expect(runtime.accessCode(unitSpecFor('a'))).rejects.toBeInstanceOf(RuntimePortError);
    await expect(runtime.accessCode(unitSpecFor('a'))).rejects.toMatchObject({
      code: 'no-access-code',
    });
  });
});

describe('the fake unit answers a maintenance request as a real unit does', () => {
  const key = MaintenanceKey.generate();
  const OP = randomUUID();

  async function unit(options: { verifying?: boolean } = {}) {
    const clock = { now: Date.UTC(2026, 0, 1) };
    const runtime = new FakeRuntime({
      ...(options.verifying !== false && { maintenanceKey: key.publicKey }),
      now: () => clock.now,
    });
    await runtime.provision(unitSpecFor('a'));
    await runtime.start(unitSpecFor('a'), {});
    const generation = (await runtime.inspect('a')).generation ?? '';
    const request = (action: MaintenanceAction, operationId = OP, signer = key) =>
      signer.request({
        action,
        accountId: 'a',
        generation,
        operationId,
        ...(action === 'quiesce' && { leaseMs: 120_000 }),
        now: clock.now,
      });
    const send = (action: MaintenanceAction, operationId = OP) =>
      runtime.sendMaintenance('a', generation, request(action, operationId));
    return { runtime, clock, generation, request, send };
  }

  it('closes admission on a quiesce, renews it on the same operation, and refuses another operation', async () => {
    const { runtime, clock, send } = await unit();
    expect(await send('quiesce')).toBe('ok');
    const first = runtime.maintenanceLease('a');
    expect(first).toEqual({ operationId: OP, expiresAt: clock.now + 120_000 });
    clock.now += 30_000;
    expect(await send('quiesce')).toBe('ok');
    expect(runtime.maintenanceLease('a')?.expiresAt).toBe(clock.now + 120_000);
    expect(await send('quiesce', randomUUID())).toBe('conflict');
    expect(runtime.maintenanceCalls('a').map((call) => call.answer)).toEqual([
      'idle',
      'idle',
      'conflict',
    ]);
  });

  it('is busy while work is admitted, keeping the lease, and idle once it settles', async () => {
    const { runtime, send } = await unit();
    runtime.unitControl('a').work = 2;
    expect(await send('quiesce')).toBe('busy');
    expect(runtime.maintenanceLease('a')?.operationId).toBe(OP);
    expect(await send('stop')).toBe('busy');
    expect((await runtime.inspect('a')).state).toBe('running');
    runtime.unitControl('a').work = 0;
    expect(await send('quiesce')).toBe('ok');
  });

  it('reopens by itself when the lease lapses, and on a resume, which ends the operation for good', async () => {
    const { runtime, clock, send } = await unit();
    expect(await send('quiesce')).toBe('ok');
    clock.now += 120_001;
    expect(runtime.maintenanceLease('a')).toBeUndefined();
    const other = randomUUID();
    expect(await send('quiesce', other)).toBe('ok');
    expect(await send('resume', other)).toBe('ok');
    expect(runtime.maintenanceLease('a')).toBeUndefined();
    expect(await send('resume', randomUUID())).toBe('ok');
    expect(await send('quiesce', other)).toBe('conflict');
  });

  it('stops only inside the lease of the same operation, and then exits', async () => {
    const { runtime, send } = await unit();
    expect(await send('stop')).toBe('conflict');
    expect(await send('quiesce')).toBe('ok');
    expect(await send('stop', randomUUID())).toBe('conflict');
    expect(await send('stop')).toBe('ok');
    expect((await runtime.inspect('a')).state).toBe('exited');
    expect(await send('stop')).toBe('unknown');
  });

  it('can stay up after it answers stopping, or lose an answer after acting on the request', async () => {
    const lingering = await unit();
    lingering.runtime.unitControl('a').afterStop = 'lingers';
    await lingering.send('quiesce');
    expect(await lingering.send('stop')).toBe('ok');
    expect((await lingering.runtime.inspect('a')).state).toBe('running');

    const lossy = await unit();
    lossy.runtime.unitControl('a').loseAnswersTo = ['stop'];
    await lossy.send('quiesce');
    expect(await lossy.send('stop')).toBe('unknown');
    expect((await lossy.runtime.inspect('a')).state).toBe('exited');
  });

  it('answers failed and ends when its stop cannot finish', async () => {
    const { runtime, send } = await unit();
    runtime.unitControl('a').stopFails = true;
    await send('quiesce');
    expect(await send('stop')).toBe('failed');
    expect((await runtime.inspect('a')).state).toBe('exited');
  });

  it('turns every request down when its image does not support maintenance', async () => {
    const { runtime, send } = await unit();
    runtime.unitControl('a').supported = false;
    for (const action of ['quiesce', 'resume', 'stop'] as const) {
      expect(await send(action)).toBe('unsupported');
    }
    expect(runtime.maintenanceCalls('a')).toEqual([]);
  });

  it('denies a forged, replayed, expired, misaddressed or malformed request and changes nothing', async () => {
    const { runtime, clock, generation, request, send } = await unit();
    const forged = request('quiesce', OP, MaintenanceKey.generate());
    expect(await runtime.sendMaintenance('a', generation, forged)).toBe('denied');
    const good = request('quiesce');
    expect(await runtime.sendMaintenance('a', generation, good)).toBe('ok');
    expect(await runtime.sendMaintenance('a', generation, good)).toBe('denied');
    const tampered = JSON.stringify({ ...JSON.parse(request('quiesce')), leaseMs: 300_000 });
    expect(await runtime.sendMaintenance('a', generation, tampered)).toBe('denied');
    const stale = request('quiesce');
    clock.now += 61_000;
    expect(await runtime.sendMaintenance('a', generation, stale)).toBe('denied');
    const elsewhere = key.request({
      action: 'quiesce',
      accountId: 'b',
      generation,
      operationId: OP,
      leaseMs: 120_000,
      now: clock.now,
    });
    expect(await runtime.sendMaintenance('a', generation, elsewhere)).toBe('denied');
    const reborn = key.request({
      action: 'quiesce',
      accountId: 'a',
      generation: randomUUID(),
      operationId: OP,
      leaseMs: 120_000,
      now: clock.now,
    });
    expect(await runtime.sendMaintenance('a', generation, reborn)).toBe('denied');
    for (const text of [
      '',
      'not json',
      '[]',
      '{}',
      JSON.stringify({ ...JSON.parse(good), extra: 1 }),
    ]) {
      expect(await runtime.sendMaintenance('a', generation, text)).toBe('denied');
    }
    expect(runtime.maintenanceCalls('a')).toHaveLength(1);
    expect(await send('quiesce')).toBe('ok');
  });

  it('reads a request it was given no key to verify, and still refuses a malformed one', async () => {
    const { runtime, generation, request } = await unit({ verifying: false });
    expect(await runtime.sendMaintenance('a', generation, request('quiesce'))).toBe('ok');
    expect(await runtime.sendMaintenance('a', generation, 'nonsense')).toBe('denied');
  });

  it('gives a unit of the basic contract no generation and no channel', async () => {
    const runtime = new FakeRuntime();
    const basic = unitSpecFor('b', {
      release: {
        id: 'basic@1',
        contract: 'basic-v1',
        stateSchema: 'basic-v1',
        imageId: unitSpecFor('b').image,
      },
    });
    await runtime.provision(basic);
    await runtime.start(basic, { agentToken: 't' });
    expect((await runtime.inspect('b')).generation).toBeUndefined();
    expect(await runtime.sendMaintenance('b', randomUUID(), 'request')).toBe('unknown');
  });
});
