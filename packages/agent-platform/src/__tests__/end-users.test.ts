import { afterEach, describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { sha256Hex } from '../kernel/ids.js';
import { startHarness, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { CONFIRMED_ADD, TEXT_ECHO, confirmedAddBinding, textEchoBinding } from './toy.js';

const ANN = 'u_ann';
const BEN = 'u_ben';
const DAY = '2026-12-06';
const used = (units: number) => ({ units, detail: {}, status: 'reported' as const });
const echo = (text: string, endUserId?: string) => ({
  capability: TEXT_ECHO,
  request: { text },
  ...(endUserId !== undefined ? { endUserId } : {}),
});
const add = (endUserId?: string, previousRunId?: string) => ({
  capability: CONFIRMED_ADD,
  request: { add: 1 },
  ...(endUserId !== undefined ? { endUserId } : {}),
  ...(previousRunId !== undefined ? { previousRunId } : {}),
});

describe.each(STORAGES)('runs for the end users of a project over %s storage', (_name, make) => {
  let h: IHarness;
  afterEach(() => h?.close());

  async function start() {
    const storage = make();
    h = await startHarness({ storage, capabilities: [textEchoBinding(), confirmedAddBinding()] });
    const { id } = await h.client.createProject('p', { maxConcurrentRuns: 9 });
    const caller = h.client.withToken((await h.client.issueKey(id, 'k')).secret);
    return { storage, id, caller };
  }

  it('shows whom a run is for, and never in the event log, which outlives the run', async () => {
    const { id, caller } = await start();
    const run = await caller.runToCompletion('run-forann-01', echo('hi', ANN));
    expect(run).toMatchObject({ status: 'succeeded', endUserId: ANN });
    expect((await h.client.listRuns(id)).runs[0]?.endUserId).toBe(ANN);
    expect((await h.client.events()).events).toHaveLength(3);
    expect(JSON.stringify(await h.client.events())).not.toContain(ANN);
  });

  it('takes the same id for someone else, or for no one, as another submission', async () => {
    const { storage, id, caller } = await start();
    const first = await caller.putRun('run-whose-0001', echo('hi', ANN));
    expect((await caller.putRun('run-whose-0001', echo('hi', ANN))).createdAt).toBe(
      first.createdAt,
    );
    for (const other of [echo('hi', BEN), echo('hi')])
      await expect(caller.putRun('run-whose-0001', other)).rejects.toMatchObject({
        code: 'run_conflict',
      });
    // A run for no one is known by the digest it has always had.
    await caller.putRun('run-whose-0002', echo('hi'));
    const stored = await storage.transaction((tx) => tx.getRun(id, 'run-whose-0002'));
    expect(stored?.requestDigest).toBe(await sha256Hex('["text.echo@1",{"text":"hi"}]'));
  });

  it('continues a run only for the same end user, and tells another nothing of it', async () => {
    const { caller } = await start();
    const finish = async (runId: string, body: ReturnType<typeof add>) => {
      const asked = await caller.runToCompletion(runId, body);
      await caller.answerRun(runId, { actionId: asked.action?.id ?? '', answer: { ok: true } });
      return caller.waitForRun(runId);
    };
    await finish('run-anns-0001', add(ANN));
    await finish('run-noones-01', add());
    const said = (previousRunId: string, endUserId?: string) =>
      caller
        .putRun('run-next-0001', add(endUserId, previousRunId))
        .catch((error: unknown) => [(error as { code: string }).code, (error as Error).message]);
    const unknown = await said('run-never-001', BEN);
    expect(unknown).toEqual(['invalid_request', 'previousRunId: no such run of this capability']);
    expect(await said('run-anns-0001', BEN)).toEqual(unknown);
    expect(await said('run-anns-0001')).toEqual(unknown);
    expect(await said('run-noones-01', ANN)).toEqual(unknown);
    expect(await finish('run-anns-0002', add(ANN, 'run-anns-0001'))).toMatchObject({
      result: { total: 2 },
      endUserId: ANN,
      previousRunId: 'run-anns-0001',
    });
  });

  it('refuses an id that is not opaque, such as an address', async () => {
    const { caller } = await start();
    const rule = /^endUserId: 1 to 64 characters: letters, digits, _ or -$/;
    for (const id of ['ann@example.com', 'ann.lee', '', 'x'.repeat(65)])
      await expect(caller.putRun('run-address-1', echo('hi', id))).rejects.toThrow(rule);
    await expect(caller.endUserUsage('ann@example.com')).rejects.toThrow(rule);
  });

  it('tells what each of them used today, apart from the others and from the project', async () => {
    const { id, caller } = await start();
    await caller.runToCompletion('run-used-0001', echo('four', ANN));
    await caller.runToCompletion('run-used-0002', echo('seven..', BEN));
    await caller.runToCompletion('run-used-0003', echo('no one'));
    const day = new Date().toISOString().slice(0, 10);
    expect(await caller.endUserUsage(ANN)).toEqual({
      projectId: id,
      endUserId: ANN,
      day,
      capabilities: { [TEXT_ECHO]: { units: 4, runs: 1 } },
    });
    expect((await caller.endUserUsage(BEN)).capabilities[TEXT_ECHO]).toEqual({ units: 7, runs: 1 });
    expect((await caller.endUserUsage('u_nobody')).capabilities).toEqual({});
    expect((await caller.usage()).capabilities[TEXT_ECHO]).toEqual({ units: 17, runs: 3 });
    const other = await h.client.createProject('other');
    const stranger = h.client.withToken((await h.client.issueKey(other.id, 'k')).secret);
    expect((await stranger.endUserUsage(ANN)).capabilities).toEqual({});
  });

  /** The rules alone, under a clock and with project ids of which one begins another. */
  async function rules() {
    let now = new Date(`${DAY}T10:00:00.000Z`);
    const storage = make();
    const ids = ['p_one', 'p_one_more'];
    const directory = new Directory(storage, () => now, {
      newProjectId: () => ids.shift() ?? 'p_other',
    });
    const ledger = new Ledger(storage, { clock: () => now });
    for (const name of ['one', 'more'])
      await directory.createProject(name, { maxConcurrentRuns: 9 });
    const admit = (projectId: string, runId: string, endUserId = ANN) =>
      ledger.admit({
        projectId,
        runId,
        capability: 'c@1',
        request: {},
        requestDigest: runId,
        endUserId,
      });
    const work = async (projectId: string, runId: string, endUserId = ANN) => {
      await admit(projectId, runId, endUserId);
      await ledger.claim({ projectId, runId }, 'w', 45_000);
      return { projectId, runId };
    };
    const of = async (projectId: string, endUserId = ANN) =>
      (await ledger.endUserUsage(projectId, endUserId)).capabilities['c@1'];
    return {
      storage,
      directory,
      ledger,
      admit,
      work,
      of,
      at: (iso: string) => (now = new Date(iso)),
    };
  }

  it('counts what a run used for them however it ends, and the run once', async () => {
    const { ledger, admit, work, of, at } = await rules();
    const asking = await work('p_one', 'run-ends-0001');
    const waiting = await ledger.settle(asking, 'w', {
      status: 'requires_action',
      action: {},
      state: {},
      usage: used(1),
    });
    expect(await of('p_one')).toEqual({ units: 1, runs: 0 });
    expect(waiting?.status).toBe('requires_action');
    await ledger.cancel('p_one', asking.runId);
    expect(await of('p_one')).toEqual({ units: 1, runs: 1 });
    const failing = await work('p_one', 'run-ends-0002');
    await ledger.settle(failing, 'w', { status: 'failed', usage: used(10) });
    const lost = await work('p_one', 'run-ends-0003');
    await ledger.spending(lost, 'w', used(100));
    await admit('p_one', 'run-ends-0004');
    await ledger.cancel('p_one', 'run-ends-0004');
    at(`${DAY}T10:05:00.000Z`);
    await ledger.recover(10);
    // The run that never started counts for them no more than for the project.
    expect(await of('p_one')).toEqual({ units: 111, runs: 3 });
    expect((await ledger.usage('p_one')).capabilities['c@1']).toEqual({ units: 111, runs: 3 });
  });

  it('keeps their days for two days, and no longer than the project', async () => {
    const { storage, directory, ledger, work, of, at } = await rules();
    for (const [projectId, runId, units] of [
      ['p_one', 'run-kept-0001', 1],
      ['p_one_more', 'run-kept-0002', 2],
    ] as const)
      await ledger.settle(await work(projectId, runId), 'w', {
        status: 'succeeded',
        usage: used(units),
      });
    expect(await of('p_one')).toEqual({ units: 1, runs: 1 });
    expect(await of('p_one_more')).toEqual({ units: 2, runs: 1 });
    await directory.removeProject('p_one');
    expect(await of('p_one')).toBeUndefined();
    expect(await of('p_one_more')).toEqual({ units: 2, runs: 1 });
    const rows = () => storage.transaction((tx) => tx.listDay(`enduser:p_one_more:${ANN}`, DAY));
    at('2026-12-08T23:59:00.000Z');
    await ledger.recover(10);
    expect(await rows()).not.toEqual({});
    at('2026-12-09T00:00:00.000Z');
    await ledger.recover(10);
    expect(await rows()).toEqual({});
    expect(await storage.transaction((tx) => tx.listDay('p_one_more', DAY))).not.toEqual({});
  });
});
