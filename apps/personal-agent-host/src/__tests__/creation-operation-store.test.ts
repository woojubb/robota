import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fsUtil from '../fs-util.js';
import {
  creationAccountId,
  creationBinding,
  CREATION_LIMITS,
  type ICreationOperation,
} from '../accounts/creation-operation.js';
import { AccountStore } from '../accounts/store.js';
import type { IAccountRecord } from '../accounts/types.js';
import { tempDir, cleanTempDirs } from './harness.js';

const time = '2026-01-01T00:00:00.000Z';
const digest = '7'.repeat(64);
const image = `sha256:${digest}`;
function prepared(): ICreationOperation {
  return {
    projectId: 'sample',
    space: 'demo',
    slot: 'primary',
    ownerGeneration: randomUUID(),
    credentialVersion: randomUUID(),
    operationId: randomUUID(),
    keyProof: digest,
    slotGeneration: 1,
    release: 'basic@1',
    status: 'prepared',
    createdAt: time,
    updatedAt: time,
  };
}
function provisioning(op: ICreationOperation): IAccountRecord {
  const binding = creationBinding(op);
  const id = creationAccountId(binding);
  return {
    id,
    hostname: `${id}.example.test`,
    backend: 'vm',
    state: 'provisioning',
    projectId: op.projectId,
    projectBinding: binding,
    release: {
      current: { id: op.release, imageId: image, contract: 'basic-v1', stateSchema: 'basic-v1' },
      revision: randomUUID(),
    },
    provider: { type: 'openai', model: 'demo' },
    keySource: 'account',
    limits: { memoryMb: 512, cpus: 1, pids: 64 },
    subnetSlot: 1,
    imageId: image,
    createdAt: time,
    updatedAt: time,
  };
}
async function snapshot(dir: string) {
  return JSON.parse(await readFile(join(dir, 'accounts.json'), 'utf8'));
}
async function setSnapshot(dir: string, data: unknown) {
  await writeFile(join(dir, 'accounts.json'), JSON.stringify(data), { mode: 0o600 });
}
afterEach(async () => {
  vi.restoreAllMocks();
  await cleanTempDirs();
});

