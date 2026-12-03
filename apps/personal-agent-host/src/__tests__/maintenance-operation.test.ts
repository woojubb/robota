import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStore } from '../accounts/store.js';
import { addInput, cleanTempDirs, makeHost } from './harness.js';

afterEach(cleanTempDirs);
const ID = 'alice';
const CONTAINER_ID = 'a'.repeat(64);

async function fixture() {
  const host = await makeHost();
  const account = await host.plane.add(addInput(ID));
  const operationId = randomUUID();
  const provider = {
    model: 'new-fixture',
    expectedRevision: null,
    accountCreatedAt: account.createdAt,
  };
  await host.plane.prepareProviderOperation(ID, operationId, provider);
  const binding = {
    accountCreatedAt: account.createdAt,
    expectedRevision: null,
    containerId: CONTAINER_ID,
    processGeneration: randomUUID(),
  };
  const inspect = host.runtime.inspect.bind(host.runtime);
  vi.spyOn(host.runtime, 'inspect').mockImplementation(async (id) => ({
    ...(await inspect(id)),
    containerId: CONTAINER_ID,
  }));
  return { host, operationId, binding, provider };
}

describe('maintenance reservations', () => {
  it('upgrades only on a durable reservation, fences the provider and replays after restart', async () => {
    const { host, operationId, binding } = await fixture();
    expect(JSON.parse(await readFile(join(host.dir, 'accounts.json'), 'utf8')).version).toBe(4);
    const prepared = await host.plane.prepareMaintenanceOperation(ID, operationId, binding);
    expect(prepared.status).toBe('prepared');
    expect(JSON.parse(await readFile(join(host.dir, 'accounts.json'), 'utf8')).version).toBe(5);
    expect((await AccountStore.open(host.dir)).getMaintenanceOperation(ID, operationId)).toEqual(
      prepared,
    );
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
      code: 'busy',
    });
    await expect(host.plane.cancelProviderOperation(ID, operationId)).rejects.toMatchObject({
      code: 'busy',
    });
    await expect(host.plane.delete(ID, ID)).rejects.toMatchObject({ code: 'busy' });
    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime, proxy: host.proxy });
    await reopened.plane.recover();
    expect(await reopened.plane.getMaintenanceOperation(ID, operationId)).toEqual(prepared);
    expect(await reopened.plane.prepareMaintenanceOperation(ID, operationId, binding)).toEqual(
      prepared,
    );
    const cancelled = await reopened.plane.cancelMaintenanceOperation(ID, operationId, binding);
    expect(cancelled.status).toBe('cancelled');
    expect((await AccountStore.open(host.dir)).getMaintenanceOperation(ID, operationId)).toEqual(
      cancelled,
    );
    await expect(
      reopened.plane.executeProviderOperation(ID, operationId, {}),
    ).rejects.toMatchObject({ code: 'refused' });
    expect((await reopened.plane.cancelProviderOperation(ID, operationId)).status).toBe(
      'cancelled',
    );
  });

  it.each(['cancel', 'prepare'] as const)(
    'serializes %s winning a prepare/cancel race',
    async (first) => {
      const { host, operationId, binding } = await fixture();
      const prepare = () => host.plane.prepareMaintenanceOperation(ID, operationId, binding);
      const cancel = () => host.plane.cancelMaintenanceOperation(ID, operationId, binding);
      const [initial, cancelled] = await (first === 'cancel'
        ? Promise.all([cancel(), prepare()])
        : Promise.all([prepare(), cancel()]));
      expect(initial.status).toBe(first === 'cancel' ? 'cancelled' : 'prepared');
      expect(cancelled.status).toBe('cancelled');
      expect(await prepare()).toEqual(cancelled);
      await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
        code: 'refused',
      });
      expect((await host.runtime.inspect(ID)).state).toBe('running');
    },
  );

  it('rejects binding substitution and a different or replaced account generation', async () => {
    const { host, operationId, binding } = await fixture();
    await host.plane.prepareMaintenanceOperation(ID, operationId, binding);
    await expect(
      host.plane.cancelMaintenanceOperation(ID, operationId, {
        ...binding,
        processGeneration: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      host.plane.prepareMaintenanceOperation(ID, operationId, {
        ...binding,
        containerId: 'b'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(host.plane.getMaintenanceOperation('bob', operationId)).rejects.toMatchObject({
      code: 'not-found',
    });
    await host.plane.cancelMaintenanceOperation(ID, operationId, binding);
    await host.plane.cancelProviderOperation(ID, operationId);
    await host.plane.delete(ID, ID);
    const replacement = await host.plane.add(addInput(ID));
    expect(replacement.createdAt).not.toBe(binding.accountCreatedAt);
    await expect(host.plane.getMaintenanceOperation(ID, operationId)).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(
      host.plane.cancelMaintenanceOperation(ID, randomUUID(), binding),
    ).rejects.toMatchObject({ code: 'conflict' });
  });

  it('rejects malformed or stale container bindings before writing anything', async () => {
    const { host, operationId, binding } = await fixture();
    await expect(
      host.plane.prepareMaintenanceOperation(ID, operationId, { ...binding, containerId: 'bad' }),
    ).rejects.toMatchObject({ code: 'invalid-input' });
    await expect(
      host.plane.prepareMaintenanceOperation(ID, operationId, {
        ...binding,
        containerId: 'b'.repeat(64),
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(JSON.parse(await readFile(join(host.dir, 'accounts.json'), 'utf8')).version).toBe(4);
  });

  it('rejects unsupported persisted states instead of accepting an unverified seal', async () => {
    const { host, operationId, binding } = await fixture();
    await host.plane.prepareMaintenanceOperation(ID, operationId, binding);
    const path = join(host.dir, 'accounts.json');
    const file = JSON.parse(await readFile(path, 'utf8'));
    file.maintenanceOperations[0].status = 'sealed';
    await writeFile(path, JSON.stringify(file));
    await expect(AccountStore.open(host.dir)).rejects.toMatchObject({ code: 'store-corrupt' });
  });

  it('refuses other legacy change IDs after a tombstone but keeps terminal receipts and new accounts independent', async () => {
    const { host, operationId, binding } = await fixture();
    await host.plane.cancelMaintenanceOperation(ID, operationId, binding);
    const terminal = await host.plane.cancelProviderOperation(ID, operationId);
    expect(await host.plane.executeProviderOperation(ID, operationId, {})).toEqual(terminal);
    expect(await host.plane.cancelProviderOperation(ID, operationId)).toEqual(terminal);
    const anotherId = randomUUID();
    const another = await host.plane.prepareProviderOperation(ID, anotherId, {
      model: 'different',
      expectedRevision: null,
    });
    const stop = vi.spyOn(host.runtime, 'stop');
    await expect(host.plane.executeProviderOperation(ID, anotherId, {})).rejects.toMatchObject({
      code: 'refused',
    });
    await expect(
      host.store.putProviderOperation({ ...another, status: 'running' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await host.plane.cancelProviderOperation(ID, anotherId);
    await expect(
      host.plane.changeProvider(ID, {
        provider: { type: 'anthropic', model: 'different' },
        expectedRevision: null,
      }),
    ).rejects.toMatchObject({ code: 'refused' });
    expect(stop).not.toHaveBeenCalled();
    await host.plane.delete(ID, ID);
    const replacement = await host.plane.add(addInput(ID));
    expect(replacement.createdAt).not.toBe(binding.accountCreatedAt);
    const changed = await host.plane.changeProvider(ID, {
      provider: { type: 'anthropic', model: 'different' },
      expectedRevision: null,
    });
    expect(changed.provider.model).toBe('different');
    const freshId = randomUUID();
    await host.plane.prepareProviderOperation(ID, freshId, {
      model: 'another',
      expectedRevision: changed.providerRevision,
    });
    expect((await host.plane.executeProviderOperation(ID, freshId, {})).status).toBe('committed');
  });

  it('returns an earlier terminal provider receipt while another maintenance operation is prepared', async () => {
    const { host, operationId, binding } = await fixture();
    const terminal = await host.plane.cancelProviderOperation(ID, operationId);
    const active = randomUUID();
    await host.plane.prepareProviderOperation(ID, active, { model: 'new', expectedRevision: null });
    await host.plane.prepareMaintenanceOperation(ID, active, binding);
    expect(await host.plane.executeProviderOperation(ID, operationId, {})).toEqual(terminal);
    expect(await host.plane.cancelProviderOperation(ID, operationId)).toEqual(terminal);
    expect(await host.plane.getProviderOperation(ID, operationId)).toEqual(terminal);
    await host.plane.cancelMaintenanceOperation(ID, active, binding);
    await host.plane.cancelProviderOperation(ID, active);
  });

  it('retains a pre-prepare tombstone and prevents late provider execution', async () => {
    const host = await makeHost();
    const account = await host.plane.add(addInput(ID));
    const operationId = randomUUID();
    const binding = {
      accountCreatedAt: account.createdAt,
      expectedRevision: null,
      containerId: CONTAINER_ID,
      processGeneration: randomUUID(),
    };
    const cancelled = await host.plane.cancelMaintenanceOperation(ID, operationId, binding);
    expect(cancelled.status).toBe('cancelled');
    await host.plane.prepareProviderOperation(ID, operationId, {
      model: 'new',
      expectedRevision: null,
    });
    expect(await host.plane.prepareMaintenanceOperation(ID, operationId, binding)).toEqual(
      cancelled,
    );
    await expect(host.plane.executeProviderOperation(ID, operationId, {})).rejects.toMatchObject({
      code: 'refused',
    });
    expect((await host.runtime.inspect(ID)).state).toBe('running');
  });

  it('keeps a reservation after the writing host is killed before responding', async () => {
    const { host, operationId, binding } = await fixture();
    const operation = {
      accountId: ID,
      operationId,
      ...binding,
      status: 'prepared',
      createdAt: '2026-01-01T00:00:00.001Z',
      updatedAt: '2026-01-01T00:00:00.001Z',
    };
    const code = `import { AccountStore } from './apps/personal-agent-host/src/accounts/store.ts';
      const store = await AccountStore.open(process.env.PAH_TEST_DIR);
      await store.putMaintenanceOperation(JSON.parse(process.env.PAH_TEST_OP));
      process.stdout.write('committed\\n');
      setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], {
      cwd: new URL('../..', import.meta.url).pathname + '/../..',
      env: { ...process.env, PAH_TEST_DIR: host.dir, PAH_TEST_OP: JSON.stringify(operation) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        let output = '';
        let errorOutput = '';
        const deadline = setTimeout(
          () => reject(new Error('writer did not commit in time')),
          4_000,
        );
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString('utf8');
          if (output.includes('committed\n')) {
            clearTimeout(deadline);
            resolve();
          }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          errorOutput += chunk.toString('utf8');
        });
        child.once('error', (error) => {
          clearTimeout(deadline);
          reject(error);
        });
        child.once('exit', (code) => {
          clearTimeout(deadline);
          reject(new Error(`writer exited before commit (${code}): ${errorOutput}`));
        });
      });
      child.kill('SIGKILL');
      await new Promise<void>((resolve) => child.once('exit', () => resolve()));
      expect((await AccountStore.open(host.dir)).getMaintenanceOperation(ID, operationId)).toEqual(
        operation,
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
        child.kill('SIGKILL');
        await exited;
      }
    }
  });
});
