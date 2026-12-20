import { afterEach, describe, expect, it } from 'vitest';

import { accountDayKey } from '../application/account-day.js';
import { Accounts } from '../application/accounts.js';
import { Directory } from '../application/directory.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { TEST_KEYRING, startHarness, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { TEXT_ECHO, textEchoBinding } from './toy.js';

const PASSWORD = 'correct horse battery';
const DAY = '2026-12-19';
const now = () => new Date(`${DAY}T10:00:00.000Z`);

describe.each(STORAGES)('what a project is told of its day, over %s storage', (_name, make) => {
  let h: IHarness;
  afterEach(() => h?.close());

  /** Two members, Ada with two projects, over a deployment that bounds each of them and all together. */
  async function start() {
    const storage = make();
    h = await startHarness({
      storage,
      clock: now,
      capabilities: [textEchoBinding()],
      memberCeilings: { account: { units: 40, runs: 9 }, shared: { units: 100, runs: 20 } },
    });
    const directory = new Directory(storage, now);
    const accounts = new Accounts(storage, now);
    const ada = await accounts.create('ada@example.com', PASSWORD);
    const bob = await accounts.create('bob@example.com', PASSWORD);
    const one = await directory.createProject('one', {}, ada.id);
    const two = await directory.createProject('two', {}, ada.id);
    const bobs = await directory.createProject('bobs', {}, bob.id);
    const caller = h.client.withToken((await h.client.issueKey(one.id, 'k')).secret);
    /** What was used, written where the ledger keeps it. */
    const used = (projectId: string, ownerId: string, units: number, runs = 1) =>
      storage.transaction(async (tx) => {
        await tx.putDay(projectId, DAY, TEXT_ECHO, { units, runs });
        const key = await accountDayKey(tx, ownerId, createSecretBox(TEST_KEYRING));
        await tx.putDay(key, DAY, TEXT_ECHO, { units, runs });
      });
    return { ada, bob, one, two, bobs, caller, used };
  }

  it("shows its account's use and limits over all its projects beside its own", async () => {
    const { ada, bob, one, two, bobs, caller, used } = await start();
    await used(two.id, ada.id, 40, 3);
    await used(bobs.id, bob.id, 7);
    const told = {
      projectId: one.id,
      capabilities: {},
      account: {
        dailyUnitLimit: 40,
        dailyRunLimit: 9,
        capabilities: { [TEXT_ECHO]: { units: 40, runs: 3 } },
      },
      sharedUsedUp: [],
    };
    expect(await caller.usage()).toMatchObject(told);
    expect(await h.client.projectUsage(one.id)).toMatchObject(told);
    expect(JSON.stringify(await caller.usage())).not.toContain(bob.id);
  });

  it('says when what everyone shares is used up, and nothing of who used it', async () => {
    const { bob, bobs, caller, used } = await start();
    await used(bobs.id, bob.id, 99);
    expect((await caller.usage()).sharedUsedUp).toEqual([]);
    await used(bobs.id, bob.id, 100);
    const told = await caller.usage();
    expect(told.sharedUsedUp).toEqual([TEXT_ECHO]);
    expect(JSON.stringify(told)).not.toContain(bob.id);
    expect(JSON.stringify(told)).not.toContain(bobs.id);
    // The project's random id and public daily limit may contain the private usage numbers.
    expect(JSON.stringify({ ...told, projectId: '', dailyUnitLimit: 0 })).not.toMatch(/100|99/);
    await used(bobs.id, bob.id, 1, 20);
    expect((await caller.usage()).sharedUsedUp).toEqual([TEXT_ECHO]);
  });

  it('adds nothing to a project an operator made, which no such limit bounds', async () => {
    await start();
    const operated = await h.client.createProject('operated');
    expect(Object.keys(await h.client.projectUsage(operated.id)).sort()).toEqual([
      'capabilities',
      'dailyUnitLimit',
      'day',
      'projectId',
    ]);
  });
});
