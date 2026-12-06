import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { AuditLog } from '../audit.js';
import { STEP_TIMEOUT_MS } from '../reconcile.js';
import { FakeRuntime } from '../runtime/fake.js';
import { unitSpecFor } from '../runtime/testing/contract.js';
import {
  addInput,
  cleanTempDirs,
  expireUntilDone,
  KEY,
  makeHost,
  manualTimers,
} from './harness.js';

afterEach(cleanTempDirs);

describe('reconcile', () => {
  it('never starts a vm account on a host that was switched to containers, and backs off', async () => {
    const host = await makeHost({ runtime: new FakeRuntime({ backend: 'vm' }) });
    await host.plane.add(addInput('alice', { backend: 'vm' }));
    await host.runtime.stop('alice');
    const original = host.runtime.describe.bind(host.runtime);
    host.runtime.describe = async (options) => ({
      ...(await original(options)),
      backend: 'container',
    });
    const report = await host.plane.reconcile();
    expect(report.started).toEqual([]);
    expect(report.failed).toEqual([
      {
        account: 'alice',
        reason: expect.stringContaining('not started on a shared kernel') as string,
      },
    ]);
    expect((await host.runtime.inspect('alice')).state).toBe('stopped');
    expect((await host.plane.reconcile()).backedOff).toEqual(['alice']);
  });

  it('restarts a running unit from the recorded image when it runs an unrecorded one', async () => {
    // What a control plane that restarted in the middle of an upgrade leaves behind.
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    const recorded = host.store.get('alice')?.imageId ?? '';
    const record = host.store.get('alice');
    if (!record) throw new Error('no record');
    const stray = `sha256:${'b'.repeat(64)}`;
    const spec = unitSpecFor('alice', {
      installId: host.store.installId,
      image: stray,
      subnetSlot: record.subnetSlot,
    });
    await host.runtime.start(spec, { modelApiKey: KEY });
    expect(host.runtime.imageOf('alice')).toBe(stray);

    const report = await host.plane.reconcile();
    expect(report.stopped).toEqual(['alice']);
    expect(report.started).toEqual(['alice']);
    expect(host.runtime.imageOf('alice')).toBe(recorded);
    expect((await host.runtime.inspect('alice')).state).toBe('running');
    expect(host.runtime.wasStartedWithKey('alice', KEY)).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('active');
    expect(
      (await host.auditLines()).some((l) => l.reason === 'unit runs an unrecorded image'),
    ).toBe(true);
  });

  it('releases the retention of an unrecorded image it stopped, and keeps one another account uses', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    const aliceRecord = host.store.get('alice');
    if (!aliceRecord) throw new Error('no record');
    const recorded = aliceRecord.imageId;
    const stray = `sha256:${'b'.repeat(64)}`;
    const onImage = (image: string) =>
      unitSpecFor('alice', {
        installId: host.store.installId,
        image,
        subnetSlot: aliceRecord.subnetSlot,
      });

    await host.runtime.start(onImage(stray), { modelApiKey: KEY });
    await host.plane.reconcile();
    expect(host.runtime.calls).toContain(`releaseImage:${stray}`);
    expect(host.runtime.calls).not.toContain(`releaseImage:${recorded}`);

    // Bob moves to a rebuilt image; alice's unit running that image is still not hers to keep.
    const rebuilt = host.runtime.rebuildImage('personal-agent:test');
    await host.plane.upgrade('bob');
    expect(host.store.get('bob')?.imageId).toBe(rebuilt);
    host.runtime.calls.length = 0;
    await host.runtime.start(onImage(rebuilt), { modelApiKey: KEY });
    await host.plane.reconcile();
    expect(host.runtime.calls).not.toContain(`releaseImage:${rebuilt}`);
  });

  it('does nothing when every unit is where its record says', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    const report = await host.plane.reconcile();
    expect(report).toEqual({
      guard: 'verified',
      started: [],
      stopped: [],
      failed: [],
      orphans: [],
      unhealthy: [],
      backedOff: [],
    });
  });

  it('fails closed: with the guard unverified every running unit is stopped and none is started', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    const report = await host.plane.reconcile();
    expect(report.guard).toBe('unverified');
    expect(report.stopped.sort()).toEqual(['alice', 'bob']);
    expect((await host.runtime.list()).every((u) => u.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');

    const again = await host.plane.reconcile();
    expect(again.started).toEqual([]);
    expect((await host.runtime.list()).every((u) => u.state === 'stopped')).toBe(true);

    host.runtime.setGuard('verified');
    const recovered = await host.plane.reconcile();
    expect(recovered.started.sort()).toEqual(['alice', 'bob']);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('active');
  });

  it('attempts every stop and reports audit failure without calling a successful stop failed', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    host.audit.append = async () => {
      throw new Error('disk unavailable');
    };

    const report = await host.plane.reconcile();
    expect(report.guard).toBe('unverified');
    expect(report.stopped.sort()).toEqual(['alice', 'bob']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: 'audit: write failed' },
      { account: 'bob', reason: 'audit: write failed' },
      { account: '*', reason: 'audit: write failed' },
    ]);
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('continues after a stop and audit failure and reports both independently', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    host.runtime.failNext('stop', new Error('stop unavailable'));
    host.audit.append = async () => {
      throw new Error('disk unavailable');
    };

    const report = await host.plane.reconcile();
    expect(report.stopped).toEqual(['bob']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: 'stop unavailable' },
      { account: 'alice', reason: 'audit: write failed' },
      { account: 'bob', reason: 'audit: write failed' },
      { account: '*', reason: 'audit: write failed' },
    ]);
    expect((await host.runtime.inspect('alice')).state).toBe('running');
    expect((await host.runtime.inspect('bob')).state).toBe('stopped');
  });

  it('does not misreport a started unit or back it off when audit fails', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.crash('alice');
    host.runtime.crash('bob');
    const append = host.audit.append.bind(host.audit);
    let first = true;
    host.audit.append = async (entry) => {
      if (first) {
        first = false;
        throw new Error('disk unavailable');
      }
      await append(entry);
    };

    const report = await host.plane.reconcile();
    expect(report.started.sort()).toEqual(['alice', 'bob']);
    expect(report.failed).toEqual([{ account: 'alice', reason: 'audit: write failed' }]);
    expect((await host.plane.reconcile()).backedOff).toEqual([]);
    expect((await host.runtime.inspect('alice')).state).toBe('running');
    expect((await host.runtime.inspect('bob')).state).toBe('running');
  });

  it('retries an orphan audit after a failed write', async () => {
    const host = await makeHost();
    await host.runtime.provision(unitSpecFor('stray'));
    await host.runtime.start(unitSpecFor('stray'), {});
    const append = host.audit.append.bind(host.audit);
    let first = true;
    host.audit.append = async (entry) => {
      if (first) {
        first = false;
        throw new Error('disk unavailable');
      }
      await append(entry);
    };

    expect((await host.plane.reconcile()).failed).toEqual([
      { account: 'stray', reason: 'audit: write failed' },
    ]);
    expect((await host.plane.reconcile()).orphans).toEqual(['stray']);
    expect(
      (await host.auditLines()).filter((line) => line.command === 'reconcile-orphan'),
    ).toHaveLength(1);
  });

  it('keeps guard audit entries the log could not take and writes them after a restart, in order', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const path = join(host.dir, 'audit.log');
    await rm(path);
    await mkdir(path);

    const report = await host.plane.reconcile();
    expect(report.stopped).toEqual(['alice']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: 'audit: write failed' },
      { account: '*', reason: 'audit: write failed' },
    ]);

    await rm(path, { recursive: true });
    await AuditLog.open(path);
    expect(await host.auditLines()).toMatchObject([
      { command: 'reconcile-stop', account: 'alice', result: 'ok' },
      { command: 'reconcile', account: null, result: 'failed' },
    ]);
  });

  it('serves every account as unavailable while a unit would not stop, and restores the routes once the guard is verified', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('active');
    host.runtime.setGuard('unverified');
    host.runtime.failNext('stop', new Error('stop unavailable'));

    const report = await host.plane.reconcile();
    expect(report.failed).toEqual([{ account: 'alice', reason: 'stop unavailable' }]);
    expect((await host.runtime.inspect('alice')).state).toBe('running');
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
    expect((await host.plane.health()).problems.map((problem) => problem.kind)).toContain('routes');

    host.runtime.setGuard('verified');
    const verified = await host.plane.reconcile();
    expect(verified.started).toEqual([]);
    expect(verified.stopped).toEqual([]);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('active');
    expect((await host.plane.health()).problems).toEqual([]);
  });

  it('serves every account as unavailable when the units cannot be listed', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    host.runtime.failNext('list', new Error('list unavailable'));
    // The route build must not ask the runtime what runs: it cannot answer.
    const report = await host.plane.reconcile();
    expect(report.failed).toEqual([{ account: '*', reason: 'list unavailable' }]);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('stops the other units when one stop never completes, and records it as that unit failing', async () => {
    const timers = manualTimers();
    const host = await makeHost({ schedule: timers.schedule });
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    const stop = host.runtime.stop.bind(host.runtime);
    host.runtime.stop = (account) =>
      account === 'alice' ? new Promise<void>(() => undefined) : stop(account);

    const report = await expireUntilDone(host.plane.reconcile(), timers, STEP_TIMEOUT_MS.stop);
    expect(report.stopped).toEqual(['bob']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: `stop timed out after ${STEP_TIMEOUT_MS.stop} ms` },
    ]);
    expect((await host.runtime.inspect('bob')).state).toBe('stopped');
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
    expect(
      (await host.auditLines()).filter((line) => line.command === 'reconcile-stop'),
    ).toMatchObject([
      { account: 'alice', result: 'failed' },
      { account: 'bob', result: 'ok' },
    ]);
  });

  it('does not stall a pass whose guard is verified when a stop never completes', async () => {
    const timers = manualTimers();
    const host = await makeHost({ schedule: timers.schedule });
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    await host.plane.suspend('alice');
    await host.plane.suspend('bob');
    // Both units run although both accounts are suspended, so the pass must stop them.
    for (const account of ['alice', 'bob']) {
      const record = host.store.get(account);
      if (!record) throw new Error('no record');
      await host.runtime.start(
        unitSpecFor(account, { installId: host.store.installId, subnetSlot: record.subnetSlot }),
        {},
      );
    }
    const stop = host.runtime.stop.bind(host.runtime);
    host.runtime.stop = (account) =>
      account === 'alice' ? new Promise<void>(() => undefined) : stop(account);

    const report = await expireUntilDone(host.plane.reconcile(), timers, STEP_TIMEOUT_MS.stop);
    expect(report.guard).toBe('verified');
    expect(report.stopped).toEqual(['bob']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: `stop timed out after ${STEP_TIMEOUT_MS.stop} ms` },
    ]);
    expect((await host.runtime.inspect('bob')).state).toBe('stopped');
    // The control plane's lock is free again.
    expect((await host.plane.show('bob')).state).toBe('suspended');
  });

  it('does not stall a pass whose guard is verified when listing never completes', async () => {
    const timers = manualTimers();
    const host = await makeHost({ schedule: timers.schedule });
    await host.plane.add(addInput('alice'));
    host.runtime.list = () => new Promise(() => undefined);

    const outcome = host.plane.reconcile().then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(await expireUntilDone(outcome, timers, STEP_TIMEOUT_MS.list)).toMatchObject({
      message: `list timed out after ${STEP_TIMEOUT_MS.list} ms`,
    });
    expect((await host.plane.show('alice')).state).toBe('active');
  });

  it('goes on when listing never completes', async () => {
    const timers = manualTimers();
    const host = await makeHost({ schedule: timers.schedule });
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    host.runtime.list = () => new Promise(() => undefined);

    const report = await expireUntilDone(host.plane.reconcile(), timers, STEP_TIMEOUT_MS.list);
    expect(report.failed).toEqual([
      { account: '*', reason: `list timed out after ${STEP_TIMEOUT_MS.list} ms` },
    ]);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('goes on when an audit write never completes, and reports each entry it lost', async () => {
    const timers = manualTimers();
    const host = await makeHost({ schedule: timers.schedule });
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    host.audit.append = () => new Promise<void>(() => undefined);

    const report = await expireUntilDone(host.plane.reconcile(), timers, STEP_TIMEOUT_MS.audit);
    expect(report.stopped).toEqual(['alice']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: 'audit: write failed' },
      { account: '*', reason: 'audit: write failed' },
    ]);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('goes on when the route update never completes', async () => {
    const timers = manualTimers();
    const host = await makeHost({ schedule: timers.schedule });
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    host.proxy.apply = () => new Promise(() => undefined);

    const report = await expireUntilDone(host.plane.reconcile(), timers, STEP_TIMEOUT_MS.routes);
    expect(report.stopped).toEqual(['alice']);
    expect(report.failed).toEqual([
      { account: '*', reason: `routes: apply timed out after ${STEP_TIMEOUT_MS.routes} ms` },
    ]);
    expect((await host.auditLines()).at(-1)).toMatchObject({
      command: 'reconcile-routes',
      result: 'failed',
    });
  });

  it('reports a failed route update after stopping units and retries it on the next pass', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    host.proxy.failNext(new Error('proxy unavailable'));

    const first = await host.plane.reconcile();
    expect(first.guard).toBe('unverified');
    expect(first.stopped).toEqual(['alice']);
    expect(first.failed).toEqual([{ account: '*', reason: 'routes: proxy unavailable' }]);
    expect((await host.auditLines()).at(-1)).toMatchObject({
      command: 'reconcile-routes',
      result: 'failed',
      reason: 'proxy unavailable',
    });

    const second = await host.plane.reconcile();
    expect(second.guard).toBe('unverified');
    expect(second.failed).toEqual([]);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('stops every unit before a failed startup recovery propagates, when the guard is unverified', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    host.runtime.recoverProviderChecks = async () => {
      throw new Error('Fixture check cleanup failed');
    };

    await expect(host.plane.recover()).rejects.toThrow('Fixture check cleanup failed');
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('treats a guard probe that throws as unverified', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.failNext('describe');
    const report = await host.plane.reconcile();
    expect(report.guard).toBe('unverified');
    expect((await host.runtime.inspect('alice')).state).toBe('stopped');
  });

  it('restarts a crashed unit with its stored key and updates the route', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.crash('alice');
    const report = await host.plane.reconcile();
    expect(report.started).toEqual(['alice']);
    expect(host.runtime.wasStartedWithKey('alice', KEY)).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('active');
  });

  it('backs off after a failed restart, growing the wait', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.crash('alice');
    host.runtime.failNext('start');
    host.runtime.failNext('start');
    expect((await host.plane.reconcile()).failed).toHaveLength(1);
    expect((await host.plane.reconcile()).backedOff).toEqual(['alice']);

    host.clock.now += 1_000;
    expect((await host.plane.reconcile()).failed).toHaveLength(1);
    host.clock.now += 1_000;
    expect((await host.plane.reconcile()).backedOff).toEqual(['alice']);
    host.clock.now += 1_000;
    const done = await host.plane.reconcile();
    expect(done.started).toEqual(['alice']);
    expect((await host.plane.reconcile()).backedOff).toEqual([]);
  });

  it('keeps a key out of the report and audit when a restart fails', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.crash('alice');
    host.runtime.failNext('start', new Error(`engine echoed ${KEY}`));
    const report = await host.plane.reconcile();
    expect(JSON.stringify(report)).not.toContain(KEY);
    expect(JSON.stringify(report)).toContain('[redacted]');
    expect(await host.auditText()).not.toContain(KEY);
  });

  it('stops a unit that runs for a suspended account', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    const record = host.store.get('alice');
    if (!record) throw new Error('missing');
    await host.store.put({ ...record, state: 'suspended' });
    const report = await host.plane.reconcile();
    expect(report.stopped).toEqual(['alice']);
    expect((await host.runtime.inspect('alice')).state).toBe('stopped');
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('suspended');
  });

  it('reports units with no record and never deletes them', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.runtime.provision(unitSpecFor('stray'));
    await host.runtime.start(unitSpecFor('stray'), {});
    const first = await host.plane.reconcile();
    const second = await host.plane.reconcile();
    expect(first.orphans).toEqual(['stray']);
    expect(second.orphans).toEqual(['stray']);
    expect((await host.runtime.inspect('stray')).state).toBe('running');
    const audited = (await host.auditLines()).filter((l) => l.command === 'reconcile-orphan');
    expect(audited).toHaveLength(1);
  });

  it('flags a running unit that reports unhealthy without touching it', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    const original = host.runtime.list.bind(host.runtime);
    host.runtime.list = async () => (await original()).map((u) => ({ ...u, healthy: false }));
    const report = await host.plane.reconcile();
    expect(report.unhealthy).toEqual(['alice']);
    expect(report.started).toEqual([]);
  });

  it('runs one operation at a time alongside commands', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.crash('alice');
    const [report, view] = await Promise.all([host.plane.reconcile(), host.plane.show('alice')]);
    expect(report.started).toEqual(['alice']);
    expect(view.runtime).toMatchObject({ state: 'running' });
  });

  it('applies the routes again on a later pass when the proxy refused them', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.crash('alice');
    host.proxy.failNext();
    const first = await host.plane.reconcile();
    expect(first.started).toEqual(['alice']);
    expect(first.failed).toEqual([{ account: '*', reason: expect.stringContaining('routes') }]);
    const applied = host.proxy.history.length;

    const second = await host.plane.reconcile();
    expect(second.failed).toEqual([]);
    expect(host.proxy.history.length).toBe(applied + 1);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('active');

    // Once they are current, a quiet pass applies nothing.
    await host.plane.reconcile();
    expect(host.proxy.history.length).toBe(applied + 1);
  });
});
