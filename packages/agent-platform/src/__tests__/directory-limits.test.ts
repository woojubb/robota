import { afterEach, describe, expect, it } from 'vitest';

import { Accounts } from '../application/accounts.js';
import { Backup } from '../application/backup.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { OPERATOR, TEST_KEYRING, startHarness, type IHarness } from './helpers.js';
import { demoConnectionKind } from './toy.js';
import { STORAGES } from './storages.js';

const KIB = 1024;

describe.each(STORAGES)(
  'how much of the directory one member can fill, over %s storage',
  (_name, make) => {
    async function world() {
      const storage = make();
      const secretBox = createSecretBox(TEST_KEYRING);
      const directory = new Directory(storage, undefined, { secretBox });
      const ledger = new Ledger(storage, { secretBox });
      const { id } = await new Accounts(storage).create('ada@example.com', 'correct horse battery');
      const one = await directory.createProject('one', { maxConcurrentRuns: 9 }, id);
      const two = await directory.createProject('two', {}, id);
      const operated = await directory.createProject('operated');
      const put = (
        projectId: string,
        name: string,
        size: number,
        secrets?: Record<string, string>,
      ) =>
        directory.putConnection(projectId, name, {
          kind: 'demo',
          config: { note: 'x'.repeat(size) },
          ...(secrets ? { secrets } : {}),
        });
      return {
        storage,
        directory,
        ledger,
        backup: new Backup(storage, secretBox),
        one,
        two,
        operated,
        put,
      };
    }

    it('keeps a project to 20 keys that open it and 200 in all, and says which bound it met', async () => {
      const { directory, backup, one, two } = await world();
      const issue = async (projectId: string) => (await directory.issueKey(projectId, 'k')).key.id;
      const ids: string[] = [];
      for (let i = 0; i < 20; i += 1) ids.push(await issue(one.id));
      await expect(issue(one.id)).rejects.toMatchObject({
        code: 'quota_exceeded',
        message: expect.stringMatching(/20 active keys.*revoke/i),
      });
      expect(await issue(two.id)).toBeTruthy();
      for (let i = 20; i < 200; i += 1) {
        await directory.revokeKey(one.id, ids.shift()!);
        ids.push(await issue(one.id));
      }
      await directory.revokeKey(one.id, ids.shift()!);
      await expect(issue(one.id)).rejects.toMatchObject({
        code: 'quota_exceeded',
        message: expect.stringMatching(/200 keys.*revoked/i),
      });
      // A revoked key opens nothing, so a backup does not carry it.
      expect((await backup.export()).counts.keys).toBe(20);
    });

    it("keeps an account's connections to 64 KiB together, over all its projects", async () => {
      const { directory, one, two, operated, put } = await world();
      await put(one.id, 'a', 30 * KIB);
      await put(two.id, 'b', 30 * KIB);
      await expect(put(one.id, 'c', 10 * KIB)).rejects.toMatchObject({
        code: 'quota_exceeded',
        message: expect.stringMatching(/64 KiB.*remove/i),
      });
      await expect(put(one.id, 'a', 40 * KIB)).rejects.toMatchObject({ code: 'quota_exceeded' });
      await expect(put(one.id, 'c', 10, { token: 's'.repeat(8 * KIB) })).rejects.toMatchObject({
        code: 'quota_exceeded',
      });
      // What makes room is always taken, and then there is room.
      await put(one.id, 'a', 10);
      await put(one.id, 'c', 10 * KIB);
      expect(await directory.listConnections(one.id)).toHaveLength(2);
      for (const name of ['a', 'b', 'c']) await put(operated.id, name, 40 * KIB);
    });

    it('keeps what a service answers a renewal with to the same bound', async () => {
      const { ledger, one, put } = await world();
      await put(one.id, 'svc', 10, { token: 'old' });
      const ref = { projectId: one.id, runId: 'run-renewing' };
      await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
      await ledger.claim(ref, 'w', 45_000);
      const save = async (token: string) =>
        ledger.saveConnectionSecrets(
          ref,
          'w',
          'svc',
          { token },
          (await ledger.connection(ref, 'w', 'svc'))!.updatedAt,
        );
      expect(await save('t'.repeat(4 * KIB))).toBe(true);
      await expect(save('t'.repeat(100 * KIB))).rejects.toMatchObject({ code: 'quota_exceeded' });
      expect((await ledger.connection(ref, 'w', 'svc'))?.secrets.token).toHaveLength(4 * KIB);
    });

    it('leaves a backup room for many members who fill all they may', async () => {
      const { directory, backup, one, two, put } = await world();
      for (const project of [one, two])
        for (let i = 0; i < 20; i += 1) await directory.issueKey(project.id, 'k'.repeat(80));
      await put(one.id, 'full', 63 * KIB);
      const { bytes, limit } = await backup.size();
      expect(bytes).toBeLessThan(limit / 8);
    });
  },
);

