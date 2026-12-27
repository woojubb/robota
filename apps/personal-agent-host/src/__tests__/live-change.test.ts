import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IProviderOperation } from '../accounts/provider-operation.js';
import { AccountStore } from '../accounts/store.js';
import { MaintenanceKey, type MaintenanceAction } from '../maintenance.js';
import { FakeRuntime } from '../runtime/fake.js';
import { LEASE_MS } from '../unit-maintenance.js';
import { unitSpecOf } from '../unit-spec.js';
import {
  addInput,
  cleanTempDirs,
  expireUntilDone,
  KEY,
  makeHost,
  manualTimers,
  type IHost,
} from './harness.js';

afterEach(cleanTempDirs);

const ID = 'alice';
const RELAY = { type: 'openai', model: 'old-fixture', baseUrl: 'https://relay.example.test/v1' };
const NEW_MODEL = 'new-fixture';
const PREPARE = { model: NEW_MODEL, expectedRevision: null };
const EXIT_POLL_MS = 250;

interface ISent {
  action: string;
  operationId: string;
  request: string;
  /** What the durable store said about the operation when the request went out. */
  stored: string | undefined;
}

/** Records every request the control plane hands the runtime, and the durable receipt at that moment. */
function watch(
  host: IHost,
  operationId?: string,
): { sent: ISent[]; before: (action: string, run: () => void) => void } {
  const sent: ISent[] = [];
  const hooks = new Map<string, () => void>();
  const original = host.runtime.sendMaintenance.bind(host.runtime);
  vi.spyOn(host.runtime, 'sendMaintenance').mockImplementation(
    async (account, generation, request) => {
      const data = JSON.parse(request) as { action: string; operationId: string };
      const durable = await AccountStore.open(host.dir);
      sent.push({
        action: data.action,
        operationId: data.operationId,
        request,
        stored:
          operationId === undefined
            ? undefined
            : durable.getProviderOperation(ID, operationId)?.status,
      });
      hooks.get(data.action)?.();
      return original(account, generation, request);
    },
  );
  return { sent, before: (action, run) => hooks.set(action, run) };
}

async function prepared(
  options: { schedule?: ReturnType<typeof manualTimers>['schedule'] } = {},
): Promise<{ host: IHost; operationId: string; generation: string }> {
  const host = await makeHost(options);
  await host.plane.add(addInput(ID, { provider: RELAY }));
  const operationId = randomUUID();
  await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
  return { host, operationId, generation: (await host.runtime.inspect(ID)).generation ?? '' };
}

const stops = (host: IHost): number => host.runtime.calls.filter((c) => c === `stop:${ID}`).length;
/** Every runtime call since `mark` other than looking at the unit and talking to it. */
const touched = (host: IHost, mark: number): string[] =>
  host.runtime.calls.slice(mark).filter((c) => !/^(inspect|maintenance):/u.test(c));
const answers = (host: IHost): string[] => host.runtime.maintenanceCalls(ID).map((c) => c.answer);

