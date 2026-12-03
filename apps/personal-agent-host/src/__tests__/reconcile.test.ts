import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { FakeRuntime } from '../runtime/fake.js';
import { unitSpecFor } from '../runtime/testing/contract.js';
import { addInput, cleanTempDirs, KEY, makeHost } from './harness.js';

afterEach(cleanTempDirs);

describe('reconcile', () => {
  it('attempts all stops before audit when provider recovery fails and the guard is unverified', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    const original = new Error('provider recovery unavailable');
    vi.spyOn(host.store, 'listProviderOperations').mockImplementation(() => {
      throw original;
    });
    const enteredAudit = Promise.withResolvers<void>();
    const finishAudit = Promise.withResolvers<void>();
    vi.spyOn(host.audit, 'append').mockImplementation(async () => {
      enteredAudit.resolve();
      await finishAudit.promise;
    });
    host.runtime.calls.length = 0;
    const result = host.plane.reconcile().catch((error: unknown) => error);
    await enteredAudit.promise;
    expect(host.runtime.calls.filter((call) => call.startsWith('stop:'))).toEqual([
      'stop:alice',
      'stop:bob',
    ]);
    expect(host.runtime.calls.some((call) => call.startsWith('start:'))).toBe(false);
    finishAudit.resolve();
    const error = await result;
    expect(error).toMatchObject({ cause: original });
    expect(error).toHaveProperty('message', expect.stringContaining('routes:'));
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
  });

  it('continues emergency stops after a stop failure and reports recovery and stop failures', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    const original = new Error('recovery failed');
    vi.spyOn(host.store, 'listProviderOperations').mockImplementation(() => {
      throw original;
    });
    const applyRoutes = vi.spyOn(host.proxy, 'apply');
    const stop = host.runtime.stop.bind(host.runtime);
    vi.spyOn(host.runtime, 'stop').mockImplementation(async (account) => {
      if (account === 'alice') throw new Error('stop unavailable');
      await stop(account);
    });
    const error: unknown = await host.plane.reconcile().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ cause: original });
    expect(error).toHaveProperty('message', expect.stringContaining('alice: stop: unknown (ref '));
    expect(error).toHaveProperty('message', expect.stringContaining('routes: not updated'));
    expect(applyRoutes).not.toHaveBeenCalled();
    expect((await host.runtime.inspect('alice')).state).toBe('running');
    expect((await host.runtime.inspect('bob')).state).toBe('stopped');
  });

  it('preserves the recovery error without stopping or starting units when the guard is verified', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    const original = new Error('recovery failed');
    vi.spyOn(host.store, 'listProviderOperations').mockImplementation(() => {
      throw original;
    });
    host.runtime.calls.length = 0;
    await expect(host.plane.reconcile()).rejects.toBe(original);
    expect(host.runtime.calls.some((call) => /^(?:start|stop):/u.test(call))).toBe(false);
    expect((await host.runtime.inspect('alice')).state).toBe('running');
  });

  it('checks the guard and stops units on startup recovery failure', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    const original = new Error('cleanup failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValue(original);
    const error: unknown = await host.plane.recover().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ cause: original });
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('stops an existing unit reported as stopped after a startup recovery failure', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const original = new Error('cleanup failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValue(original);
    const list = host.runtime.list.bind(host.runtime);
    vi.spyOn(host.runtime, 'list').mockImplementation(async () =>
      (await list()).map((unit) => ({ ...unit, state: 'stopped' })),
    );
    const error: unknown = await host.plane.recover().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ cause: original });
    expect((await host.runtime.inspect('alice')).state).toBe('stopped');
  });

  it('treats a failed guard probe as unverified when storing recovery fails', async () => {
    const host = await makeHost();
    await host.plane.add(
      addInput('alice', {
        provider: { type: 'openai', model: 'old', baseUrl: 'https://relay.example.test/v1' },
      }),
    );
    await host.plane.add(addInput('bob'));
    const prepared = await host.plane.prepareProviderOperation('alice', randomUUID(), {
      model: 'new',
      expectedRevision: null,
    });
    await host.store.putProviderOperation({ ...prepared, status: 'running' });
    const original = new Error('store sync failed');
    vi.spyOn(host.store, 'putProviderOperation').mockRejectedValue(original);
    vi.spyOn(host.runtime, 'describe').mockRejectedValue(new Error('guard probe failed'));
    const error: unknown = await host.plane.reconcile().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ cause: original });
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
  });

  it('reports a unit enumeration failure without rebuilding routes', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const original = new Error('recovery failed');
    vi.spyOn(host.store, 'listProviderOperations').mockImplementation(() => {
      throw original;
    });
    vi.spyOn(host.runtime, 'list').mockRejectedValue(new Error('unit enumeration failed'));
    const applyRoutes = vi.spyOn(host.proxy, 'apply');
    const error: unknown = await host.plane.reconcile().catch((failure: unknown) => failure);
    expect(error).toMatchObject({ cause: original });
    expect(error).toHaveProperty('message', expect.stringContaining('list: unknown (ref '));
    expect(error).toHaveProperty('message', expect.stringContaining('routes: not updated'));
    expect(applyRoutes).not.toHaveBeenCalled();
  });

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
    // A successful repeated stop is reported even if the unit was already stopped.
    expect(again.stopped.sort()).toEqual(['alice', 'bob']);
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
    expect(report.failed).toEqual([{ account: '*', reason: 'audit: write failed' }]);
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
  });

  it('continues after a stop and audit failure and reports both independently', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    host.runtime.failNext('stop', new Error('stop unavailable'));
    const applyRoutes = vi.spyOn(host.proxy, 'apply');
    host.audit.append = async () => {
      throw new Error('disk unavailable');
    };

    const report = await host.plane.reconcile();
    expect(report.stopped).toEqual(['bob']);
    expect(report.failed).toEqual([
      { account: 'alice', reason: expect.stringMatching(/^stop: unknown \(ref [0-9a-f]{16}\)$/u) as string },
      { account: '*', reason: 'routes: not updated because stopping units was incomplete' },
      { account: '*', reason: 'audit: write failed' },
      { account: 'alice', reason: 'audit: write failed' },
    ]);
    expect(applyRoutes).not.toHaveBeenCalled();
    expect((await host.runtime.inspect('alice')).state).toBe('running');
    expect((await host.runtime.inspect('bob')).state).toBe('stopped');
  });

  it('attempts every guard stop and updates routes before waiting for audit', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    const enteredAudit = Promise.withResolvers<void>();
    const finishAudit = Promise.withResolvers<void>();
    vi.spyOn(host.audit, 'append').mockImplementation(async () => {
      enteredAudit.resolve();
      await finishAudit.promise;
    });
    const report = host.plane.reconcile();
    await enteredAudit.promise;
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor('alice.agents.example.test')?.kind).toBe('unavailable');
    expect(host.proxy.siteFor('bob.agents.example.test')?.kind).toBe('unavailable');
    finishAudit.resolve();
    expect((await report).stopped.sort()).toEqual(['alice', 'bob']);
  });

  it('records one unchanged guard outage while reporting and retrying every stop on every pass', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    host.runtime.calls.length = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      expect((await host.plane.reconcile()).stopped.sort()).toEqual(['alice', 'bob']);
    }
    expect(host.runtime.calls.filter((call) => call === 'stop:alice')).toHaveLength(20);
    expect(host.runtime.calls.filter((call) => call === 'stop:bob')).toHaveLength(20);
    let records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile');
    expect(records).toHaveLength(1);
    expect(records[0]?.reason).toContain('stops succeeded: 2; stops failed: 0');

    host.runtime.setGuard('verified');
    await host.plane.reconcile();
    records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile');
    expect(records.at(-1)).toMatchObject({ result: 'recovered' });
    host.runtime.setGuard('unverified');
    await host.plane.reconcile();
    records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile');
    expect(records).toHaveLength(3);
  });

  it('reports repeated stop failures on every pass and summarizes the unchanged failure once', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    host.runtime.setGuard('unverified');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      host.runtime.failNext('stop', new Error('stop unavailable'));
      const report = await host.plane.reconcile();
      expect(report.failed).toContainEqual({
        account: 'alice', reason: expect.stringMatching(/^stop: unknown \(ref [0-9a-f]{16}\)$/u),
      });
      expect(report.stopped).toEqual(['bob']);
    }
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile');
    expect(records).toHaveLength(1);
    expect(records[0]?.reason).toContain('stops succeeded: 1; stops failed: 1');
    const stopRecords = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(stopRecords).toHaveLength(1);
    expect(stopRecords[0]).toMatchObject({ account: 'alice', result: 'failed' });
    const recoveredStop = await host.plane.reconcile();
    expect(recoveredStop.failed).toEqual([]);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile')).toHaveLength(2);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop').at(-1))
      .toMatchObject({ account: 'alice', result: 'recovered', reason: 'stop succeeded' });
  });

  it('summarizes an unchanged recovery failure once while retrying all stops', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const original = new Error('cleanup failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValue(original);
    host.runtime.calls.length = 0;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const error: unknown = await host.plane.recover().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ cause: original });
    }
    expect(host.runtime.calls.filter((call) => call === 'stop:alice')).toHaveLength(3);
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile');
    expect(records).toHaveLength(1);
    expect(records[0]?.reason).toContain('provider recovery failed: true');
  });

  it('retries the guard summary when its audit write fails', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let rejectFirst = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (rejectFirst) {
        rejectFirst = false;
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    expect((await host.plane.reconcile()).failed).toContainEqual({
      account: '*', reason: 'audit: write failed',
    });
    expect((await host.plane.reconcile()).failed).toEqual([]);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile')).toHaveLength(1);
  });

  it('records every distinct failed account and changed reason without disclosing errors', async () => {
    const host = await makeHost();
    const accounts = ['alice', 'bob', 'charlie', 'delta', 'echo', 'foxtrot', 'golf'];
    for (const id of accounts) await host.plane.add(addInput(id));
    host.runtime.setGuard('unverified');
    const queueFailures = (lastReason: string) => {
      for (let index = 0; index < accounts.length; index += 1) {
        const detail = index === accounts.length - 1 ? lastReason : `failure-${index}`;
        host.runtime.failNext('stop', new Error(`${KEY}: ${detail}`));
      }
    };
    queueFailures('first');
    const first = await host.plane.reconcile();
    expect(first.failed.filter((entry) => entry.account !== '*')).toHaveLength(accounts.length);
    let failures = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(failures.map((entry) => entry.account).sort()).toEqual(accounts);
    expect(failures.every((entry) => entry.result === 'failed')).toBe(true);
    expect(JSON.stringify(first)).not.toContain(KEY);
    expect(await host.auditText()).not.toContain(KEY);
    const lastOriginalReason = failures.find((entry) => entry.account === 'golf')?.reason;

    queueFailures('first');
    await host.plane.reconcile();
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop')).toHaveLength(accounts.length);
    queueFailures('changed');
    await host.plane.reconcile();
    failures = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(failures).toHaveLength(accounts.length + 1);
    expect(failures.at(-1)).toMatchObject({ account: 'golf', result: 'failed' });
    expect(failures.at(-1)?.reason).not.toEqual(lastOriginalReason);
    await host.runtime.destroy('golf');
    await host.runtime.provision(unitSpecFor('hotel'));
    queueFailures('new account');
    await host.plane.reconcile();
    failures = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(failures.slice(-2)).toEqual(expect.arrayContaining([
      expect.objectContaining({ account: 'golf', result: 'failed', reason: 'unit no longer listed; stop outcome unknown' }),
      expect.objectContaining({ account: 'hotel', result: 'failed' }),
    ]));
    expect(await host.auditText()).not.toContain(KEY);
  });

  it('retries a failed account audit and records stop recovery', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let failFirst = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop' && failFirst) {
        failFirst = false;
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    host.runtime.failNext('stop', new Error('not ready'));
    expect((await host.plane.reconcile()).failed).toContainEqual({
      account: 'alice', reason: 'audit: write failed',
    });
    host.runtime.failNext('stop', new Error('not ready'));
    await host.plane.reconcile();
    await host.plane.reconcile();
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(records.map((entry) => entry.result)).toEqual(['failed', 'recovered']);
  });

  it('retains an unaudited stop failure when the next stop succeeds', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let failOnce = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop' && failOnce) {
        failOnce = false;
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    host.runtime.failNext('stop', new Error('first failure'));
    const first = await host.plane.reconcile();
    expect(first.failed).toContainEqual({ account: 'alice', reason: 'audit: write failed' });
    await host.plane.reconcile();
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(records.map((entry) => entry.result)).toEqual(['failed', 'recovered']);
  });

  it('bounds pending audit changes and records an explicit omission count', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let auditUnavailable = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop' && auditUnavailable) throw new Error('audit unavailable');
      await append(entry);
    });
    for (let index = 0; index < 10; index += 1) {
      host.runtime.failNext('stop', new Error(`failure ${index}`));
      const report = await host.plane.reconcile();
      expect(report.failed).toContainEqual({ account: 'alice', reason: 'audit: write failed' });
    }
    auditUnavailable = false;
    host.runtime.failNext('stop', new Error('failure 9'));
    await host.plane.reconcile();
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(records).toHaveLength(9);
    expect(records.at(-1)?.reason).toBe('2 additional state changes could not be retained while audit was unavailable');
  });

  it('reports the omission before newer events after a partial flush', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let allowance = 0;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop') {
        if (allowance === 0) throw new Error('audit unavailable');
        allowance -= 1;
      }
      await append(entry);
    });
    for (let index = 0; index < 10; index += 1) {
      host.runtime.failNext('stop', new Error(`failure ${index}`));
      await host.plane.reconcile();
    }
    allowance = 3;
    host.runtime.failNext('stop', new Error('failure 10'));
    await host.plane.reconcile();
    host.runtime.failNext('stop', new Error('failure 11'));
    await host.plane.reconcile();
    allowance = 100;
    host.runtime.failNext('stop', new Error('failure 11'));
    await host.plane.reconcile();
    let records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(records).toHaveLength(9);
    expect(records.at(-1)?.reason).toBe('4 additional state changes could not be retained while audit was unavailable');
    host.runtime.failNext('stop', new Error('failure 12'));
    await host.plane.reconcile();
    records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(records).toHaveLength(10);
    expect(records.at(-1)?.reason).toMatch(/^stop: unknown \(ref [0-9a-f]{16}\)$/u);
  });

  it('bounds total tracked audit keys and summarizes overflow without repeating an unchanged set', async () => {
    const host = await makeHost();
    await host.runtime.provision(unitSpecFor('base'));
    const [unit] = await host.runtime.list();
    if (!unit) throw new Error('expected unit');
    vi.spyOn(host.runtime, 'list').mockResolvedValue(
      Array.from({ length: 260 }, (_, index) => ({
        ...unit, account: `a${index.toString().padStart(3, '0')}`,
      })),
    );
    host.runtime.setGuard('unverified');
    vi.spyOn(host.runtime, 'stop').mockRejectedValue(new Error('cannot stop'));
    const first = await host.plane.reconcile();
    expect(first.failed.filter((entry) => entry.account !== '*')).toHaveLength(260);
    expect(first.failed).toContainEqual({
      account: '*', reason: expect.stringMatching(/^guard audit capacity exceeded; \d+ observations not retained$/u),
    });
    const states = Reflect.get(Reflect.get(host.plane, 'reconciler'), 'guardFailureAudit') as Map<string, { pending: unknown[] }>;
    expect(states.size).toBeLessThanOrEqual(257);
    expect([...states.values()].reduce((sum, state) => sum + state.pending.length, 0)).toBeLessThanOrEqual(257 * 8);
    const originalLines = await host.auditLines();
    const overflows = originalLines.filter((entry) => entry.command === 'reconcile-overflow');
    expect(overflows).toHaveLength(1);
    expect(overflows[0]?.reason).toMatch(/guard audit observations not retained due to capacity/u);
    await host.plane.reconcile();
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile-overflow')).toHaveLength(1);
  });

  it('keeps the global audit bound while unavailable and flushes the overflow on verified recovery', async () => {
    const host = await makeHost();
    await host.runtime.provision(unitSpecFor('base'));
    const [unit] = await host.runtime.list();
    if (!unit) throw new Error('expected unit');
    vi.spyOn(host.runtime, 'list').mockResolvedValue(
      Array.from({ length: 260 }, (_, index) => ({
        ...unit, account: `a${index.toString().padStart(3, '0')}`,
      })),
    );
    host.runtime.setGuard('unverified');
    vi.spyOn(host.runtime, 'stop').mockRejectedValue(new Error('cannot stop'));
    const append = host.audit.append.bind(host.audit);
    let auditUnavailable = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (auditUnavailable && (entry.command === 'reconcile-stop' || entry.command === 'reconcile-overflow')) {
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    await host.plane.reconcile();
    const states = Reflect.get(Reflect.get(host.plane, 'reconciler'), 'guardFailureAudit') as Map<string, { pending: unknown[] }>;
    expect(states.size).toBeLessThanOrEqual(257);
    expect([...states.values()].reduce((sum, state) => sum + state.pending.length, 0)).toBeLessThanOrEqual(257 * 8);

    auditUnavailable = false;
    host.runtime.setGuard('verified');
    const original = new Error('recovery failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValue(original);
    await expect(host.plane.recover()).rejects.toBe(original);
    const records = await host.auditLines();
    expect(records.filter((entry) => entry.command === 'reconcile-stop')).toHaveLength(255);
    expect(records.filter((entry) => entry.command === 'reconcile-overflow')).toHaveLength(1);
  });

  it('retains an unaudited failure when its unit disappears', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let failOnce = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop' && failOnce) {
        failOnce = false;
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    host.runtime.failNext('stop', new Error('first failure'));
    await host.plane.reconcile();
    await host.runtime.destroy('alice');
    await host.plane.reconcile();
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop');
    expect(records.map((entry) => entry.result)).toEqual(['failed', 'failed']);
    expect(records.at(-1)?.reason).toBe('unit no longer listed; stop outcome unknown');
  });

  it.each(['reconcile-list', 'reconcile-routes'])(
    'retains an unaudited %s failure when the next attempt succeeds',
    async (command) => {
      const host = await makeHost();
      await host.plane.add(addInput('alice'));
      host.runtime.setGuard('unverified');
      const append = host.audit.append.bind(host.audit);
      let failOnce = true;
      vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
        if (entry.command === command && failOnce) {
          failOnce = false;
          throw new Error('audit unavailable');
        }
        await append(entry);
      });
      if (command === 'reconcile-list') host.runtime.failNext('list', new Error('list failed'));
      else host.proxy.failNext(new Error('route failed'));
      const first = await host.plane.reconcile();
      expect(first.failed).toContainEqual({ account: '*', reason: 'audit: write failed' });
      await host.plane.reconcile();
      const records = (await host.auditLines()).filter((entry) => entry.command === command);
      expect(records.map((entry) => entry.result)).toEqual(['failed', 'recovered']);
    },
  );

  it('retains pending guard audits when recovery rejects after the guard verifies', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let failOnce = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop' && failOnce) {
        failOnce = false;
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    host.runtime.failNext('stop', new Error('first failure'));
    await host.plane.reconcile();
    host.runtime.setGuard('verified');
    const recoveryError = new Error('cleanup failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValueOnce(recoveryError);
    await expect(host.plane.recover()).rejects.toBe(recoveryError);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop')).toHaveLength(1);
    await host.plane.reconcile();
    const lines = await host.auditLines();
    expect(lines.filter((entry) => entry.command === 'reconcile-stop')).toHaveLength(1);
    expect(lines.filter((entry) => entry.command === 'reconcile').at(-1)?.result).toBe('recovered');
  });

  it('retains an unaudited guard summary across a verified recovery failure', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let failOnce = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile' && entry.result === 'failed' && failOnce) {
        failOnce = false;
        throw new Error('audit unavailable');
      }
      await append(entry);
    });
    expect((await host.plane.reconcile()).failed).toContainEqual({
      account: '*', reason: 'audit: write failed',
    });
    host.runtime.setGuard('verified');
    const recoveryError = new Error('cleanup failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValueOnce(recoveryError);
    await expect(host.plane.recover()).rejects.toBe(recoveryError);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile').map((entry) => entry.result))
      .toEqual(['failed']);
    await host.plane.reconcile();
    const records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile');
    expect(records.map((entry) => entry.result)).toEqual(['failed', 'recovered']);
  });

  it('retries pending audits on each verified recovery failure without replacing that error', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const append = host.audit.append.bind(host.audit);
    let unavailable = true;
    vi.spyOn(host.audit, 'append').mockImplementation(async (entry) => {
      if (entry.command === 'reconcile-stop' && unavailable) throw new Error('audit unavailable');
      await append(entry);
    });
    host.runtime.failNext('stop', new Error('stop failed'));
    await host.plane.reconcile();
    host.runtime.setGuard('verified');
    const recoveryError = new Error('recovery failed');
    vi.spyOn(host.runtime, 'recoverProviderChecks').mockRejectedValue(recoveryError);
    host.runtime.calls.length = 0;
    await expect(host.plane.recover()).rejects.toBe(recoveryError);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop')).toHaveLength(0);
    unavailable = false;
    await expect(host.plane.recover()).rejects.toBe(recoveryError);
    expect((await host.auditLines()).filter((entry) => entry.command === 'reconcile-stop')).toHaveLength(1);
    expect(host.runtime.calls.some((call) => /^(?:start|stop):/u.test(call))).toBe(false);
  });

  it('audits changed proxy failures and recovery without retaining unsafe error text', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    const errors = [`${KEY} first`, `${KEY} first`, `${KEY} changed`];
    for (const error of errors) {
      host.proxy.failNext(new Error(error));
      const report = await host.plane.reconcile();
      expect(JSON.stringify(report)).not.toContain(KEY);
    }
    let records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-routes');
    expect(records.map((entry) => entry.result)).toEqual(['failed', 'failed']);
    expect(records[0]?.reason).not.toEqual(records[1]?.reason);
    expect(await host.auditText()).not.toContain(KEY);
    await host.plane.reconcile();
    records = (await host.auditLines()).filter((entry) => entry.command === 'reconcile-routes');
    expect(records.at(-1)).toMatchObject({ result: 'recovered', reason: 'route update succeeded' });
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
    expect((await host.auditLines()).filter((line) => line.command === 'reconcile-orphan')).toHaveLength(1);
  });


  it('reports a failed route update after stopping units and retries it on the next pass', async () => {
    const host = await makeHost();
    await host.plane.add(addInput('alice'));
    host.runtime.setGuard('unverified');
    host.proxy.failNext(new Error('proxy unavailable'));

    const first = await host.plane.reconcile();
    expect(first.guard).toBe('unverified');
    expect(first.stopped).toEqual(['alice']);
    expect(first.failed).toEqual([{
      account: '*', reason: expect.stringMatching(/^routes: unknown \(ref [0-9a-f]{16}\)$/u) as string,
    }]);
    expect((await host.auditLines()).at(-1)).toMatchObject({
      command: 'reconcile-routes',
      result: 'failed',
      reason: expect.stringMatching(/^routes: unknown \(ref [0-9a-f]{16}\)$/u) as string,
    });

    const second = await host.plane.reconcile();
    expect(second.guard).toBe('unverified');
    expect(second.failed).toEqual([]);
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
