import { describe, expect, it } from 'vitest';

import type { ICapabilityExecutor } from '../application/ports.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { RunWorker } from '../application/run-worker.js';
import { MemoryStorage } from '../adapters/storage/memory.js';

describe('run worker', () => {
  it('abandons a run whose lease it lost, without settling it', async () => {
    const storage = new MemoryStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage);
    const project = await directory.createProject('w');
    const ref = { projectId: project.id, runId: 'run-lostlease1' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });

    let aborted = false;
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: (_request, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('stopped'));
          });
          // Another owner takes over the lease while this executor is still running.
          void ledger.settle(ref, 'worker-1', { status: 'failed' });
        }),
    };
    // A heartbeat that finds the run no longer ours (settled elsewhere) must stop the executor.
    const worker = new RunWorker(ledger, [executor], {
      owner: 'worker-1',
      leaseMs: 45_000,
      heartbeatMs: 20,
    });
    await worker.runOnce(ref);
    expect(aborted).toBe(true);
    const run = await ledger.get(project.id, ref.runId);
    expect(run?.status).toBe('failed');
    expect(run?.error).toBeUndefined();
  });

  it('fails a run whose capability no executor serves', async () => {
    const storage = new MemoryStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage);
    const project = await directory.createProject('w');
    const ref = { projectId: project.id, runId: 'run-noexecutor' };
    await ledger.admit({ ...ref, capability: 'other@1', request: {}, requestDigest: 'd' });
    await new RunWorker(ledger, [], { owner: 'w', leaseMs: 45_000, heartbeatMs: 1_000 }).runOnce(
      ref,
    );
    expect((await ledger.get(project.id, ref.runId))?.error?.code).toBe('unavailable');
  });

  it('keeps a success when recording it fails once in transit', async () => {
    const storage = new MemoryStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage);
    const project = await directory.createProject('w');
    const ref = { projectId: project.id, runId: 'run-flakydata' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    let failures = 1;
    const flaky = {
      claim: ledger.claim.bind(ledger),
      heartbeat: ledger.heartbeat.bind(ledger),
      progress: ledger.progress.bind(ledger),
      connection: ledger.connection.bind(ledger),
      flagConnection: ledger.flagConnection.bind(ledger),
      claimConnectionRenewal: ledger.claimConnectionRenewal.bind(ledger),
      saveConnectionSecrets: ledger.saveConnectionSecrets.bind(ledger),
      settle: async (...args: Parameters<Ledger['settle']>) => {
        if (failures-- > 0) throw new Error('data host unavailable');
        return ledger.settle(...args);
      },
    };
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async () => ({ result: 'ok', usage: { units: 50, detail: {}, status: 'reported' } }),
    };
    await new RunWorker(flaky, [executor], {
      owner: 'w',
      leaseMs: 45_000,
      heartbeatMs: 1_000,
      settleRetryDelaysMs: [1],
    }).runOnce(ref);
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'succeeded',
      result: 'ok',
      usage: { units: 50 },
    });
  });

  it('keeps the reported usage of an outcome too large to store', async () => {
    const storage = new MemoryStorage();
    const ledger = new Ledger(storage);
    const project = await new Directory(storage).createProject('w');
    const ref = { projectId: project.id, runId: 'run-toolarge' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async () => ({
        result: 'x'.repeat(300 * 1024),
        usage: { units: 70, detail: {}, status: 'reported' },
      }),
    };
    await new RunWorker(ledger, [executor], {
      owner: 'w',
      leaseMs: 45_000,
      heartbeatMs: 1_000,
      settleRetryDelaysMs: [1],
    }).runOnce(ref);
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      usage: { units: 70, status: 'reported' },
    });
    expect((await ledger.usage(project.id)).capabilities['c@1']?.units).toBe(70);
  });

  it('records a run whose reported outcome the ledger refuses as failed, without retrying', async () => {
    const storage = new MemoryStorage();
    const ledger = new Ledger(storage);
    const project = await new Directory(storage).createProject('w');
    const ref = { projectId: project.id, runId: 'run-badusage' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    let settles = 0;
    const counting = {
      claim: ledger.claim.bind(ledger),
      heartbeat: ledger.heartbeat.bind(ledger),
      progress: ledger.progress.bind(ledger),
      connection: ledger.connection.bind(ledger),
      flagConnection: ledger.flagConnection.bind(ledger),
      claimConnectionRenewal: ledger.claimConnectionRenewal.bind(ledger),
      saveConnectionSecrets: ledger.saveConnectionSecrets.bind(ledger),
      settle: (...args: Parameters<Ledger['settle']>) => ((settles += 1), ledger.settle(...args)),
    };
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async () => ({ result: 'ok', usage: { units: -5, detail: {}, status: 'reported' } }),
    };
    await new RunWorker(counting, [executor], {
      owner: 'w',
      leaseMs: 45_000,
      heartbeatMs: 1_000,
      settleRetryDelaysMs: [1, 1, 1],
    }).runOnce(ref);
    expect(settles).toBe(2);
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      usage: { status: 'unknown' },
    });
  });
});