describe('drain of a prepared model change', () => {
  it('closes the unit to new work under a 120 s lease and renews it on every call', async () => {
    const { host, operationId } = await prepared();
    expect(LEASE_MS).toBe(120_000);
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'idle' });
    expect(host.runtime.maintenanceLease(ID)).toEqual({
      operationId,
      expiresAt: host.clock.now + 120_000,
    });
    host.clock.now += 100_000;
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'idle' });
    expect(host.runtime.maintenanceLease(ID)?.expiresAt).toBe(host.clock.now + 120_000);
    expect(host.runtime.maintenanceCalls(ID)).toEqual([
      { action: 'quiesce', operationId, leaseMs: 120_000, answer: 'idle' },
      { action: 'quiesce', operationId, leaseMs: 120_000, answer: 'idle' },
    ]);
    // Idempotent: nothing but the lease changed.
    expect((await host.plane.getProviderOperation(ID, operationId)).status).toBe('prepared');
    expect((await host.runtime.inspect(ID)).state).toBe('running');
    expect(stops(host)).toBe(0);
  });

  it('reports busy while admitted work is in flight and idle once it has settled, on one lease', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).work = 3;
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'busy' });
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'busy' });
    host.runtime.unitControl(ID).work = 0;
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'idle' });
    expect(answers(host)).toEqual(['busy', 'busy', 'idle']);
    expect(new Set(host.runtime.maintenanceCalls(ID).map((c) => c.operationId))).toEqual(
      new Set([operationId]),
    );
  });

  it('has nothing to wait for when the model is already the account’s, or no unit runs', async () => {
    const same = await prepared();
    const operationId = randomUUID();
    await same.host.plane.cancelProviderOperation(ID, same.operationId);
    await same.host.plane.prepareProviderOperation(ID, operationId, {
      model: RELAY.model,
      expectedRevision: null,
    });
    const watched = watch(same.host);
    expect(await same.host.plane.drainProviderOperation(ID, operationId)).toEqual({
      state: 'idle',
    });
    expect(watched.sent).toEqual([]);

    const suspended = await prepared();
    await suspended.host.plane.cancelProviderOperation(ID, suspended.operationId);
    await suspended.host.plane.suspend(ID);
    const next = randomUUID();
    await suspended.host.plane.prepareProviderOperation(ID, next, PREPARE);
    const none = watch(suspended.host);
    expect(await suspended.host.plane.drainProviderOperation(ID, next)).toEqual({ state: 'idle' });
    expect(none.sent).toEqual([]);
  });

  it('is refused once the operation has started or finished, and for one that does not exist', async () => {
    const { host, operationId } = await prepared();
    await expect(host.plane.drainProviderOperation(ID, randomUUID())).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(host.plane.drainProviderOperation(ID, 'not-a-uuid')).rejects.toMatchObject({
      code: 'invalid-input',
    });
    // The receipt a host that stopped mid-change leaves behind.
    const receipt = await host.plane.getProviderOperation(ID, operationId);
    await host.store.putProviderOperation({ ...receipt, status: 'running' });
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'busy',
    });
    await host.plane.recover();
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('refuses a unit that turns the request down as one that cannot take a live change', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).supported = false;
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'unit-unsupported',
      message: expect.stringContaining('Upgrade the account to a current image') as string,
    });
    expect((await host.auditLines()).at(-1)).toMatchObject({
      command: 'drain-provider-operation',
      result: 'refused',
    });
  });

  it('cannot drain a unit that has no maintenance identity, because an earlier host started it', async () => {
    const { host, operationId } = await prepared();
    const inspect = host.runtime.inspect.bind(host.runtime);
    vi.spyOn(host.runtime, 'inspect').mockImplementation(async (account) => {
      const { generation: _generation, ...rest } = await inspect(account);
      return rest;
    });
    const watched = watch(host);
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'unit-unsupported',
      message: expect.stringContaining('Suspend and resume') as string,
    });
    expect(watched.sent).toEqual([]);
  });

  it('treats a unit that gives no answer as a failure to retry, never as idle', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).loseAnswersTo = ['quiesce'];
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'runtime-failed',
    });
    host.runtime.unitControl(ID).loseAnswersTo = [];
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'idle' });
  });

  it('is released by a cancel, so the unit reopens now and not when the lease ends', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).work = 1;
    await host.plane.drainProviderOperation(ID, operationId);
    expect(host.runtime.maintenanceLease(ID)?.operationId).toBe(operationId);
    await host.plane.cancelProviderOperation(ID, operationId);
    expect(host.runtime.maintenanceLease(ID)).toBeUndefined();
    expect(answers(host)).toEqual(['busy', 'released']);
    expect(stops(host)).toBe(0);
  });
});