it('brings a person back from a sign-in whose tokens have no room, saying that it failed', async () => {
  const h = await startHarness({
    connectionKinds: [
      {
        ...demoConnectionKind,
        signIn: {
          status: () => 'needed',
          begin: async ({ state }) => ({
            url: `https://service.test/?state=${state}`,
            pending: {},
          }),
          complete: async () => ({ secrets: { token: 't'.repeat(100 * KIB) } }),
        },
      },
    ],
  });
  const { id } = await h.client.createAccount('ada@example.com', 'correct horse battery');
  const project = await h.host.directory.createProject('one', {}, id);
  await h.client.putConnection(project.id, 'svc', {
    kind: demoConnectionKind.kind,
    config: { endpoint: 'https://svc.example' },
  });
  const started = await fetch(`${h.baseUrl}/v1/projects/${project.id}/connections/svc/sign-in`, {
    method: 'POST',
    headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
    body: '{}',
  });
  const { url } = (await started.json()) as { url: string };
  const back = await fetch(`${h.baseUrl}/v1/connections/callback${new URL(url).search}&code=c`, {
    headers: { cookie: (started.headers.get('set-cookie') ?? '').split(';')[0] ?? '' },
    redirect: 'manual',
  });
  expect(back.status).toBe(302);
  expect(back.headers.get('location')).toContain('sign-in=failed');
  await h.close();
});

describe('the size of a backup', () => {
  let h: IHarness;
  afterEach(() => h?.close());
  const read = (token: string) =>
    fetch(`${h.baseUrl}/v1/backup/size`, { headers: { authorization: `Bearer ${token}` } });

  it('is told to the key of a project an operator made, also when it is too large to export', async () => {
    const storage = STORAGES[1]![1]();
    h = await startHarness({ storage });
    const project = await h.client.createProject('canary');
    const { secret } = await h.client.issueKey(project.id, 'k');
    const small = (await (await read(secret)).json()) as { bytes: number; limit: number };
    expect(small.bytes).toBeGreaterThan(0);
    expect(small.bytes).toBeLessThan(small.limit);
    await storage.transaction((tx) =>
      tx.putProject({ ...project, id: 'p_large', name: 'x'.repeat(small.limit) }),
    );
    const answer = await read(secret);
    expect(answer.status).toBe(200);
    const large = (await answer.json()) as { bytes: number; limit: number };
    expect(large.bytes).toBeGreaterThan(large.limit);
    expect(Object.keys(large).sort()).toEqual(['bytes', 'limit']);
  });

  it('is not told to a member', async () => {
    h = await startHarness();
    const { id } = await h.client.createAccount('ada@example.com', 'correct horse battery');
    const project = await h.host.directory.createProject('one', {}, id);
    const { secret } = await h.client.issueKey(project.id, 'k');
    expect((await read(secret)).status).toBe(403);
  });
});
