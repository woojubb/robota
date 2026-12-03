import { randomUUID } from 'node:crypto';
import * as filePromises from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { AccountStore } from '../accounts/store.js';
import * as filesystem from '../fs-util.js';
import { addInput, cleanTempDirs, makeHost } from './harness.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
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