describe('execute of a prepared model change', () => {
  it('returns busy with nothing written and nothing stopped, then goes through once the work has settled', async () => {
    const { host, operationId, generation } = await prepared();
    host.runtime.unitControl(ID).work = 1;
    const before = await host.plane.getProviderOperation(ID, operationId);
    const mark = host.runtime.calls.length;
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
      code: 'unit-busy',
    });
    expect(await host.plane.getProviderOperation(ID, operationId)).toEqual(before);
    expect(host.store.getProviderOperation(ID, operationId)?.status).toBe('prepared');
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
    expect(stops(host)).toBe(0);
    expect(touched(host, mark)).toEqual([]);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    expect(host.proxy.siteFor(`${ID}.agents.example.test`)?.kind).toBe('active');
    expect(
      (await host.auditLines()).filter((line) => line.command === 'execute-provider-operation'),
    ).toMatchObject([{ result: 'refused' }]);

    host.runtime.unitControl(ID).work = 0;
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done).toMatchObject({ status: 'committed', changed: true });
    expect((await host.runtime.inspect(ID)).generation).not.toBe(generation);
  });

  it('is refused for a unit that cannot take a live change, with nothing written and nothing stopped', async () => {
    const { host, operationId, generation } = await prepared();
    host.runtime.unitControl(ID).supported = false;
    const mark = host.runtime.calls.length;
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
      code: 'unit-unsupported',
    });
    expect(host.store.getProviderOperation(ID, operationId)?.status).toBe('prepared');
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
    // There is no fallback to stopping it anyway.
    expect(stops(host)).toBe(0);
    expect(touched(host, mark)).toEqual([]);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
  });

  it('renews the proof, marks the operation running, and only then has the unit stop itself', async () => {
    const { host, operationId, generation } = await prepared();
    const watched = watch(host, operationId);
    const mark = host.runtime.calls.length;
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done.status).toBe('committed');
    expect(watched.sent.map((s) => [s.action, s.stored])).toEqual([
      ['quiesce', 'prepared'],
      ['stop', 'running'],
    ]);
    expect(new Set(watched.sent.map((s) => s.operationId))).toEqual(new Set([operationId]));
    // The unit exited by itself; the host only removed what was left of it, once.
    expect(
      touched(host, mark).filter((c) => /^(stop|provision|verifyProvider|start):/u.test(c)),
    ).toEqual([`stop:${ID}`, `provision:${ID}`, `verifyProvider:${ID}`, `start:${ID}`]);
    expect(answers(host)).toEqual(['idle', 'stopping']);
    expect((await host.runtime.inspect(ID)).generation).not.toBe(generation);
    expect((await host.runtime.inspect(ID)).state).toBe('running');
  });

  it('goes on when the stop result is lost but the container has exited', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).loseAnswersTo = ['stop'];
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done).toMatchObject({ status: 'committed', changed: true });
    // The unit did act on the stop; only its answer was lost.
    expect(answers(host)).toEqual(['idle', 'stopping']);
    expect(stops(host)).toBe(1);
  });

  it('stops by the engine a container that is still running after the grace period, and only then', async () => {
    const timers = manualTimers();
    const { host, operationId } = await prepared({ schedule: timers.schedule });
    host.runtime.unitControl(ID).afterStop = 'lingers';
    const mark = host.runtime.calls.length;
    const done = await expireUntilDone(
      host.plane.executeProviderOperation(ID, operationId, {}),
      timers,
      EXIT_POLL_MS,
    );
    expect(done).toMatchObject({ status: 'committed', changed: true });
    expect(stops(host)).toBe(1);
    const calls = host.runtime.calls.slice(mark);
    const polls = calls.slice(0, calls.indexOf(`stop:${ID}`)).filter((c) => c === `inspect:${ID}`);
    // Ten seconds of a quarter-second poll: forty looks and the one that ends the wait.
    expect(polls.length).toBeGreaterThanOrEqual(40);
  });

  it('rolls back and leaves the unit alone when the engine stop itself fails', async () => {
    const timers = manualTimers();
    const { host, operationId, generation } = await prepared({ schedule: timers.schedule });
    host.runtime.unitControl(ID).afterStop = 'lingers';
    host.runtime.failNext('stop');
    const done = await expireUntilDone(
      host.plane.executeProviderOperation(ID, operationId, {}),
      timers,
      EXIT_POLL_MS,
    );
    expect(done).toMatchObject({ status: 'rolled_back', changed: false, reason: 'runtime_failed' });
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    expect(stops(host)).toBe(1);
    expect(host.runtime.calls).not.toContain(`verifyProvider:${ID}`);
  });

  it('reopens the unit and rolls back when the unit answers busy to the stop itself', async () => {
    const { host, operationId, generation } = await prepared();
    const watched = watch(host, operationId);
    watched.before('stop', () => {
      host.runtime.unitControl(ID).work = 1;
    });
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done).toMatchObject({ status: 'rolled_back', reason: 'runtime_failed' });
    expect(watched.sent.map((s) => s.action)).toEqual(['quiesce', 'stop', 'resume']);
    expect(answers(host)).toEqual(['idle', 'busy', 'released']);
    expect(host.runtime.maintenanceLease(ID)).toBeUndefined();
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    expect(host.proxy.siteFor(`${ID}.agents.example.test`)?.kind).toBe('active');
  });

  it('never stops a container it did not prove idle, when another one took the place of the unit', async () => {
    const { host, operationId, generation } = await prepared();
    const original = host.runtime.sendMaintenance.bind(host.runtime);
    let replaced = '';
    vi.spyOn(host.runtime, 'sendMaintenance').mockImplementation(async (account, gen, request) => {
      const outcome = await original(account, gen, request);
      if ((JSON.parse(request) as { action: string }).action === 'stop') {
        // As if something else started the account again while the unit was exiting.
        const record = host.store.get(ID);
        if (!record) throw new Error('no record');
        const spec = unitSpecOf(record, host.config, host.store.installId);
        await host.runtime.start(spec, { modelApiKey: KEY });
        replaced = (await host.runtime.inspect(ID)).generation ?? '';
      }
      return outcome;
    });
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done.status).toBe('rolled_back');
    expect(replaced).not.toBe('');
    expect(replaced).not.toBe(generation);
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({
      state: 'running',
      generation: replaced,
    });
  });

  it('leaves a suspended account to the old flow, with nothing to drain', async () => {
    const host = await makeHost();
    await host.plane.add(addInput(ID, { provider: RELAY }));
    await host.plane.suspend(ID);
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const watched = watch(host);
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done).toMatchObject({ status: 'committed', changed: true });
    expect(watched.sent).toEqual([]);
    expect((await host.runtime.inspect(ID)).state).toBe('stopped');
  });
});

