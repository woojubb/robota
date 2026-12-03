import { randomUUID } from 'node:crypto';
import * as filePromises from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStore } from '../accounts/store.js';
import * as filesystem from '../fs-util.js';
import { addInput, cleanTempDirs, makeHost } from './harness.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open), rename: vi.fn(actual.rename) };
});

afterEach(() => {
  vi.restoreAllMocks();
  return cleanTempDirs();
});

async function failDirectorySync(dir: string) {
  const { open: realOpen } =
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const spy = vi.spyOn(filePromises, 'open').mockImplementation(async (path, flags, mode) => {
    const handle = await realOpen(path, flags, mode);
    if (path !== dir) return handle;
    return new Proxy(handle, {
      get(target, name) {
        if (name === 'sync')
          return async () => {
            throw new Error('directory sync still failing');
          };
        const value = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  });
  spy.mockClear();
  return spy;
}

it('fences all store reads and writes when a v5 rename may have succeeded but syncing fails', async () => {
  const host = await makeHost();
  const account = await host.plane.add(addInput('alice'));
  const operationId = randomUUID();
  await host.plane.prepareProviderOperation('alice', operationId, {
    model: 'new',
    expectedRevision: null,
  });
  const id = 'a'.repeat(64);
  const inspect = host.runtime.inspect.bind(host.runtime);
  vi.spyOn(host.runtime, 'inspect').mockImplementation(async (accountId) => ({
    ...(await inspect(accountId)),
    containerId: id,
  }));
  const original = filesystem.writeFileAtomic;
  vi.spyOn(filesystem, 'writeFileAtomic').mockImplementationOnce(async (...args) => {
    await original(...args);
    throw new Error('injected directory sync failure after rename');
  });
  const binding = {
    accountCreatedAt: account.createdAt,
    expectedRevision: null,
    containerId: id,
    processGeneration: randomUUID(),
  };
  await expect(
    host.plane.prepareMaintenanceOperation('alice', operationId, binding),
  ).rejects.toMatchObject({ code: 'store-corrupt' });
  expect(() => host.store.getMaintenanceOperation('alice', operationId)).toThrow(
    /durability is uncertain/u,
  );
  expect(() => host.store.get('alice')).toThrow(/durability is uncertain/u);
  await expect(host.store.remove('alice')).rejects.toThrow(/durability is uncertain/u);
  const confirm = await failDirectorySync(host.dir);
  await expect(AccountStore.open(host.dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  await expect(AccountStore.open(host.dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  expect(confirm.mock.calls.filter(([path]) => path === host.dir)).toHaveLength(2);
  confirm.mockRestore();
  const reopened = await AccountStore.open(host.dir);
  expect(reopened.getMaintenanceOperation('alice', operationId)?.status).toBe('prepared');
});

it('does not return a visible cancelled receipt after restart until both syncs succeed', async () => {
  const host = await makeHost();
  const account = await host.plane.add(addInput('alice'));
  const operationId = randomUUID();
  await host.plane.prepareProviderOperation('alice', operationId, {
    model: 'new',
    expectedRevision: null,
  });
  const binding = {
    accountCreatedAt: account.createdAt,
    expectedRevision: null,
    containerId: 'a'.repeat(64),
    processGeneration: randomUUID(),
  };
  const original = filesystem.writeFileAtomic;
  vi.spyOn(filesystem, 'writeFileAtomic').mockImplementationOnce(async (...args) => {
    await original(...args);
    throw new Error('injected directory sync failure after rename');
  });
  await expect(
    host.plane.cancelMaintenanceOperation('alice', operationId, binding),
  ).rejects.toMatchObject({ code: 'store-corrupt' });
  const confirm = await failDirectorySync(host.dir);
  await expect(AccountStore.open(host.dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  await expect(AccountStore.open(host.dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  expect(confirm.mock.calls.filter(([path]) => path === host.dir)).toHaveLength(2);
  confirm.mockRestore();
  expect(
    (await AccountStore.open(host.dir)).getMaintenanceOperation('alice', operationId)?.status,
  ).toBe('cancelled');
});

type WriteFailurePoint = 'temporary file sync' | 'rename' | 'directory sync';

const failurePoints: WriteFailurePoint[] = ['temporary file sync', 'rename', 'directory sync'];

it.each(failurePoints)(
  'fences a failed %s and reopens only the snapshot that reached disk',
  async (point) => {
    const host = await makeHost();
    const account = await host.plane.add(addInput('alice'));
    const operationId = randomUUID();
    const binding = {
      accountCreatedAt: account.createdAt,
      expectedRevision: null,
      containerId: 'a'.repeat(64),
      processGeneration: randomUUID(),
    };
    const path = join(host.dir, 'accounts.json');
    const before = await filePromises.readFile(path, 'utf8');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let injected = 0;
    const opened = vi.spyOn(filePromises, 'open').mockImplementation(async (file, flags, mode) => {
      const handle = await actual.open(file, flags, mode);
      const matches =
        (point === 'temporary file sync' &&
          typeof file === 'string' &&
          file.startsWith(`${path}.`)) ||
        (point === 'directory sync' && file === host.dir);
      if (!matches) return handle;
      return new Proxy(handle, {
        get(target, name) {
          if (name === 'sync') {
            return async () => {
              injected += 1;
              throw new Error(`injected ${point}`);
            };
          }
          const value = Reflect.get(target, name, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });
    const renamed = vi.spyOn(filePromises, 'rename').mockImplementation(async (from, to) => {
      if (point === 'rename' && to === path) {
        injected += 1;
        throw new Error('injected rename');
      }
      return actual.rename(from, to);
    });

    await expect(
      host.plane.cancelMaintenanceOperation('alice', operationId, binding),
    ).rejects.toMatchObject({ code: 'store-corrupt' });
    expect(injected).toBe(1);
    expect(() => host.store.get('alice')).toThrow(/durability is uncertain/u);
    await expect(host.store.remove('alice')).rejects.toMatchObject({ code: 'store-corrupt' });
    const after = await filePromises.readFile(path, 'utf8');
    if (point === 'directory sync') expect(after).not.toBe(before);
    else expect(after).toBe(before);
    opened.mockRestore();
    renamed.mockRestore();

    const reopened = await AccountStore.open(host.dir);
    expect(reopened.get('alice')?.createdAt).toBe(account.createdAt);
    expect(reopened.getMaintenanceOperation('alice', operationId)?.status).toBe(
      point === 'directory sync' ? 'cancelled' : undefined,
    );
  },
);

it('refuses a visible maintenance snapshot when reopening file sync fails', async () => {
  const host = await makeHost();
  const account = await host.plane.add(addInput('alice'));
  const operationId = randomUUID();
  await host.plane.cancelMaintenanceOperation('alice', operationId, {
    accountCreatedAt: account.createdAt,
    expectedRevision: null,
    containerId: 'a'.repeat(64),
    processGeneration: randomUUID(),
  });
  const path = join(host.dir, 'accounts.json');
  const { open: realOpen } =
    await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  let failed = 0;
  let directoryOpens = 0;
  const spy = vi.spyOn(filePromises, 'open').mockImplementation(async (file, flags, mode) => {
    if (file === host.dir) directoryOpens += 1;
    const handle = await realOpen(file, flags, mode);
    if (file !== path) return handle;
    return new Proxy(handle, {
      get(target, name) {
        if (name === 'sync') {
          return async () => {
            failed += 1;
            throw new Error('injected reopen file sync');
          };
        }
        const value = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  });
  await expect(AccountStore.open(host.dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  expect(failed).toBe(1);
  expect(directoryOpens).toBe(0);
  spy.mockRestore();
  expect(
    (await AccountStore.open(host.dir)).getMaintenanceOperation('alice', operationId)?.status,
  ).toBe('cancelled');
});

it('rejects writes queued behind a durability failure without running them', async () => {
  const host = await makeHost();
  const account = await host.plane.add(addInput('alice'));
  const operationId = randomUUID();
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const path = join(host.dir, 'accounts.json');
  let reachedSync = () => {};
  const reached = new Promise<void>((resolve) => {
    reachedSync = resolve;
  });
  let resumeSync = () => {};
  const resume = new Promise<void>((resolve) => {
    resumeSync = resolve;
  });
  let attempts = 0;
  const spy = vi.spyOn(filePromises, 'open').mockImplementation(async (file, flags, mode) => {
    const handle = await actual.open(file, flags, mode);
    if (typeof file !== 'string' || !file.startsWith(`${path}.`)) return handle;
    attempts += 1;
    return new Proxy(handle, {
      get(target, name) {
        if (name === 'sync') {
          return async () => {
            reachedSync();
            await resume;
            throw new Error('injected queued write failure');
          };
        }
        const value = Reflect.get(target, name, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  });
  const first = host.store.putMaintenanceOperation({
    accountId: 'alice',
    operationId,
    accountCreatedAt: account.createdAt,
    expectedRevision: null,
    containerId: 'a'.repeat(64),
    processGeneration: randomUUID(),
    status: 'cancelled',
    createdAt: account.createdAt,
    updatedAt: account.createdAt,
  });
  await reached;
  const second = host.store.remove('alice');
  const outcomes = Promise.allSettled([first, second]);
  resumeSync();
  expect(await outcomes).toEqual([
    expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'store-corrupt' }),
    }),
    expect.objectContaining({
      status: 'rejected',
      reason: expect.objectContaining({ code: 'store-corrupt' }),
    }),
  ]);
  expect(attempts).toBe(1);
  spy.mockRestore();
  const reopened = await AccountStore.open(host.dir);
  expect(reopened.get('alice')?.createdAt).toBe(account.createdAt);
  expect(reopened.getMaintenanceOperation('alice', operationId)).toBeUndefined();
});
