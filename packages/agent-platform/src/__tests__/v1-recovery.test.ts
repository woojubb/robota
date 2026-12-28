/** Runnable HTTP v1 examples for the Console guide. The caller's database is separate from the service. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { expect, it, vi } from 'vitest';

import type { PlatformClient } from '../client/client.js';
import { TERMINAL_RUN_STATUSES, type ISubmitRunBody } from '../contracts/index.js';
import { startHarness } from './helpers.js';
import { CONFIRMED_ADD, confirmedAddBinding } from './toy.js';

const submission = { capability: CONFIRMED_ADD, request: { add: 4 } };

async function project() {
  const service = await startHarness({ capabilities: [confirmedAddBinding()] });
  const { id } = await service.client.createProject('recovery');
  const { secret } = await service.client.issueKey(id, 'caller');
  return { client: service.client.withToken(secret), close: service.close };
}

// Reserve local capacity and record the intent to contact another service atomically.
// A pending receipt on recovery permits a lookup only. No transaction spans network I/O.
async function confirm(
  db: DatabaseSync,
  key: string,
  remote: {
    send(key: string): Promise<boolean>;
    lookup(key: string): Promise<boolean | undefined>;
  },
) {
  db.exec('BEGIN IMMEDIATE');
  let claimed: boolean;
  try {
    claimed = db.prepare('INSERT OR IGNORE INTO effects (id) VALUES (?)').run(key).changes === 1;
    if (claimed) db.exec('UPDATE reservations SET used = used + 1');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const known = db.prepare('SELECT answer FROM effects WHERE id = ?').get(key)?.answer;
  if (typeof known === 'string') return JSON.parse(known) as { ok: boolean };
  const ok = claimed ? await remote.send(key) : await remote.lookup(key);
  if (ok === undefined) return undefined;
  const answer = { ok };
  db.prepare('UPDATE effects SET answer = ? WHERE id = ?').run(JSON.stringify(answer), key);
  return answer;
}

it('resumes an uncertain external operation, answers once and keeps the terminal result before deletion', async () => {
  const { client, close } = await project();
  const home = mkdtempSync(join(tmpdir(), 'v1-recovery-'));
  const file = join(home, 'caller.sqlite');
  let db = new DatabaseSync(file);
  try {
    db.exec(`
      CREATE TABLE jobs (id TEXT PRIMARY KEY, body TEXT, terminal TEXT);
      CREATE TABLE effects (id TEXT PRIMARY KEY, answer TEXT);
      CREATE TABLE reservations (used INTEGER);
      INSERT INTO reservations VALUES (0);
    `);
    const id = 'recover-job';
    db.prepare('INSERT INTO jobs (id, body) VALUES (?, ?)').run(id, JSON.stringify(submission));
    await client.putRun(id, submission); // The caller loses the first reply.
    db.close();
    db = new DatabaseSync(file);
    const original = JSON.parse(
      String(db.prepare('SELECT body FROM jobs WHERE id = ?').get(id)?.body),
    ) as ISubmitRunBody;
    const run = await client.runToCompletion(id, original);
    if (!run.action) throw new Error('Expected a confirmation');
    const key = JSON.stringify([run.projectId, run.id, run.action.id, 'reserve']);
    const accepted = new Set<string>();
    const remote = {
      send: vi.fn((operation: string): Promise<boolean> => {
        accepted.add(operation);
        return Promise.reject(new Error('Reply lost after acceptance'));
      }),
      lookup: vi
        .fn((operation: string): Promise<boolean | undefined> =>
          Promise.resolve(accepted.has(operation) ? true : undefined),
        )
        .mockResolvedValueOnce(undefined),
    };
    await expect(confirm(db, key, remote)).rejects.toThrow('Reply lost');
    db.close();
    db = new DatabaseSync(file);
    expect(await confirm(db, key, remote)).toBeUndefined();
    expect((await client.getRun(id)).action?.id).toBe(run.action.id);
    const answer = await confirm(db, key, remote);
    expect(answer).toEqual({ ok: true });
    expect(await confirm(db, key, remote)).toEqual(answer);
    expect(remote.send).toHaveBeenCalledExactlyOnceWith(key);
    expect(remote.lookup).toHaveBeenCalledTimes(2);
    expect(db.prepare('SELECT used FROM reservations').get()?.used).toBe(1);

    await client.answerRun(id, { actionId: run.action.id, answer });
    const end = await client.waitForRun(id);
    expect(end).toMatchObject({ status: 'succeeded', result: { total: 4 } });
    db.prepare('UPDATE jobs SET terminal = ? WHERE id = ?').run(JSON.stringify(end), id);
    const { present } = await client.retireRun(id, original);
    if (present) await client.deleteRun(id);
    expect(db.prepare('SELECT terminal FROM jobs WHERE id = ?').get(id)?.terminal).toBe(
      JSON.stringify(end),
    );
    expect(await client.retireRun(id, original)).toEqual({ present: false });
    await expect(client.putRun(id, original)).rejects.toMatchObject({ code: 'run_conflict' });
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
    await close();
  }
});

async function stopOwned(client: PlatformClient, id: string, original: ISubmitRunBody) {
  if (!(await client.retireRun(id, original)).present) return;
  const run = await client.cancelRun(id);
  return TERMINAL_RUN_STATUSES.includes(run.status) ? run : client.waitForRun(id);
}

it('blocks a late submission and never cancels another request after losing a reply', async () => {
  const { client, close } = await project();
  try {
    const id = 'stop-owned';
    await client.runToCompletion(id, submission);
    const cancel = vi.spyOn(client, 'cancelRun');
    const remove = vi.spyOn(client, 'deleteRun');
    await expect(
      stopOwned(client, id, { ...submission, request: { add: 7 } }),
    ).rejects.toMatchObject({ code: 'run_conflict' });
    expect(await stopOwned(client, 'still-in-flight', submission)).toBeUndefined();
    await expect(client.putRun('still-in-flight', submission)).rejects.toMatchObject({
      code: 'run_conflict',
    });
    expect(cancel).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect((await client.getRun(id)).status).toBe('requires_action');
    expect((await stopOwned(client, id, submission))?.status).toBe('cancelled');
    expect(cancel).toHaveBeenCalledExactlyOnceWith(id);
  } finally {
    await close();
  }
});
