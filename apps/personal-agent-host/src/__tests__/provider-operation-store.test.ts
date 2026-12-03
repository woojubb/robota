import { chmod, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { IProviderOperation } from '../accounts/provider-operation.js';
import { AccountStore } from '../accounts/store.js';
import type { IAccountRecord } from '../accounts/types.js';
import { cleanTempDirs, tempDir } from './harness.js';

afterEach(cleanTempDirs);

const CREATED = '2026-01-01T00:00:00.000Z';
const UPDATED = '2026-01-01T00:01:00.000Z';
const OPERATION_ID = '12a3b44c-a123-4123-8123-a23456b89101';
const CANDIDATE = '12a3b44c-a123-4123-8123-a23456b89102';
const OLD_REVISION = '12a3b44c-a123-4123-8123-a23456b89103';

function account(id = 'alice', slot = 0): IAccountRecord {
  return {
    id,
    hostname: `${id}.agents.example.test`,
    backend: 'vm',
    state: 'suspended',
    provider: { type: 'openai', model: 'old', baseUrl: 'https://api.example.test/v1' },
    keySource: 'account',
    limits: { memoryMb: 512, cpus: 1, pids: 64 },
    subnetSlot: slot,
    imageId: `sha256:${'a'.repeat(64)}`,
    createdAt: CREATED,
    updatedAt: CREATED,
  };
}

function prepare(record = account()): IProviderOperation {
  return {
    accountId: record.id,
    operationId: OPERATION_ID,
    accountCreatedAt: record.createdAt,
    expectedRevision: record.providerRevision ?? null,
    candidateRevision: CANDIDATE,
    provider: { ...record.provider, model: 'new' },
    status: 'prepared',
    createdAt: CREATED,
    updatedAt: CREATED,
  };
}

function commit(prepared = prepare()): IProviderOperation {
  return {
    ...prepared,
    status: 'committed',
    providerRevision: prepared.candidateRevision,
    changed: true,
    updatedAt: UPDATED,
  };
}

async function snapshot(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

describe('provider operation receipts', () => {
  it.each([2, 3])(
    'upgrades store version %i on the first intent and keeps older records',
    async (version) => {
      const dir = await tempDir();
      const path = join(dir, 'accounts.json');
      const original = { ...account(), ...(version === 3 && { providerRevision: OLD_REVISION }) };
      await writeFile(
        path,
        JSON.stringify({ version, installId: 'abcd0123', accounts: [original] }),
        { mode: 0o600 },
      );
      const store = await AccountStore.open(dir);
      expect(store.get('alice')).toEqual(original);
      expect(store.listProviderOperations()).toEqual([]);
      expect(await snapshot(path)).toHaveProperty('version', version);

      const intent = prepare(original);
      await store.putProviderOperation(intent);
      expect(await snapshot(path)).toEqual({
        version: 4,
        installId: 'abcd0123',
        accounts: [original],
        providerOperations: [intent],
      });
      const reopened = await AccountStore.open(dir);
      expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(intent);
      expect(reopened.getProviderOperation('bob', OPERATION_ID)).toBeUndefined();
      if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
    },
  );

  it('publishes a terminal outcome with the matching account and keeps it across routine store changes', async () => {
    const dir = await tempDir();
    const original = account();
    const intent = prepare(original);
    const operation = commit(intent);
    const revised = {
      ...original,
      provider: intent.provider,
      providerRevision: CANDIDATE,
      updatedAt: UPDATED,
    };
    const store = await AccountStore.open(dir);
    await store.put(original);
    await store.putProviderOperation(intent);
    await store.putProviderOperation({ ...intent, status: 'running' });

    await expect(store.putProviderOperation(operation)).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      store.putProviderOperation(operation, { ...revised, keySource: 'operator' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await store.putProviderOperation(operation, revised);
    const reopened = await AccountStore.open(dir);
    expect(reopened.get('alice')).toEqual(revised);
    expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(operation);

    await reopened.remove('alice');
    const replacement = { ...account(), createdAt: UPDATED, providerRevision: OLD_REVISION };
    await Promise.all([reopened.put(replacement), reopened.enableProviderRevisions()]);
    await reopened.putProviderOperation(operation, revised);
    await expect(
      reopened.putProviderOperation({ ...operation, updatedAt: CREATED }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(await snapshot(join(dir, 'accounts.json'))).toMatchObject({
      version: 4,
      accounts: [replacement],
      providerOperations: [operation],
    });
  });

  it('retains both account-scoped receipts when operations and account writes are queued together', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const alice = account();
    const bob = account('bob', 1);
    const aliceIntent = prepare(alice);
    const bobIntent = prepare(bob);
    await Promise.all([
      store.put(alice),
      store.put(bob),
      store.putProviderOperation(aliceIntent),
      store.putProviderOperation(bobIntent),
    ]);
    const reopened = await AccountStore.open(dir);
    expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(aliceIntent);
    expect(reopened.getProviderOperation('bob', OPERATION_ID)).toEqual(bobIntent);
    expect(reopened.list()).toEqual([alice, bob]);
    const first = reopened.listProviderOperations()[0];
    if (first !== undefined) first.provider.type = 'altered';
    expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(aliceIntent);
  });

  it('rejects rewritten intent and a terminal write for a replaced account', async () => {
    const store = await AccountStore.open(await tempDir());
    const original = account();
    const intent = prepare(original);
    await store.put(original);
    await store.putProviderOperation(intent);
    await expect(
      store.putProviderOperation({
        ...intent,
        provider: { ...intent.provider, model: 'elsewhere' },
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await store.put({ ...original, createdAt: UPDATED });
    await expect(
      store.putProviderOperation({ ...intent, status: 'cancelled' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(store.getProviderOperation('alice', OPERATION_ID)).toEqual(intent);
  });

  it('admits a cancelled receipt first only as a terminal no-change write', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const original = account();
    const intent = prepare(original);
    const cancelled: IProviderOperation = {
      ...intent,
      status: 'cancelled',
      providerRevision: intent.expectedRevision,
      changed: false,
    };
    await store.put(original);
    await expect(
      store.putProviderOperation({ ...intent, status: 'cancelled' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      store.putProviderOperation(cancelled, { ...original, provider: intent.provider }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await store.putProviderOperation(cancelled);
    const reopened = await AccountStore.open(dir);
    expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(cancelled);
    expect(reopened.get('alice')).toEqual(original);
    await expect(reopened.putProviderOperation(intent)).rejects.toMatchObject({ code: 'conflict' });
  });

  it('keeps the deletion timestamp through reload and the first provider operation', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    await store.put(account());
    await store.remove('alice');
    const reopened = await AccountStore.open(dir);
    expect(reopened.minimumAccountCreationTime).toBe(Date.parse(CREATED) + 1);

    const other = account('bob');
    await reopened.put(other);
    await reopened.putProviderOperation(prepare(other));
    expect((await AccountStore.open(dir)).minimumAccountCreationTime).toBe(Date.parse(CREATED) + 1);
  });

  it('does not reopen a running or recovering operation and durably records rollback', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const original = account();
    const intent = prepare(original);
    await store.put(original);
    await store.putProviderOperation(intent);
    await store.putProviderOperation({ ...intent, status: 'running' });
    await expect(store.putProviderOperation(intent)).rejects.toMatchObject({ code: 'conflict' });
    const recovery: IProviderOperation = {
      ...intent,
      status: 'recovery_required',
      reason: 'interrupted',
      updatedAt: UPDATED,
    };
    await store.putProviderOperation(recovery);
    const reopened = await AccountStore.open(dir);
    expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(recovery);
    await expect(
      reopened.putProviderOperation({ ...intent, status: 'running' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    const rolledBack: IProviderOperation = {
      ...recovery,
      status: 'rolled_back',
      providerRevision: null,
      changed: false,
    };
    await reopened.putProviderOperation(rolledBack);
    expect((await AccountStore.open(dir)).getProviderOperation('alice', OPERATION_ID)).toEqual(
      rolledBack,
    );
  });

  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)(
    'keeps both the old account and unfinished intent when the combined write fails',
    async () => {
      const dir = await tempDir();
      const original = account();
      const intent = prepare(original);
      const store = await AccountStore.open(dir);
      await store.put(original);
      await store.putProviderOperation(intent);
      const running: IProviderOperation = { ...intent, status: 'running' };
      await store.putProviderOperation(running);
      const revised = { ...original, provider: intent.provider, providerRevision: CANDIDATE };
      await chmod(dir, 0o500);
      try {
        await expect(store.putProviderOperation(commit(intent), revised)).rejects.toThrow();
        expect(store.get('alice')).toEqual(original);
        expect(store.getProviderOperation('alice', OPERATION_ID)).toEqual(running);
      } finally {
        await chmod(dir, 0o700);
      }
      const reopened = await AccountStore.open(dir);
      expect(reopened.get('alice')).toEqual(original);
      expect(reopened.getProviderOperation('alice', OPERATION_ID)).toEqual(running);
      await store.putProviderOperation(commit(intent), revised);
      expect((await AccountStore.open(dir)).get('alice')).toEqual(revised);
    },
  );

  it('refuses malformed, duplicated and credential-bearing entries in the owner-only store', async () => {
    const dir = await tempDir();
    const path = join(dir, 'accounts.json');
    const original = account();
    const intent = prepare(original);
    const cases = [
      undefined,
      [intent, intent],
      [{ ...intent, operationId: 'not-a-uuid' }],
      [{ ...intent, candidateRevision: OLD_REVISION, expectedRevision: OLD_REVISION }],
      [{ ...intent, accountCreatedAt: 'not-a-time' }],
      [{ ...intent, key: 'synthetic-canary' }],
      [{ ...intent, provider: { ...intent.provider, apiKey: 'synthetic-canary' } }],
      [
        {
          ...intent,
          provider: { ...intent.provider, baseUrl: 'https://api.example.test?key=synthetic' },
        },
      ],
      [{ ...intent, providerRevision: null }],
      [{ ...commit(intent), providerRevision: OLD_REVISION }],
      [{ ...intent, status: 'recovery_required', reason: 'synthetic failure arguments' }],
    ];
    for (const providerOperations of cases) {
      const file = { version: 4, installId: 'abcd0123', accounts: [original], providerOperations };
      await writeFile(path, JSON.stringify(file), { mode: 0o600 });
      await expect(AccountStore.open(dir)).rejects.toMatchObject({ code: 'store-corrupt' });
    }

    await writeFile(
      path,
      JSON.stringify({ version: 3, installId: 'abcd0123', accounts: [original] }),
      { mode: 0o600 },
    );
    const store = await AccountStore.open(dir);
    const secretBearingIntent = { ...intent, probeApiKey: 'synthetic-canary' };
    await expect(store.putProviderOperation(secretBearingIntent)).rejects.toMatchObject({
      code: 'store-corrupt',
    });
    expect(await readFile(path, 'utf8')).not.toContain('synthetic-canary');
  });
});
