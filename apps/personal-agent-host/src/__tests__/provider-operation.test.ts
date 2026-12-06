import { ok as assert } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountStore } from '../accounts/store.js';
import { unitSpecOf } from '../unit-spec.js';
import { addInput, BASE_DOMAIN, cleanTempDirs, KEY, makeHost } from './harness.js';

afterEach(cleanTempDirs);

const ID = 'alice';
const HOSTNAME = `${ID}.${BASE_DOMAIN}`;
const RELAY = { type: 'openai', model: 'old-fixture', baseUrl: 'https://relay.example.test/v1' };
const NEW_MODEL = 'new-fixture';
const PREPARE = { model: NEW_MODEL, expectedRevision: null };
const PROBE_KEY = 'fixture-disposable-grant-secret';

describe('provider operation receipts', () => {
  it('durably marks execution, keeps the previous account until the candidate is healthy, and replays the result', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID, { provider: RELAY }));
    const operationId = randomUUID();
    const prepared = await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const oldKeyPath = join(host.dir, 'secrets', `${ID}.json`);
    const normalStart = host.runtime.start.bind(host.runtime);
    const verify = vi
      .spyOn(host.runtime, 'verifyProvider')
      .mockImplementationOnce(async (spec, secrets) => {
        const durable = await AccountStore.open(host.dir);
        expect(durable.getProviderOperation(ID, operationId)?.status).toBe('running');
        expect(durable.get(ID)?.provider).toEqual(RELAY);
        expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('unavailable');
        expect((await host.runtime.inspect(ID)).state).toBe('stopped');
        expect(spec.provider.model).toBe(NEW_MODEL);
        expect(secrets.modelApiKey).toBe(PROBE_KEY);
      });
    const start = vi.spyOn(host.runtime, 'start').mockImplementationOnce(async (spec, secrets) => {
      const durable = await AccountStore.open(host.dir);
      expect(durable.getProviderOperation(ID, operationId)?.status).toBe('running');
      expect(durable.get(ID)?.provider).toEqual(RELAY);
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('unavailable');
      expect(await readFile(oldKeyPath, 'utf8')).toContain(KEY);
      expect(secrets.modelApiKey).toBe(KEY);
      return normalStart(spec, secrets);
    });

    const result = await host.plane.executeProviderOperation(ID, operationId, {
      probeApiKey: PROBE_KEY,
    });
    expect(result).toMatchObject({
      status: 'committed',
      changed: true,
      providerRevision: prepared.candidateRevision,
    });
    const durable = await AccountStore.open(host.dir);
    expect(durable.getProviderOperation(ID, operationId)).toEqual(result);
    expect(durable.get(ID)).toMatchObject({
      provider: { ...RELAY, model: NEW_MODEL },
      providerRevision: result.providerRevision,
    });
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([
      `${ID}.${prepared.candidateRevision}.json`,
    ]);
    expect(await host.secrets.readAccountKey(ID, prepared.candidateRevision)).toBe(KEY);
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');
    expect(await host.plane.prepareProviderOperation(ID, operationId, PREPARE)).toEqual(result);
    expect(
      await host.plane.executeProviderOperation(ID, operationId, { probeApiKey: PROBE_KEY }),
    ).toEqual(result);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(await readFile(join(host.dir, 'accounts.json'), 'utf8')).not.toContain(PROBE_KEY);
    expect(await host.auditText()).not.toContain(PROBE_KEY);
  });

  it('keeps durable preparation inert, immutable and cancellable, and fences competing mutations', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    const operationId = randomUUID();
    const prepared = await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    await expect(
      host.plane.prepareProviderOperation(ID, operationId, { ...PREPARE, model: 'different' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      host.plane.prepareProviderOperation(ID, randomUUID(), PREPARE),
    ).rejects.toMatchObject({ code: 'busy' });
    await expect(
      host.plane.changeProvider(ID, {
        provider: { ...original.provider, model: 'different' },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ code: 'busy' });
    await expect(host.plane.suspend(ID)).rejects.toMatchObject({ code: 'busy' });
    await expect(host.plane.resume(ID)).rejects.toMatchObject({ code: 'busy' });
    await expect(host.plane.delete(ID, ID)).rejects.toMatchObject({ code: 'busy' });
    await expect(host.plane.upgrade({ all: true })).rejects.toMatchObject({ code: 'busy' });
    await expect(host.plane.backup(ID)).rejects.toMatchObject({ code: 'busy' });
    expect(await host.plane.ensureAccount(addInput(ID))).toEqual(original);
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    await reopened.plane.recover();
    expect(await reopened.plane.getProviderOperation(ID, operationId)).toEqual(prepared);
    const cancelled = await reopened.plane.cancelProviderOperation(ID, operationId);
    expect(cancelled.status).toBe('cancelled');
    expect(await reopened.plane.executeProviderOperation(ID, operationId, {})).toEqual(cancelled);
    expect(await reopened.plane.cancelProviderOperation(ID, operationId)).toEqual(cancelled);
    await expect(
      reopened.plane.prepareProviderOperation(ID, randomUUID(), {
        ...PREPARE,
        expectedRevision: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((await reopened.plane.suspend(ID)).state).toBe('suspended');
  });

  it('reads the persisted running receipt while verification holds the mutation queue', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const verifying = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(async () => {
      verifying.resolve();
      await release.promise;
    });
    const execution = host.plane.executeProviderOperation(ID, operationId, {});

    try {
      await verifying.promise;
      const result = await Promise.race([
        host.plane.getProviderOperation(ID, operationId),
        setTimeout(1_000, undefined, { ref: false }),
      ]);
      expect(result?.status).toBe('running');
      expect(result).toEqual(
        (await AccountStore.open(host.dir)).getProviderOperation(ID, operationId),
      );
    } finally {
      release.resolve();
      await execution;
    }
    expect((await host.plane.getProviderOperation(ID, operationId)).status).toBe('committed');
  });

  it.each(['cancel', 'prepare'] as const)(
    '%s can win admission with a waiting request without executing a cancelled change',
    async (first) => {
      const host = await makeHost();
      const account = await host.plane.add(addInput(ID, { provider: RELAY }));
      const binding = { ...PREPARE, accountCreatedAt: account.createdAt };
      const operationId = randomUUID();
      const verify = vi.spyOn(host.runtime, 'verifyProvider');
      const prepare = () => host.plane.prepareProviderOperation(ID, operationId, binding);
      const cancel = () => host.plane.cancelProviderOperation(ID, operationId, binding);
      const [firstResult, cancelled] = await (first === 'cancel'
        ? Promise.all([cancel(), prepare()])
        : Promise.all([prepare(), cancel()]));
      expect(firstResult.status).toBe(first === 'cancel' ? 'cancelled' : 'prepared');
      expect(cancelled.status).toBe('cancelled');
      expect(cancelled.candidateRevision).toBe(firstResult.candidateRevision);
      expect(await prepare()).toEqual(cancelled);
      expect(await host.plane.executeProviderOperation(ID, operationId, {})).toEqual(cancelled);
      expect(verify).not.toHaveBeenCalled();
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');
      expect((await AccountStore.open(host.dir)).get(ID)?.provider).toEqual(RELAY);
    },
  );

  it('can cancel a different missing nonce while a prepared operation reserves the account', async () => {
    const host = await makeHost();
    const account = await host.plane.add(addInput(ID));
    const binding = { ...PREPARE, accountCreatedAt: account.createdAt };
    const first = randomUUID();
    const second = randomUUID();
    const prepared = await host.plane.prepareProviderOperation(ID, first, binding);
    const cancelled = await host.plane.cancelProviderOperation(ID, second, binding);
    expect(await host.plane.getProviderOperation(ID, first)).toEqual(prepared);
    expect(cancelled.status).toBe('cancelled');
    expect(await host.plane.prepareProviderOperation(ID, second, binding)).toEqual(cancelled);
  });

  it('does not reveal an earlier account generation’s receipt to a different or recreated account', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    await host.plane.add(addInput('other'));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const receipt = await host.plane.cancelProviderOperation(ID, operationId);
    const verify = vi.spyOn(host.runtime, 'verifyProvider');

    await expect(host.plane.getProviderOperation('other', operationId)).rejects.toMatchObject({
      code: 'not-found',
    });
    await host.plane.delete(ID, ID);
    expect(await host.plane.getProviderOperation(ID, operationId)).toEqual(receipt);
    // The fixture's clock has not advanced since the first account was created.
    const replacement = await host.plane.add(addInput(ID));
    expect(replacement.createdAt).not.toBe(original.createdAt);
    const oldBinding = { ...PREPARE, accountCreatedAt: original.createdAt };
    const unrecorded = randomUUID();
    await expect(
      host.plane.cancelProviderOperation(ID, unrecorded, oldBinding),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      host.plane.prepareProviderOperation(ID, unrecorded, oldBinding),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(host.plane.getProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(
      host.plane.prepareProviderOperation(ID, operationId, PREPARE),
    ).rejects.toMatchObject({
      code: 'not-found',
    });
    expect((await host.plane.prepareProviderOperation(ID, randomUUID(), PREPARE)).status).toBe(
      'prepared',
    );
    expect(verify).not.toHaveBeenCalled();
  });

  it('rejects an old intent after same-clock recreation even if it never reached the host', async () => {
    const host = await makeHost();
    const account = await host.plane.add(addInput(ID));
    const intent = { ...PREPARE, accountCreatedAt: account.createdAt };
    await host.plane.delete(ID, ID);
    expect((await AccountStore.open(host.dir)).listProviderOperations()).toEqual([]);

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    const replacement = await reopened.plane.add(addInput(ID));
    expect(replacement.createdAt).not.toBe(account.createdAt);
    expect(replacement.providerRevision).toBe(account.providerRevision);
    const operationId = randomUUID();
    await expect(
      reopened.plane.prepareProviderOperation(ID, operationId, intent),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      reopened.plane.cancelProviderOperation(ID, operationId, intent),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((await AccountStore.open(host.dir)).listProviderOperations()).toEqual([]);
  });

  it('commits a same-model request without a runtime call and gives a receipt with no revision change', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID, { provider: RELAY }));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, {
      model: RELAY.model,
      expectedRevision: null,
    });
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const stop = vi.spyOn(host.runtime, 'stop');
    const result = await host.plane.executeProviderOperation(ID, operationId, {
      probeApiKey: PROBE_KEY,
    });
    expect(result).toMatchObject({ status: 'committed', providerRevision: null, changed: false });
    expect(await host.plane.show(ID)).toEqual(original);
    expect(stop).not.toHaveBeenCalled();
    expect(verify).not.toHaveBeenCalled();
  });

  it('commits a verified model on a suspended account without starting the normal unit', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    await host.plane.suspend(ID);
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const start = vi.spyOn(host.runtime, 'start');
    const result = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(result.status).toBe('committed');
    expect(verify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: { type: 'anthropic', model: NEW_MODEL } }),
      { modelApiKey: KEY },
    );
    expect(start).not.toHaveBeenCalled();
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('suspended');
    expect((await host.plane.show(ID)).runtime.state).toBe('stopped');
    expect((await host.plane.resume(ID)).providerRevision).toBe(result.providerRevision);
  });

  it('rolls back with a fixed receipt after verification fails and keeps the key and data', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID, { provider: RELAY }));
    host.runtime.writeState(ID, 'wiki/notes.md', 'old state');
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const verify = vi
      .spyOn(host.runtime, 'verifyProvider')
      .mockRejectedValueOnce(new Error(`private ${PROBE_KEY} ${KEY}`));

    const result = await host.plane.executeProviderOperation(ID, operationId, {
      probeApiKey: PROBE_KEY,
    });
    expect(result).toMatchObject({
      status: 'rolled_back',
      reason: 'verification_failed',
      providerRevision: null,
      changed: false,
    });
    expect(await host.plane.show(ID)).toEqual(original);
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');
    expect(host.runtime.wasStartedWithKey(ID, KEY)).toBe(true);
    expect(host.runtime.readState(ID, 'wiki/notes.md')).toBe('old state');
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
    expect(
      await host.plane.executeProviderOperation(ID, operationId, { probeApiKey: PROBE_KEY }),
    ).toEqual(result);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(await host.auditText()).not.toContain(PROBE_KEY);
  });

  it('keeps failed restoration open and retries it under the guard without repeating verification', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const verify = vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(async () => {
      host.runtime.setGuard('unverified');
      throw new Error('provider refused');
    });

    const recovery = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(recovery).toMatchObject({ status: 'recovery_required', reason: 'verification_failed' });
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('unavailable');
    await expect(host.plane.cancelProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'busy',
    });
    expect(await host.plane.executeProviderOperation(ID, operationId, {})).toEqual(recovery);
    await host.plane.reconcile();
    expect((await host.plane.getProviderOperation(ID, operationId)).status).toBe(
      'recovery_required',
    );
    host.runtime.setGuard('verified');
    await host.plane.reconcile();

    expect(await host.plane.getProviderOperation(ID, operationId)).toMatchObject({
      status: 'rolled_back',
      reason: 'verification_failed',
      changed: false,
    });
    expect(await host.plane.show(ID)).toEqual(original);
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('stops every unit when recovery cannot record its state and the guard is unverified', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    await host.plane.add(addInput('bob'));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(async () => {
      host.runtime.setGuard('unverified');
      throw new Error('provider refused');
    });
    expect(await host.plane.executeProviderOperation(ID, operationId, {})).toMatchObject({
      status: 'recovery_required',
    });
    expect((await host.runtime.inspect('bob')).state).toBe('running');
    vi.spyOn(host.store, 'putProviderOperation').mockRejectedValue(new Error('Fixture disk full'));

    await expect(host.plane.reconcile()).rejects.toThrow('Fixture disk full');
    expect((await host.runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(host.proxy.siteFor(`bob.${BASE_DOMAIN}`)?.kind).toBe('unavailable');
    expect(
      (await host.auditLines()).some(
        (line) => line.command === 'reconcile-stop' && line.account === 'bob',
      ),
    ).toBe(true);
  });

  it('starts and stops nothing when recovery cannot record its state under a verified guard', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    await host.plane.add(addInput('bob'));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(async () => {
      host.runtime.setGuard('unverified');
      throw new Error('provider refused');
    });
    await host.plane.executeProviderOperation(ID, operationId, {});
    host.runtime.setGuard('verified');
    vi.spyOn(host.store, 'putProviderOperation').mockRejectedValue(new Error('Fixture disk full'));
    const start = vi.spyOn(host.runtime, 'start');
    const stop = vi.spyOn(host.runtime, 'stop');

    await expect(host.plane.reconcile()).rejects.toThrow('Fixture disk full');
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect((await host.runtime.inspect('bob')).state).toBe('running');
    expect((await host.runtime.inspect(ID)).state).toBe('stopped');
  });

  it.each([
    { stage: 'initial fencing', state: 'active' },
    { stage: 'route restoration', state: 'active' },
    { stage: 'initial fencing', state: 'suspended' },
  ] as const)(
    'preserves the $state previous unit after a proxy timeout during $stage',
    async ({ stage, state }) => {
      const host = await makeHost();
      await host.plane.add(addInput(ID));
      if (state === 'suspended') await host.plane.suspend(ID);
      const original = await host.plane.show(ID);
      const operationId = randomUUID();
      await host.plane.prepareProviderOperation(ID, operationId, PREPARE);

      const beforeProbe = stage === 'initial fencing';
      let proxyDown = beforeProbe;
      const apply = host.proxy.apply.bind(host.proxy);
      vi.spyOn(host.proxy, 'apply').mockImplementation(async (sites) => {
        if (proxyDown) {
          await setTimeout(1);
          throw new Error('Fixture proxy timed out');
        }
        return apply(sites);
      });
      const stop = vi.spyOn(host.runtime, 'stop');
      const start = vi.spyOn(host.runtime, 'start');
      const cleanChecks = vi.spyOn(host.runtime, 'recoverProviderChecks');
      const verify = vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(async () => {
        proxyDown = true;
        throw new Error('Fixture model rejected the request');
      });

      const reason = beforeProbe ? 'runtime_failed' : 'verification_failed';
      const receipt = await host.plane.executeProviderOperation(ID, operationId, {});
      expect(receipt).toMatchObject({ status: 'recovery_required', reason });
      expect(await host.plane.show(ID)).toEqual(original);
      if (beforeProbe) {
        expect(stop).not.toHaveBeenCalled();
        expect(start).not.toHaveBeenCalled();
        expect(verify).not.toHaveBeenCalled();
      } else {
        expect(start).toHaveBeenCalledTimes(1);
        expect(verify).toHaveBeenCalledTimes(1);
      }
      const priorStartCount = start.mock.calls.length;
      const priorStopCount = stop.mock.calls.length;
      const priorProbeCount = verify.mock.calls.length;

      for (let pass = 0; pass < 2; pass++) {
        await host.plane.reconcile();
        expect(await host.plane.getProviderOperation(ID, operationId)).toMatchObject({
          status: 'recovery_required',
          reason,
        });
        expect(await host.plane.show(ID)).toEqual(original);
      }

      proxyDown = false;
      await host.plane.reconcile();
      expect(await host.plane.getProviderOperation(ID, operationId)).toMatchObject({
        status: 'rolled_back',
        reason,
        changed: false,
      });
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe(state);
      expect(await host.plane.show(ID)).toEqual(original);
      expect(stop).toHaveBeenCalledTimes(priorStopCount);
      expect(start).toHaveBeenCalledTimes(priorStartCount);
      expect(verify).toHaveBeenCalledTimes(priorProbeCount);
      expect(cleanChecks).toHaveBeenCalledTimes(4);
    },
  );

  it('restores the exact previous revision on restart after a candidate started before commit', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    const previous = await host.plane.changeProvider(ID, {
      provider: { type: 'anthropic', model: 'retained-model' },
      expectedRevision: null,
    });
    assert(previous.providerRevision);
    const operationId = randomUUID();
    const prepared = await host.plane.prepareProviderOperation(ID, operationId, {
      ...PREPARE,
      expectedRevision: previous.providerRevision,
    });
    const record = host.store.get(ID);
    assert(record);
    await host.store.putProviderOperation({ ...prepared, status: 'running' });
    await host.secrets.writeAccountKey(ID, KEY, prepared.candidateRevision);
    await host.runtime.stop(ID);
    await host.proxy.apply([{ kind: 'unavailable', hostname: HOSTNAME }]);
    await host.runtime.start(
      unitSpecOf(
        { ...record, provider: prepared.provider, providerRevision: prepared.candidateRevision },
        host.config,
        host.store.installId,
      ),
      { modelApiKey: KEY },
    );

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    const verify = vi.spyOn(reopened.runtime, 'verifyProvider');
    await reopened.plane.recover();
    const result = await reopened.plane.getProviderOperation(ID, operationId);
    expect(result).toMatchObject({
      status: 'rolled_back',
      reason: 'interrupted',
      providerRevision: previous.providerRevision,
      changed: false,
    });
    expect(await reopened.plane.show(ID)).toEqual(previous);
    expect(await reopened.plane.executeProviderOperation(ID, operationId, {})).toEqual(result);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([
      `${ID}.${previous.providerRevision}.json`,
    ]);
    expect(verify).not.toHaveBeenCalled();
  });
});