describe('a host that stops in the middle of a change', () => {
  it('after the unit exited: recovers to one outcome, the previous unit running again', async () => {
    const { host, operationId, generation } = await prepared();
    // The host dies while the candidate is being checked: the unit has already stopped itself.
    const reached = Promise.withResolvers<void>();
    vi.spyOn(host.runtime, 'verifyProvider').mockImplementationOnce(() => {
      reached.resolve();
      return new Promise<void>(() => undefined);
    });
    void host.plane.executeProviderOperation(ID, operationId, {});
    await reached.promise;
    expect(host.store.getProviderOperation(ID, operationId)?.status).toBe('running');
    expect((await host.runtime.inspect(ID)).state).toBe('stopped');

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    await reopened.plane.recover();
    const receipt = await reopened.plane.getProviderOperation(ID, operationId);
    expect(receipt).toMatchObject({ status: 'rolled_back', changed: false });
    expect(reopened.store.get(ID)?.provider).toEqual(RELAY);
    const unit = await host.runtime.inspect(ID);
    expect(unit.state).toBe('running');
    expect(unit.generation).not.toBe(generation);
    // Recovering again changes nothing: there is one outcome.
    await reopened.plane.recover();
    await reopened.plane.reconcile();
    expect(await reopened.plane.getProviderOperation(ID, operationId)).toEqual(receipt);
    expect((await host.runtime.inspect(ID)).generation).toBe(unit.generation);
  });

  it('before the stop was sent: the unit keeps running and reopens by itself when the lease ends', async () => {
    const { host, operationId, generation } = await prepared();
    const original = host.runtime.sendMaintenance.bind(host.runtime);
    const reached = Promise.withResolvers<void>();
    const spy = vi
      .spyOn(host.runtime, 'sendMaintenance')
      .mockImplementation(async (account, gen, request) => {
        if ((JSON.parse(request) as { action: string }).action !== 'stop') {
          return original(account, gen, request);
        }
        reached.resolve();
        return new Promise<never>(() => undefined);
      });
    const execution = host.plane.executeProviderOperation(ID, operationId, {});
    await Promise.race([
      reached.promise,
      execution.then(({ status }) => {
        throw new Error(`The change ended as ${status} without a stop`);
      }),
    ]);
    expect(host.store.getProviderOperation(ID, operationId)?.status).toBe('running');
    expect(host.runtime.maintenanceLease(ID)?.operationId).toBe(operationId);

    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    spy.mockRestore();
    await reopened.plane.recover();
    expect(await reopened.plane.getProviderOperation(ID, operationId)).toMatchObject({
      status: 'rolled_back',
    });
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    expect(stops(host)).toBe(0);
    // Nothing had to be done about the lease: it ends by itself.
    host.clock.now += LEASE_MS + 1;
    expect(host.runtime.maintenanceLease(ID)).toBeUndefined();
  });
});

