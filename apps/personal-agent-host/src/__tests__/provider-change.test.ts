import { ok as assert } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { AccountStore } from '../accounts/store.js';
import { unitSpecOf } from '../unit-spec.js';
import { addInput, BASE_DOMAIN, cleanTempDirs, KEY, makeHost } from './harness.js';

afterEach(cleanTempDirs);

const ID = 'alice';
const HOSTNAME = `${ID}.${BASE_DOMAIN}`;
const ROTATED_KEY = 'sk-fixture-replacement-model-key';
const MODEL = { type: 'anthropic', model: 'updated-model' };
const OTHER_ENDPOINT = { ...MODEL, baseUrl: 'https://provider.example.test/v1' };
const RELAY = { type: 'openai', model: 'initial-model', baseUrl: 'https://relay.example.test/v1' };
const NEXT_RELAY = { ...RELAY, model: 'updated-model' };
const PROBE = 'p-fixture-one-shot-credential';

describe('provider change', () => {
  it('verifies before committing on the same image and preserves data, access and replay', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    expect(original.providerRevision).toBeNull();
    const code = await host.plane.accessCode(ID);
    host.runtime.writeState(ID, 'wiki/notes.md', 'kept data');
    const startUnit = host.runtime.start.bind(host.runtime);
    const start = vi.spyOn(host.runtime, 'start').mockImplementationOnce(async (spec, secrets) => {
      const durable = await AccountStore.open(host.dir);
      expect(durable.get(ID)).toMatchObject({
        provider: MODEL,
        providerRevision: spec.providerRevision,
      });
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('unavailable');
      return startUnit(spec, secrets);
    });
    const verify = vi
      .spyOn(host.runtime, 'verifyProvider')
      .mockImplementationOnce(async (spec, secrets) => {
        expect(spec.provider).toEqual(MODEL);
        expect(spec.image).toBe(original.imageId);
        expect(secrets.modelApiKey).toBe(KEY);
        expect(host.store.get(ID)?.provider).toEqual(original.provider);
        expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('unavailable');
        expect((await host.runtime.inspect(ID)).state).toBe('stopped');
        expect(start).not.toHaveBeenCalled();
      });

    const changed = await host.plane.changeProvider(ID, {
      provider: MODEL,
      expectedRevision: null,
    });
    const revision = changed.providerRevision;
    assert(revision);
    expect(changed).toMatchObject({
      id: original.id,
      url: original.url,
      state: 'active',
      provider: MODEL,
      imageId: original.imageId,
      runtime: { providerRevision: revision, state: 'running' },
    });
    expect(host.runtime.readState(ID, 'wiki/notes.md')).toBe('kept data');
    expect(await host.plane.accessCode(ID)).toBe(code);
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.${revision}.json`]);

    expect(
      await host.plane.changeProvider(ID, { provider: MODEL, expectedRevision: null }),
    ).toEqual(changed);
    expect(
      await host.plane.changeProvider(ID, { provider: MODEL, apiKey: KEY, expectedRevision: null }),
    ).toEqual(changed);
    await expect(
      host.plane.changeProvider(ID, {
        provider: { ...MODEL, model: 'another-model' },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('allows no previous credential to be silently sent to another endpoint', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');

    for (const apiKey of [undefined, KEY]) {
      await expect(
        host.plane.changeProvider(ID, {
          provider: OTHER_ENDPOINT,
          expectedRevision: null,
          ...(apiKey !== undefined && { apiKey }),
        }),
      ).rejects.toMatchObject({ code: 'invalid-input' });
    }
    expect(await host.plane.show(ID)).toEqual(original);
    expect(verify).not.toHaveBeenCalled();
    const changed = await host.plane.changeProvider(ID, {
      provider: OTHER_ENDPOINT,
      apiKey: ROTATED_KEY,
      expectedRevision: null,
    });
    expect(changed.keySource).toBe('account');
    expect(host.runtime.wasStartedWithKey(ID, ROTATED_KEY)).toBe(true);
    expect(await host.secrets.hasAccountKey(ID)).toBe(false);
    expect(await host.secrets.readAccountKey(ID, changed.providerRevision ?? undefined)).toBe(
      ROTATED_KEY,
    );
    expect(JSON.stringify(changed)).not.toContain(ROTATED_KEY);
    expect(await host.auditText()).not.toContain(ROTATED_KEY);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('keeps an operator credential on its existing endpoint and requires an account key for another', async () => {
    const host = await makeHost();
    await host.secrets.writeOperatorKey(KEY);
    await host.plane.add(addInput(ID, { keySource: 'operator', apiKey: undefined }));
    const sameEndpoint = await host.plane.changeProvider(ID, {
      provider: MODEL,
      expectedRevision: null,
    });
    expect(sameEndpoint.keySource).toBe('operator');
    expect(host.runtime.wasStartedWithKey(ID, KEY)).toBe(true);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([]);

    await expect(
      host.plane.changeProvider(ID, {
        provider: OTHER_ENDPOINT,
        expectedRevision: sameEndpoint.providerRevision,
      }),
    ).rejects.toMatchObject({ code: 'invalid-input' });

    expect(
      (
        await host.plane.changeProvider(ID, {
          provider: OTHER_ENDPOINT,
          apiKey: ROTATED_KEY,
          expectedRevision: sameEndpoint.providerRevision,
        })
      ).keySource,
    ).toBe('account');
    expect(host.runtime.wasStartedWithKey(ID, ROTATED_KEY)).toBe(true);
    expect(await host.secrets.hasOperatorKey()).toBe(true);
  });

  it('verifies and commits without starting a suspended unit', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    const code = await host.plane.accessCode(ID);
    await host.plane.suspend(ID);
    const start = vi.spyOn(host.runtime, 'start');
    const verify = vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(async () => {
      expect((await host.runtime.inspect(ID)).state).toBe('stopped');
      expect(host.store.get(ID)?.state).toBe('suspended');
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('suspended');
    });
    const changed = await host.plane.changeProvider(ID, {
      provider: MODEL,
      expectedRevision: null,
    });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    expect(changed).toMatchObject({
      state: 'suspended',
      provider: MODEL,
      runtime: { state: 'stopped' },
    });
    expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('suspended');
    expect(await host.plane.accessCode(ID)).toBe(code);
    expect((await host.plane.resume(ID)).runtime).toMatchObject({
      state: 'running',
      providerRevision: changed.providerRevision,
    });
  });

  it.each(['active', 'suspended'] as const)(
    'rolls back verification failure without exposing attempted secrets for a %s unit',
    async (state) => {
      const host = await makeHost();
      await host.plane.add(addInput(ID));
      if (state === 'suspended') await host.plane.suspend(ID);
      const original = await host.plane.show(ID);
      const start = vi.spyOn(host.runtime, 'start');
      vi.spyOn(host.runtime, 'verifyProvider').mockRejectedValueOnce(
        new Error(`provider rejected ${ROTATED_KEY}; previous ${KEY}`),
      );
      await expect(
        host.plane.changeProvider(ID, {
          provider: OTHER_ENDPOINT,
          apiKey: ROTATED_KEY,
          expectedRevision: null,
        }),
      ).rejects.toMatchObject({
        code: 'runtime-failed',
        message: expect.stringContaining('provider rejected [redacted]; previous [redacted]'),
      });

      const retained = await host.plane.show(ID);
      expect(retained).toMatchObject({
        state,
        imageId: original.imageId,
        provider: original.provider,
        providerRevision: null,
      });
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe(state);
      expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
      expect(host.runtime.wasStartedWithKey(ID, KEY)).toBe(state === 'active');
      expect(start.mock.calls.map(([spec]) => spec.provider)).toEqual(
        state === 'active' ? [original.provider] : [],
      );
      expect(await host.auditText()).not.toContain(KEY);
      expect(await host.auditText()).not.toContain(ROTATED_KEY);
    },
  );

  it('discards the candidate if the durable commit fails after verification', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const start = vi.spyOn(host.runtime, 'start');
    vi.spyOn(host.store, 'put').mockRejectedValueOnce(new Error('account store write failed'));
    await expect(
      host.plane.changeProvider(ID, {
        provider: OTHER_ENDPOINT,
        apiKey: ROTATED_KEY,
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ code: 'runtime-failed' });
    expect(verify).toHaveBeenCalledTimes(1);
    expect(start.mock.calls.map(([spec]) => spec.provider)).toEqual([original.provider]);
    expect(await host.plane.show(ID)).toEqual(original);
    expect(host.runtime.wasStartedWithKey(ID, KEY)).toBe(true);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
  });

  it.each([true, false])(
    'restores the durable previous configuration after candidate startup fails (restart succeeds: %s)',
    async (restartSucceeds) => {
      const host = await makeHost();
      const original = await host.plane.add(addInput(ID));
      const previous = host.store.get(ID);
      host.runtime.writeState(ID, 'wiki/notes.md', 'kept data');
      const startUnit = host.runtime.start.bind(host.runtime);
      vi.spyOn(host.runtime, 'start')
        .mockImplementationOnce(async (spec, secrets) => {
          const durable = await AccountStore.open(host.dir);
          expect(durable.get(ID)).toMatchObject({
            provider: OTHER_ENDPOINT,
            providerRevision: spec.providerRevision,
          });
          expect(secrets.modelApiKey).toBe(ROTATED_KEY);
          expect(await host.secrets.readAccountKey(ID)).toBe(KEY);
          expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('unavailable');
          throw new Error('new unit startup failed');
        })
        .mockImplementationOnce(async (spec, secrets) => {
          const durable = await AccountStore.open(host.dir);
          expect(durable.get(ID)).toEqual(previous);
          expect(spec.provider).toEqual(original.provider);
          expect(secrets.modelApiKey).toBe(KEY);
          if (!restartSucceeds) throw new Error('previous unit temporarily unavailable');
          return startUnit(spec, secrets);
        });

      await expect(
        host.plane.changeProvider(ID, {
          provider: OTHER_ENDPOINT,
          apiKey: ROTATED_KEY,
          expectedRevision: null,
        }),
      ).rejects.toMatchObject({
        code: 'runtime-failed',
        message: expect.stringContaining(
          restartSucceeds ? 'new unit startup failed' : 'previous unit temporarily unavailable',
        ),
      });
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe(restartSucceeds ? 'active' : 'unavailable');
      expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
      if (!restartSucceeds) {
        expect(await host.plane.reconcile()).toMatchObject({ started: [ID] });
      }
      expect(host.proxy.siteFor(HOSTNAME)?.kind).toBe('active');
      expect(await host.plane.show(ID)).toEqual(original);
      expect(host.runtime.readState(ID, 'wiki/notes.md')).toBe('kept data');
    },
  );

  it('stops an uncommitted same-image revision and prunes only its staged key on restart', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID));
    host.runtime.writeState(ID, 'wiki/data.md', 'saved state');
    const previous = host.store.get(ID);
    assert(previous);
    const candidateRevision = randomUUID();
    const candidate = {
      ...previous,
      provider: OTHER_ENDPOINT,
      providerRevision: candidateRevision,
    };
    await host.store.enableProviderRevisions();
    await host.secrets.writeAccountKey(ID, ROTATED_KEY, candidateRevision);
    const temp = join(host.dir, 'secrets', `${ID}.${candidateRevision}.json.123.abcd1234.tmp`);
    await writeFile(temp, ROTATED_KEY, { mode: 0o600 });
    await host.runtime.stop(ID);
    await host.proxy.apply([{ kind: 'unavailable', hostname: HOSTNAME }]);
    await host.runtime.start(unitSpecOf(candidate, host.config, host.store.installId), {
      modelApiKey: ROTATED_KEY,
    });

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    expect(await reopened.plane.health()).toMatchObject({
      healthy: false,
      problems: expect.arrayContaining([expect.objectContaining({ kind: 'unit-provider' })]),
    });
    const recoverChecks = vi.spyOn(reopened.runtime, 'recoverProviderChecks');
    await reopened.plane.recover();
    expect(recoverChecks).toHaveBeenCalledTimes(1);
    expect(await reopened.plane.reconcile()).toMatchObject({ stopped: [ID], started: [ID] });
    expect(await reopened.plane.show(ID)).toEqual(original);
    expect(reopened.runtime.wasStartedWithKey(ID, KEY)).toBe(true);
    expect(reopened.runtime.readState(ID, 'wiki/data.md')).toBe('saved state');
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
    expect(JSON.parse(await readFile(join(host.dir, 'accounts.json'), 'utf8'))).toMatchObject({
      version: 3,
    });
  });

  it('keeps the verified revision and its key across reconciliation after a committed restart', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID));
    const moved = await host.plane.changeProvider(ID, {
      provider: OTHER_ENDPOINT,
      apiKey: ROTATED_KEY,
      expectedRevision: null,
    });
    const revision = moved.providerRevision;
    assert(revision);
    // A process can exit after committing but before starting the new unit or deleting the former key.
    await host.runtime.stop(ID);
    await host.proxy.apply([{ kind: 'unavailable', hostname: HOSTNAME }]);
    await host.secrets.writeAccountKey(ID, KEY);

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    await reopened.plane.recover();
    expect(await reopened.plane.reconcile()).toMatchObject({ stopped: [], started: [ID] });
    expect(await reopened.plane.show(ID)).toEqual(moved);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.${revision}.json`]);
    reopened.runtime.crash(ID);
    expect(await reopened.plane.reconcile()).toMatchObject({ started: [ID] });
    expect(reopened.runtime.wasStartedWithKey(ID, ROTATED_KEY)).toBe(true);
    await reopened.plane.delete(ID, ID);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([]);
  });
});