describe('durable project creation state', () => {
  it.each([2, 3, 4, 5])(
    'lazily upgrades v%i and retains unrelated legacy state and provider receipts',
    async (version) => {
      const dir = await tempDir();
      const p = prepared();
      const account = provisioning(p);
      const {
        release: _release,
        projectBinding: _binding,
        projectId: _project,
        ...legacy
      } = account;
      const alice = {
        ...legacy,
        id: 'alice',
        hostname: 'alice.example.test',
        state: 'active' as const,
        subnetSlot: 0,
      };
      const providerOp = {
        accountId: 'alice',
        operationId: randomUUID(),
        accountCreatedAt: time,
        expectedRevision: null,
        candidateRevision: randomUUID(),
        provider: { type: 'openai' as const, model: 'other' },
        status: 'prepared' as const,
        createdAt: time,
        updatedAt: time,
      };
      const historical = {
        ...providerOp,
        operationId: randomUUID(),
        status: 'cancelled' as const,
        changed: false,
        providerRevision: null,
      };
      await setSnapshot(dir, {
        version,
        installId: 'abcdef12',
        accounts: [alice],
        latestDeletedAccountCreatedAt: 5,
        ...(version >= 4 && { providerOperations: [historical] }),
      });
      const store = await AccountStore.open(dir);
      await store.protectCreationProjects([]);
      expect((await snapshot(dir)).version).toBe(version);
      await store.putCreationOperation({ ...p, status: 'cancelled' });
      await store.enableProviderRevisions();
      await store.put({
        ...alice,
        release: {
          current: {
            id: 'personal@1',
            imageId: image,
            contract: 'personal-v1',
            stateSchema: 'personal-v1',
          },
          revision: randomUUID(),
        },
      });
      await store.putProviderOperation(providerOp);
      const reopened = await AccountStore.open(dir);
      expect((await snapshot(dir)).version).toBe(6);
      expect(reopened.get('alice')).toMatchObject(alice);
      if (version >= 4)
        expect(reopened.getProviderOperation('alice', historical.operationId)).toEqual(historical);
      expect(reopened.minimumAccountCreationTime).toBe(6);
      expect(reopened.getProviderOperation('alice', providerOp.operationId)).toEqual(providerOp);
      expect(reopened.getCreationOperation('sample', p.operationId)?.status).toBe('cancelled');
    },
  );

  it('serializes conflicting reservations, preserves retired receipts, and fences direct first writes', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const p = prepared();
    const binding = creationBinding(p);
    const other = { ...p, operationId: randomUUID() };
    const results = await Promise.allSettled([
      store.putCreationOperation({ ...p, status: 'cancelled' }),
      store.putCreationOperation(other),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    await expect(store.putCreationOperation({ ...p, slot: 'another' })).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(store.put(provisioning(p))).rejects.toMatchObject({ code: 'conflict' });
    expect(await store.advanceCreationSlot('sample', binding, 1)).toBe(2);
    await expect(store.advanceCreationSlot('sample', binding, 1)).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(store.putCreationOperation(other)).rejects.toMatchObject({ code: 'conflict' });
    await store.putCreationOperation({ ...other, slotGeneration: 2 });
    await expect(store.advanceCreationSlot('sample', binding, 2)).rejects.toMatchObject({
      code: 'conflict',
    });
    const reopened = await AccountStore.open(dir);
    expect(reopened.getCreationOperation('sample', p.operationId)?.status).toBe('cancelled');
    expect(reopened.getCreationOperation('unrelated', p.operationId)).toBeUndefined();
    expect(reopened.getCreationSlotGeneration('sample', binding)).toBe(2);
    await expect(
      reopened.put(provisioning({ ...p, slot: 'never-prepared' })),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('atomically publishes a matching active account, keeps terminal state after delete and rejects untracked activation', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const p = prepared();
    const account = provisioning(p);
    const active = { ...account, state: 'active' as const };
    const executing = {
      ...p,
      status: 'executing' as const,
      accountCreatedAt: time,
      releaseRevision: account.release!.revision,
    };
    const dispatched = { ...executing, runtimeDispatched: true as const };
    const committed = {
      ...dispatched,
      status: 'committed' as const,
      instanceGeneration: digest,
      credentialGeneration: '8'.repeat(64),
    };
    await store.putCreationOperation(p);
    await expect(store.putCreationOperation(executing)).rejects.toMatchObject({ code: 'conflict' });
    await store.putCreationOperation(executing, account);
    await expect(store.put(active)).rejects.toMatchObject({ code: 'conflict' });
    await expect(store.remove(account.id)).rejects.toMatchObject({ code: 'conflict' });
    await expect(store.putCreationOperation(committed, active)).rejects.toMatchObject({
      code: 'conflict',
    });
    await store.putCreationOperation(dispatched);
    await expect(store.putCreationOperation(executing)).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      store.putCreationOperation(committed, {
        ...active,
        provider: { type: 'openai', model: 'wrong' },
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await store.putCreationOperation(committed, active);
    const reopened = await AccountStore.open(dir);
    expect(reopened.get(account.id)).toEqual(active);
    expect(reopened.getCreationOperation(p.projectId, p.operationId)).toEqual(committed);
    await reopened.remove(account.id);
    await reopened.putCreationOperation(committed);
    expect((await AccountStore.open(dir)).getCreationOperation(p.projectId, p.operationId)).toEqual(
      committed,
    );
    await expect(
      reopened.putCreationOperation({ ...committed, credentialGeneration: '9'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('retains an uncertain dispatched reservation until ownership-checked failure and atomic removal', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const p = prepared();
    const record = provisioning(p);
    const executing = {
      ...p,
      status: 'executing' as const,
      accountCreatedAt: time,
      releaseRevision: record.release!.revision,
    };
    await store.putCreationOperation(p);
    await store.putCreationOperation(executing, record);
    await store.putCreationOperation({ ...executing, runtimeDispatched: true });
    const recovery = {
      ...executing,
      runtimeDispatched: true as const,
      status: 'recovery_required' as const,
    };
    await store.putCreationOperation(recovery);
    const reopened = await AccountStore.open(dir);
    await expect(
      reopened.advanceCreationSlot(p.projectId, creationBinding(p), 1),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      reopened.putCreationOperation({
        ...recovery,
        status: 'failed',
        releaseRevision: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await reopened.putCreationOperation({ ...recovery, status: 'failed' });
    expect(reopened.get(record.id)).toBeUndefined();
    expect(reopened.minimumAccountCreationTime).toBe(Date.parse(time) + 1);
    expect(await reopened.advanceCreationSlot(p.projectId, creationBinding(p), 1)).toBe(2);
  });

  it('poisons the process after a post-rename durability error and resolves the visible outcome on reopen', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const p = prepared();
    const write = fsUtil.writeFileAtomic;
    vi.spyOn(fsUtil, 'writeFileAtomic').mockImplementationOnce(async (...args) => {
      expect(args[3]).toBe(true);
      await write(...args);
      throw new Error('directory sync failed');
    });
    await expect(store.putCreationOperation({ ...p, status: 'cancelled' })).rejects.toThrow(
      'directory sync failed',
    );
    expect(() => store.getCreationOperation(p.projectId, p.operationId)).toThrow(/uncertain/u);
    await expect(store.putCreationOperation(p)).rejects.toThrow(/uncertain/u);
    const reopened = await AccountStore.open(dir);
    expect(reopened.getCreationOperation(p.projectId, p.operationId)?.status).toBe('cancelled');
  });

  it('rejects corrupt history, duplicate slot epochs, orphan executing records and downgrade attempts', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const p = prepared();
    await store.putCreationOperation(p);
    const file = await snapshot(dir);
    for (const change of [
      { version: 5 },
      { protectedCreationProjects: [] },
      { creationOperations: [{ ...p, rawKey: 'forbidden' }] },
      { creationOperations: [p, { ...p, operationId: randomUUID() }] },
      { creationOperations: [{ ...p, slotGeneration: 2 }] },
      {
        creationOperations: [
          { ...p, status: 'executing', accountCreatedAt: time, releaseRevision: randomUUID() },
        ],
      },
      { creationSlots: [...file.creationSlots, ...file.creationSlots] },
      { creationSlots: [{ ...file.creationSlots[0], generation: Number.MAX_SAFE_INTEGER + 1 }] },
    ]) {
      await setSnapshot(dir, { ...file, ...change });
      await expect(AccountStore.open(dir)).rejects.toMatchObject({ code: 'store-corrupt' });
    }
  });

  it('retains existing receipts when a project fills its reservation limit', async () => {
    const dir = await tempDir();
    const store = await AccountStore.open(dir);
    const p = prepared();
    await store.putCreationOperation({ ...p, status: 'cancelled' });
    const file = await snapshot(dir);
    file.creationSlots[0].generation = CREATION_LIMITS.perProject + 1;
    file.creationOperations = Array.from({ length: CREATION_LIMITS.perProject }, (_, i) => ({
      ...p,
      operationId: i === 0 ? p.operationId : randomUUID(),
      slotGeneration: i + 1,
      status: 'cancelled',
    }));
    await setSnapshot(dir, file);
    const reopened = await AccountStore.open(dir);
    await expect(
      reopened.putCreationOperation({
        ...p,
        operationId: randomUUID(),
        slotGeneration: CREATION_LIMITS.perProject + 1,
      }),
    ).rejects.toMatchObject({ code: 'refused' });
    expect(reopened.getCreationOperation(p.projectId, p.operationId)?.status).toBe('cancelled');
  });
});