describe('what a live change never shows', () => {
  async function everyFile(dir: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      out.set(path, await readFile(path, 'utf8'));
    }
    return out;
  }

  it('keeps the signing key in its own file, and no request, signature or generation anywhere else', async () => {
    const { host, operationId, generation } = await prepared();
    const watched = watch(host, operationId);
    const failures: unknown[] = [];
    host.runtime.unitControl(ID).work = 1;
    await host.plane
      .executeProviderOperation(ID, operationId, {})
      .catch((e: unknown) => failures.push(e));
    await host.plane.drainProviderOperation(ID, operationId);
    host.runtime.unitControl(ID).work = 0;
    host.runtime.unitControl(ID).supported = false;
    await host.plane
      .drainProviderOperation(ID, operationId)
      .catch((e: unknown) => failures.push(e));
    host.runtime.unitControl(ID).supported = true;
    const receipt: IProviderOperation = await host.plane.executeProviderOperation(
      ID,
      operationId,
      {},
    );
    expect(receipt.status).toBe('committed');

    const files = await everyFile(host.dir);
    const keyFile = [...files.keys()].find((path) => path.endsWith('maintenance-key.json')) ?? '';
    const { privateKey } = JSON.parse(files.get(keyFile) ?? '{}') as { privateKey: string };
    expect(privateKey).toBeTruthy();
    const secrets = [
      privateKey,
      ...watched.sent.flatMap((s) => [
        s.request,
        (JSON.parse(s.request) as { signature: string }).signature,
      ]),
    ];
    expect(watched.sent.length).toBeGreaterThan(3);
    const shown = [
      ...failures.map((e) => `${(e as Error).message} ${JSON.stringify(e)}`),
      JSON.stringify(receipt),
      JSON.stringify(await host.plane.show(ID)),
      JSON.stringify(await host.plane.list()),
      JSON.stringify(await host.plane.status()),
      JSON.stringify(await host.plane.health()),
      await host.auditText(),
    ].join('\n');
    for (const secret of secrets) expect(shown).not.toContain(secret);
    for (const [path, text] of files) {
      if (path === keyFile) continue;
      for (const secret of secrets) expect(text, path).not.toContain(secret);
    }
    // The generation is the control plane's own business, not part of any answer.
    expect(shown).not.toContain(generation);
    expect(shown).not.toContain((await host.runtime.inspect(ID)).generation ?? 'absent');
  });
});

