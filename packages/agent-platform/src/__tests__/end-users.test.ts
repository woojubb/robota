import { afterEach, describe, expect, it } from 'vitest';

import { sha256Hex } from '../kernel/ids.js';
import { startHarness, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { CONFIRMED_ADD, TEXT_ECHO, confirmedAddBinding, textEchoBinding } from './toy.js';

const ANN = 'u_ann';
const BEN = 'u_ben';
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
    // A run for no one is known by a digest that says nothing of an end user.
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
  });
});