describe('disposable provider probe credentials', () => {
  it('sends the grant to verification only and does not reuse it on a committed replay', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID, { provider: RELAY }));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const start = vi.spyOn(host.runtime, 'start');
    const request = { provider: NEXT_RELAY, expectedRevision: null, probeApiKey: PROBE };

    const changed = await host.plane.changeProvider(ID, request);
    const revision = changed.providerRevision;
    assert(revision);
    expect(verify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: NEXT_RELAY }),
      { modelApiKey: PROBE },
    );
    expect(start).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: NEXT_RELAY }),
      { modelApiKey: KEY },
    );
    expect(await host.secrets.readAccountKey(ID, revision)).toBe(KEY);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.${revision}.json`]);
    expect(await host.plane.changeProvider(ID, request)).toEqual(changed);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(changed)).not.toContain(PROBE);
    expect(await readFile(join(host.dir, 'accounts.json'), 'utf8')).not.toContain(PROBE);
    expect(await host.auditText()).not.toContain(PROBE);
  });

  it('preserves the old credential on a failed probe and permits a new grant to rotate the durable key', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID, { provider: RELAY }));
    const overlappingProbe = `p-${ROTATED_KEY}-private-probe-tail`;
    const verify = vi
      .spyOn(host.runtime, 'verifyProvider')
      .mockRejectedValueOnce(
        new Error(`probe rejection ${overlappingProbe}, candidate ${ROTATED_KEY}, previous ${KEY}`),
      );
    const request = { provider: NEXT_RELAY, apiKey: ROTATED_KEY, expectedRevision: null };
    const failed = host.plane.changeProvider(ID, {
      ...request,
      probeApiKey: overlappingProbe,
    });
    await expect(failed).rejects.toMatchObject({
      code: 'runtime-failed',
      message: expect.stringContaining(
        'probe rejection [redacted], candidate [redacted], previous [redacted]',
      ),
    });
    expect(await host.plane.show(ID)).toEqual(original);
    expect(host.runtime.wasStartedWithKey(ID, KEY)).toBe(true);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
    expect(await host.auditText()).not.toContain('private-probe-tail');

    const changed = await host.plane.changeProvider(ID, { ...request, probeApiKey: PROBE });
    const revision = changed.providerRevision;
    assert(revision);
    expect(verify).toHaveBeenLastCalledWith(expect.objectContaining({ provider: NEXT_RELAY }), {
      modelApiKey: PROBE,
    });
    expect(host.runtime.wasStartedWithKey(ID, ROTATED_KEY)).toBe(true);
    expect(await host.secrets.readAccountKey(ID, revision)).toBe(ROTATED_KEY);
    expect(await host.auditText()).not.toContain(PROBE);
  });

  it('refuses grants for changed endpoints and model keys before stopping the unit', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID, { provider: RELAY }));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const stop = vi.spyOn(host.runtime, 'stop');

    for (const rejected of [
      { provider: { ...NEXT_RELAY, baseUrl: 'https://other.example.test/v1' }, probeApiKey: PROBE },
      { provider: { ...NEXT_RELAY, type: 'anthropic' }, probeApiKey: PROBE },
      { provider: NEXT_RELAY, probeApiKey: KEY, apiKey: ROTATED_KEY },
      { provider: NEXT_RELAY, probeApiKey: ROTATED_KEY, apiKey: ROTATED_KEY },
    ]) {
      await expect(
        host.plane.changeProvider(ID, { ...rejected, expectedRevision: null }),
      ).rejects.toMatchObject({ code: 'invalid-input' });
    }
    expect(await host.plane.show(ID)).toEqual(original);
    expect(verify).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('rejects padded and internally spaced probe keys before stopping the unit', async () => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID, { provider: RELAY }));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const stop = vi.spyOn(host.runtime, 'stop');

    for (const probeApiKey of [` ${PROBE}`, `${KEY} `, `${PROBE} extra`, `${PROBE}\u00a0`]) {
      await expect(
        host.plane.changeProvider(ID, {
          provider: NEXT_RELAY,
          expectedRevision: null,
          probeApiKey,
        }),
      ).rejects.toMatchObject({
        code: 'invalid-input',
        message: expect.stringContaining('whitespace'),
      });
    }
    expect(await host.plane.show(ID)).toEqual(original);
    expect(verify).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('rejects a probe matching the trimmed current or candidate key without editing either key', async () => {
    const host = await makeHost();
    const storedKey = ` ${KEY} `;
    await host.plane.add(addInput(ID, { provider: RELAY, apiKey: storedKey }));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    const stop = vi.spyOn(host.runtime, 'stop');

    for (const { probeApiKey, apiKey } of [
      { probeApiKey: KEY, apiKey: ROTATED_KEY },
      { probeApiKey: ROTATED_KEY, apiKey: ` ${ROTATED_KEY} ` },
    ]) {
      await expect(
        host.plane.changeProvider(ID, {
          provider: NEXT_RELAY,
          expectedRevision: null,
          probeApiKey,
          apiKey,
        }),
      ).rejects.toMatchObject({
        code: 'invalid-input',
        message: expect.stringContaining('must differ'),
      });
    }
    expect(await host.secrets.readAccountKey(ID)).toBe(storedKey);
    expect(host.runtime.wasStartedWithKey(ID, storedKey)).toBe(true);
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
    expect(verify).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it.each([
    { type: 'openai', model: 'old' },
    { type: 'openai', model: 'old', baseUrl: 'http://relay.example.test/v1' },
    { type: 'anthropic', model: 'old', baseUrl: RELAY.baseUrl },
  ])('requires an explicit same OpenAI HTTPS endpoint for $type $baseUrl', async (provider) => {
    const host = await makeHost();
    const original = await host.plane.add(addInput(ID, { provider }));
    const verify = vi.spyOn(host.runtime, 'verifyProvider');
    await expect(
      host.plane.changeProvider(ID, {
        provider: { ...provider, model: 'new' },
        expectedRevision: null,
        probeApiKey: PROBE,
      }),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    expect(await host.plane.show(ID)).toEqual(original);
    expect(verify).not.toHaveBeenCalled();
  });

  it.each(['operator', 'none'] as const)(
    'requires an account key when the current key source is %s',
    async (keySource) => {
      const host = await makeHost();
      if (keySource === 'operator') await host.secrets.writeOperatorKey(KEY);
      await host.plane.add(addInput(ID, { provider: RELAY, keySource, apiKey: undefined }));
      const verify = vi.spyOn(host.runtime, 'verifyProvider');
      const request = { provider: NEXT_RELAY, expectedRevision: null };
      await expect(
        host.plane.changeProvider(ID, { ...request, probeApiKey: PROBE }),
      ).rejects.toMatchObject({ code: 'invalid-input' });
      expect(verify).not.toHaveBeenCalled();
      const changed = await host.plane.changeProvider(ID, request);
      expect(verify).toHaveBeenCalledTimes(1);
      expect(changed.keySource).toBe(keySource);
      if (keySource === 'none') expect(changed.key).toBe('unset');
    },
  );
});