describe('a unit that turns a request down says why, in a typed error of its own', () => {
  /** A request the host never made: signed with the host's key, as only a bug or an attacker with it could. */
  async function signed(
    host: IHost,
    action: MaintenanceAction,
    operationId: string,
  ): Promise<{ generation: string; request: string }> {
    const generation = (await host.runtime.inspect(ID)).generation ?? '';
    const key = await MaintenanceKey.open(host.dir);
    const request = key.request({
      action,
      accountId: ID,
      generation,
      operationId,
      ...(action === 'quiesce' && { leaseMs: LEASE_MS }),
      now: host.clock.now,
    });
    return { generation, request };
  }

  it('is a conflict, to retry once the other change ends, when another operation holds the unit', async () => {
    const { host, operationId, generation } = await prepared();
    const other = await signed(host, 'quiesce', randomUUID());
    expect(await host.runtime.sendMaintenance(ID, other.generation, other.request)).toBe('ok');
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'unit-conflict',
      message: expect.stringContaining('Wait up to two minutes') as string,
    });
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
      code: 'unit-conflict',
    });
    expect(host.store.getProviderOperation(ID, operationId)?.status).toBe('prepared');
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    // Once the other lease ends, the same operation goes through.
    host.clock.now += LEASE_MS + 1;
    expect(await host.plane.drainProviderOperation(ID, operationId)).toEqual({ state: 'idle' });
  });

  it('is denied, naming the key and the clock, when the unit was started under another signing key', async () => {
    const clock = () => Date.UTC(2026, 0, 1);
    const runtime = new FakeRuntime({
      maintenanceKey: MaintenanceKey.generate().publicKey,
      now: clock,
    });
    const host = await makeHost({ runtime });
    await host.plane.add(addInput(ID, { provider: RELAY }));
    const operationId = randomUUID();
    await host.plane.prepareProviderOperation(ID, operationId, PREPARE);
    const denied = {
      code: 'unit-denied',
      message: expect.stringContaining('signing key') as string,
    };
    await expect(host.plane.drainProviderOperation(ID, operationId)).rejects.toMatchObject(denied);
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject(
      denied,
    );
    expect(host.store.getProviderOperation(ID, operationId)?.status).toBe('prepared');
    await host.plane.cancelProviderOperation(ID, operationId);
    await expect(
      host.plane.changeProvider(ID, {
        provider: { ...RELAY, model: NEW_MODEL },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject(denied);
    expect(stops(host)).toBe(0);
    expect((await host.runtime.inspect(ID)).state).toBe('running');
  });

  /** The unit loses the change that is draining it just before the stop arrives. */
  function loseLeaseBeforeStop(host: IHost): void {
    const original = host.runtime.sendMaintenance.bind(host.runtime);
    vi.spyOn(host.runtime, 'sendMaintenance').mockImplementation(async (account, gen, request) => {
      const data = JSON.parse(request) as { action: string; operationId: string };
      if (data.action === 'stop') {
        const ended = await signed(host, 'resume', data.operationId);
        await original(account, ended.generation, ended.request);
      }
      return original(account, gen, request);
    });
  }

  it('is a conflict that rolls the change back and reopens the unit when it lost the change before the stop', async () => {
    const { host, operationId, generation } = await prepared();
    loseLeaseBeforeStop(host);
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done).toMatchObject({ status: 'rolled_back', reason: 'runtime_failed' });
    expect(answers(host)).toEqual(['idle', 'released', 'conflict', 'released']);
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
  });

  it('is the same conflict, with the unit left running as recorded, in the direct change', async () => {
    const { host } = await prepared();
    const generation = (await host.runtime.inspect(ID)).generation;
    loseLeaseBeforeStop(host);
    // The prepared operation holds the account; the direct route needs it gone.
    const operations = host.store.listProviderOperations();
    await host.plane.cancelProviderOperation(ID, operations[0]?.operationId ?? '');
    await expect(
      host.plane.changeProvider(ID, {
        provider: { ...RELAY, model: NEW_MODEL },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({
      code: 'unit-conflict',
      // A conflict says one thing: nothing was stopped.
      message: expect.stringMatching(
        /lost the change that was draining it.*Nothing was stopped.*still running and open to work again/u,
      ) as string,
    });
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
  });
});

describe('a unit whose stop fails after it closed its listeners', () => {
  it('audits the failed step before removing the unit and preserves the rollback receipt', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).stopFails = 'state';
    const stop = host.runtime.stop.bind(host.runtime);
    let beforeRemoval: string | undefined;
    vi.spyOn(host.runtime, 'stop').mockImplementation(async (id) => {
      beforeRemoval ??= await host.auditText();
      return stop(id);
    });
    const done = await host.plane.executeProviderOperation(ID, operationId, {}, 'operator-test');
    expect(done).toMatchObject({ status: 'rolled_back', reason: 'runtime_failed' });
    const failures = (await host.auditLines()).filter((entry) => entry.command === 'unit-stop');
    expect(failures).toEqual([
      expect.objectContaining({
        actor: 'operator-test',
        account: ID,
        result: 'failed',
        reason: 'Stop failed at state',
      }),
    ]);
    expect(beforeRemoval).toContain(JSON.stringify(failures[0]));
    expect(await host.auditText()).not.toContain(KEY);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running' });
  });

  it('continues rollback and records an audit failure if the stop entry cannot be written', async () => {
    const { host, operationId } = await prepared();
    host.runtime.unitControl(ID).stopFails = 'browser';
    vi.spyOn(host.audit, 'append').mockRejectedValueOnce(new Error('audit unavailable'));
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done.status).toBe('rolled_back');
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running' });
    expect((await host.plane.status()).audit).toMatchObject({ failures: 1, last: 'audit unavailable' });
  });

  it('ends, is waited for and removed, and the rollback starts the recorded configuration again', async () => {
    const { host, operationId, generation } = await prepared();
    host.runtime.unitControl(ID).stopFails = true;
    const mark = host.runtime.calls.length;
    const done = await host.plane.executeProviderOperation(ID, operationId, {});
    expect(done).toMatchObject({ status: 'rolled_back', changed: false, reason: 'runtime_failed' });
    expect(answers(host)).toEqual(['idle', 'failed']);
    expect(await host.auditLines()).toContainEqual(
      expect.objectContaining({ command: 'unit-stop', result: 'failed', reason: 'Stop failed' }),
    );
    // The unit said that it ends, so it is not asked to reopen: the drain and the stop are all it is sent.
    const sent = host.runtime.calls.slice(mark).filter((c) => c === `maintenance:${ID}`);
    expect(sent).toHaveLength(2);
    const calls = touched(host, mark).filter((c) =>
      /^(stop|provision|verifyProvider|start):/u.test(c),
    );
    // What was left of it is removed before anything is decided, and the candidate is never tried.
    expect(calls[0]).toBe(`stop:${ID}`);
    expect(calls.slice(-2)).toEqual([`provision:${ID}`, `start:${ID}`]);
    expect(calls).not.toContain(`verifyProvider:${ID}`);
    const after = await host.runtime.inspect(ID);
    expect(after.state).toBe('running');
    expect(after.generation).not.toBe(generation);
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
  });

  it('is waited for through the grace period when it does not end by itself, then stopped by the engine', async () => {
    const timers = manualTimers();
    const { host, operationId, generation } = await prepared({ schedule: timers.schedule });
    Object.assign(host.runtime.unitControl(ID), { stopFails: true, afterStop: 'lingers' });
    const mark = host.runtime.calls.length;
    const done = await expireUntilDone(
      host.plane.executeProviderOperation(ID, operationId, {}),
      timers,
      EXIT_POLL_MS,
    );
    expect(done).toMatchObject({ status: 'rolled_back', reason: 'runtime_failed' });
    const calls = host.runtime.calls.slice(mark);
    const polls = calls.slice(0, calls.indexOf(`stop:${ID}`)).filter((c) => c === `inspect:${ID}`);
    expect(polls.length).toBeGreaterThanOrEqual(40);
    expect((await host.runtime.inspect(ID)).generation).not.toBe(generation);
  });

  it('fails the direct change with what happened, and the previous provider runs again', async () => {
    const { host, generation } = await prepared();
    const operations = host.store.listProviderOperations();
    await host.plane.cancelProviderOperation(ID, operations[0]?.operationId ?? '');
    host.runtime.unitControl(ID).stopFails = true;
    await expect(
      host.plane.changeProvider(ID, {
        provider: { ...RELAY, model: NEW_MODEL },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({
      code: 'runtime-failed',
      message: expect.stringMatching(
        /could not finish stopping after it had closed its listeners.*the previous provider is running again/u,
      ) as string,
    });
    const after = await host.runtime.inspect(ID);
    expect(after.state).toBe('running');
    expect(after.generation).not.toBe(generation);
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
  });
});

describe('a unit of the basic contract', () => {
  it('has no maintenance identity, and every provider change is refused', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [
      {
        id: 'docs@1',
        contract: 'basic-v1',
        stateSchema: 'basic-v1',
        imageId: `sha256:${'a'.repeat(64)}`,
        recipe: { instructions: 'Release 1' },
      },
    ];
    await host.plane.add(
      addInput('docs', { release: 'docs@1', provider: { type: 'openai', model: 'm' } }),
    );
    expect((await host.runtime.inspect('docs')).generation).toBeUndefined();
    const refused = {
      code: 'refused',
      message: expect.stringContaining('does not support provider migration') as string,
    };
    await expect(
      host.plane.prepareProviderOperation('docs', randomUUID(), PREPARE),
    ).rejects.toMatchObject(refused);
    await expect(
      host.plane.changeProvider('docs', {
        provider: { type: 'openai', model: NEW_MODEL },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject(refused);
    expect(host.runtime.maintenanceCalls('docs')).toEqual([]);
    expect(host.runtime.calls.filter((c) => c.startsWith('maintenance:'))).toEqual([]);
  });
});

describe('the direct provider change drains the unit in the same way', () => {
  const change = { provider: { ...RELAY, model: NEW_MODEL }, expectedRevision: null };

  async function account(): Promise<{ host: IHost; generation: string }> {
    const host = await makeHost();
    await host.plane.add(addInput(ID, { provider: RELAY }));
    return { host, generation: (await host.runtime.inspect(ID)).generation ?? '' };
  }

  it('leaves the record, the keys and the unit as they were, and the unit open', async () => {
    const { host, generation } = await account();
    host.runtime.unitControl(ID).work = 1;
    await expect(host.plane.changeProvider(ID, change)).rejects.toMatchObject({
      code: 'unit-busy',
    });
    expect(host.store.get(ID)).toMatchObject({ provider: RELAY });
    expect(host.store.get(ID)?.providerRevision).toBeUndefined();
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    // Nobody will renew this attempt's lease, so the unit was reopened at once.
    expect(host.runtime.maintenanceLease(ID)).toBeUndefined();
    expect(await readdir(join(host.dir, 'secrets'))).toEqual([`${ID}.json`]);
    host.runtime.unitControl(ID).work = 0;
    const changed = await host.plane.changeProvider(ID, change);
    expect(changed.provider.model).toBe(NEW_MODEL);
  });

  it('is refused for a unit that cannot take a live change, leaving it running', async () => {
    const { host, generation } = await account();
    host.runtime.unitControl(ID).supported = false;
    await expect(host.plane.changeProvider(ID, change)).rejects.toMatchObject({
      code: 'unit-unsupported',
    });
    expect(stops(host)).toBe(0);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
  });

  it('has the unit stop itself, and replaces it', async () => {
    const { host, generation } = await account();
    const changed = await host.plane.changeProvider(ID, change);
    expect(changed.runtime).toMatchObject({ state: 'running' });
    expect(answers(host)).toEqual(['idle', 'stopping']);
    expect(stops(host)).toBe(1);
    expect((await host.runtime.inspect(ID)).generation).not.toBe(generation);
    expect(JSON.stringify(changed)).not.toContain(generation);
  });

  it('keeps the previous unit, untouched and open, when the unit answers busy to the stop', async () => {
    const { host, generation } = await account();
    const watched = watch(host);
    watched.before('stop', () => {
      host.runtime.unitControl(ID).work = 1;
    });
    const starts = host.runtime.calls.filter((c) => c === `start:${ID}`).length;
    await expect(host.plane.changeProvider(ID, change)).rejects.toMatchObject({
      code: 'unit-busy',
    });
    expect(stops(host)).toBe(0);
    expect(host.runtime.calls.filter((c) => c === `start:${ID}`)).toHaveLength(starts);
    expect(await host.runtime.inspect(ID)).toMatchObject({ state: 'running', generation });
    expect(host.runtime.maintenanceLease(ID)).toBeUndefined();
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
  });

  it('restores the previous unit when the change fails after the unit stopped', async () => {
    const { host, generation } = await account();
    host.runtime.failNext('verifyProvider');
    await expect(host.plane.changeProvider(ID, change)).rejects.toMatchObject({
      code: 'runtime-failed',
      message: expect.stringContaining('the previous provider is running again') as string,
    });
    const unit = await host.runtime.inspect(ID);
    expect(unit.state).toBe('running');
    expect(unit.generation).not.toBe(generation);
    expect(host.store.get(ID)?.provider).toEqual(RELAY);
  });
});
