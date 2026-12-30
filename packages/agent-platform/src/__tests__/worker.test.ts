import { describe, expect, it, vi } from 'vitest';

import { DomainError } from '../kernel/errors.js';
import { readJson } from '../adapters/http/body.js';

import {
  ExecutionError,
  ExecutorBusyError,
  reportDispatchFailure,
  type ICapabilityExecutor,
} from '../application/ports.js';
import { HttpDispatcher } from '../adapters/dispatch/http.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { RunWorker } from '../application/run-worker.js';
import { createExecutorEndpoint } from '../adapters/transport/executor-endpoint.js';
import { EXECUTOR_DISPATCH_PATH } from '../contracts/internal.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import { holdTimers } from './timers.js';

const DAY = '2026-12-06';
const clock = () => new Date(`${DAY}T10:00:00.000Z`);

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
          // The run is settled elsewhere while this executor is still running.
          void ledger
            .get(project.id, ref.runId)
            .then((run) => ledger.settle(ref, run?.lease?.owner ?? '', { status: 'failed' }));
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
      spending: ledger.spending.bind(ledger),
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
    const ledger = new Ledger(storage, { clock });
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
      spending: ledger.spending.bind(ledger),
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

  /** One Hangul syllable: one character, three bytes once written as UTF-8. */
  const HANGUL = '\uAC00';

  /** A worker over a fresh ledger whose execution face can be wrapped, for one run of `c@1`. */
  async function harness(runId: string) {
    const storage = new MemoryStorage();
    const ledger = new Ledger(storage);
    const project = await new Directory(storage).createProject('w');
    const ref = { projectId: project.id, runId };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    const face = {
      claim: ledger.claim.bind(ledger),
      heartbeat: ledger.heartbeat.bind(ledger),
      spending: ledger.spending.bind(ledger),
      progress: ledger.progress.bind(ledger),
      connection: ledger.connection.bind(ledger),
      flagConnection: ledger.flagConnection.bind(ledger),
      claimConnectionRenewal: ledger.claimConnectionRenewal.bind(ledger),
      saveConnectionSecrets: ledger.saveConnectionSecrets.bind(ledger),
      settle: ledger.settle.bind(ledger),
    };
    const run = (executor: ICapabilityExecutor, execution = face) =>
      new RunWorker(execution, [executor], {
        owner: 'w',
        leaseMs: 45_000,
        heartbeatMs: 1_000,
        settleRetryDelaysMs: [1],
      }).runOnce(ref);
    return { ledger, project, ref, face, run };
  }

  it('measures what it stores in bytes, so text of several bytes per character fails with a reason', async () => {
    const { ledger, project, ref, run } = await harness('run-hangulstate');
    // 200K Hangul characters: inside a character bound of 256K, about 600 KB once written.
    await run({
      capability: 'c@1',
      isAvailable: () => true,
      execute: async () => ({
        result: HANGUL.repeat(200 * 1024),
        usage: { units: 9, detail: {}, status: 'reported' },
      }),
    });
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      error: { message: 'The run reported an outcome that could not be recorded' },
      usage: { units: 9 },
    });
  });

  it('fails a run asking for an answer with a state of several bytes per character past its bound', async () => {
    const { ledger, project, ref, run } = await harness('run-hangulwait');
    // 200K Hangul characters of state: about 600 KB, past the state bound of 512 KiB.
    await run({
      capability: 'c@1',
      isAvailable: () => true,
      execute: async () => ({
        action: { ask: 'tool' },
        state: HANGUL.repeat(200 * 1024),
        usage: { units: 6, detail: {}, status: 'reported' },
      }),
    });
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      error: { message: 'The run reported an outcome that could not be recorded' },
      usage: { units: 6 },
    });
  });

  it('records a run whose outcome the link to the ledger refuses as too large as failed', async () => {
    const { ledger, project, ref, face, run } = await harness('run-toolargelink');
    let refused = 0;
    await run(
      {
        capability: 'c@1',
        isAvailable: () => true,
        execute: async () => ({
          result: 'big',
          usage: { units: 4, detail: {}, status: 'reported' },
        }),
      },
      {
        ...face,
        // A data host behind a body cap answers before the ledger sees the outcome.
        settle: async (...args: Parameters<Ledger['settle']>) => {
          if (args[2].status === 'succeeded') {
            refused += 1;
            throw new DomainError('payload_too_large', 'Request body too large');
          }
          return face.settle(...args);
        },
      },
    );
    expect(refused).toBe(1);
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      usage: { units: 4, status: 'reported' },
    });
  });

  it('fails a run whose steps the ledger refuses, instead of finishing without them', async () => {
    const { ledger, project, ref, run } = await harness('run-toomanysteps');
    await run({
      capability: 'c@1',
      isAvailable: () => true,
      execute: async (_request, signal, context) => {
        // Each step fits, but together they pass the bound on a run's steps.
        for (let i = 0; i < 200 && !signal.aborted; i += 1)
          await context.report([{ text: 'x'.repeat(30 * 1024) }]);
        return { result: 'done', usage: { units: 3, detail: {}, status: 'reported' } };
      },
    });
    const finished = await ledger.get(project.id, ref.runId);
    expect(finished).toMatchObject({
      status: 'failed',
      error: { message: 'The run reported more steps, or larger ones, than a run may record' },
      usage: { units: 3 },
    });
    expect(finished?.steps?.length).toBeLessThan(200);
  });

  it('measures a request body in bytes', async () => {
    const body = JSON.stringify({ text: HANGUL.repeat(100) });
    // 100 characters of Hangul are about 300 bytes.
    await expect(
      readJson(new Request('http://x/', { method: 'POST', body }), 200),
    ).rejects.toMatchObject({ code: 'payload_too_large' });
    await expect(
      readJson(new Request('http://x/', { method: 'POST', body }), 400),
    ).resolves.toMatchObject({ text: HANGUL.repeat(100) });
  });

  it('drains: refuses a new dispatch before claiming it, and resolves once the runs it took settle', async () => {
    const token = 'dispatch-token-0123456789';
    const ran: string[] = [];
    let release: () => void = () => undefined;
    const worker = {
      runOnce: async (ref: { runId: string }) => {
        ran.push(ref.runId);
        await new Promise<void>((resolve) => (release = resolve));
      },
    } as unknown as RunWorker;
    const endpoint = createExecutorEndpoint({ worker, tokens: [token] });
    const dispatch = (runId: string) =>
      endpoint.fetch(
        new Request(`http://executor.internal${EXECUTOR_DISPATCH_PATH}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({ projectId: 'p_drain001', runId }),
        }),
      );
    expect((await dispatch('run-taken001')).status).toBe(202);
    const order: string[] = [];
    const draining = endpoint.drain().then(() => order.push('drained'));
    // A run dispatched while draining is never claimed here, so it stays queued for another executor.
    expect((await dispatch('run-refused1')).status).toBe(503);
    expect(ran).toEqual(['run-taken001']);
    expect((await endpoint.fetch(new Request('http://executor.internal/healthz'))).status).toBe(
      503,
    );
    order.push('the run ends');
    release();
    await draining;
    expect(order).toEqual(['the run ends', 'drained']);
  });

  it('stops a segment past its time limit and fails the run saying so, even if the capability ignores the abort', async () => {
    holdTimers();
    const storage = new MemoryStorage();
    const ledger = new Ledger(storage);
    const project = await new Directory(storage).createProject('w');
    const ref = { projectId: project.id, runId: 'run-deadline' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    let enter!: (signal: AbortSignal) => void;
    const entered = new Promise<AbortSignal>((resolve) => (enter = resolve));
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      // Never settles, whatever its signal says.
      execute: (_request, signal) => new Promise(() => enter(signal)),
    };
    const worker = new RunWorker(ledger, [executor], {
      owner: 'w',
      leaseMs: 45_000,
      heartbeatMs: 1_000,
      segmentTimeoutMs: 20,
    });
    const working = worker.runOnce(ref);
    const signal = await entered;
    // Past its limit it is asked to stop, and given a while to do so.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(signal.aborted).toBe(true);
    expect((await ledger.get(project.id, ref.runId))?.status).toBe('running');
    await vi.runAllTimersAsync();
    await working;
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      error: {
        code: 'failed',
        message: 'The run took longer than one segment may run, and was stopped',
      },
    });
  });

  it('keeps the usage a capability reports when it stops at the time limit', async () => {
    const storage = new MemoryStorage();
    const ledger = new Ledger(storage);
    const project = await new Directory(storage).createProject('w');
    const ref = { projectId: project.id, runId: 'run-deadline2' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: (_request, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () =>
            reject(
              new ExecutionError('cancelled', 'stopped', {
                usage: { units: 8, detail: {}, status: 'reported' },
              }),
            ),
          ),
        ),
    };
    await new RunWorker(ledger, [executor], {
      owner: 'w',
      leaseMs: 45_000,
      heartbeatMs: 1_000,
      segmentTimeoutMs: 20,
    }).runOnce(ref);
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({
      status: 'failed',
      error: { message: 'The run took longer than one segment may run, and was stopped' },
      usage: { units: 8, status: 'reported' },
    });
  });

  it('treats an executor that cannot take a run now as backpressure, not as a failure to report', async () => {
    const answering = (status: number) =>
      new HttpDispatcher(
        'http://executor.internal/',
        'token',
        async () => new Response(null, { status }),
      );
    const ref = { projectId: 'p_busy0001', runId: 'run-busy0001' };
    await expect(answering(503).dispatch(ref)).rejects.toBeInstanceOf(ExecutorBusyError);
    await expect(answering(500).dispatch(ref)).rejects.not.toBeInstanceOf(ExecutorBusyError);
    const reported: string[] = [];
    const report = (_error: unknown, context: string) => void reported.push(context);
    reportDispatchFailure(report, new ExecutorBusyError());
    reportDispatchFailure(report, new Error('connection refused'));
    expect(reported).toEqual(['dispatch']);
  });

  it('stops quietly when the rows of its run vanish from the store, recreating nothing', async () => {
    const storage = new MemoryStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage, { clock });
    const project = await directory.createProject('doomed');
    const ref = { projectId: project.id, runId: 'run-doomed-01' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async (_request, signal, context) => {
        enter();
        // A heartbeat finds the run gone and stops the executor.
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        // Everything the executor may still call finds no run, and answers as for a run it lost.
        expect(await context.report(['step'])).toBe(false);
        expect(await context.connection('svc')).toBeUndefined();
        expect(await context.claimConnectionRenewal('svc', 1_000)).toBe(false);
        return { result: 'late', usage: { units: 9, detail: {}, status: 'reported' } };
      },
    };
    const worker = new RunWorker(ledger, [executor], {
      owner: 'worker-1',
      leaseMs: 45_000,
      heartbeatMs: 10,
    });
    const working = worker.runOnce(ref);
    await entered;
    // Not a deletion the directory allows (it refuses while a run works): the rows are just gone.
    await storage.transaction((tx) => tx.deleteProject(project.id));
    await expect(working).resolves.toBeUndefined();
    // Node reports an unhandled rejection before the next turn of its loop.
    await new Promise((resolve) => setImmediate(resolve));
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(await ledger.get(project.id, ref.runId)).toBeUndefined();
    expect(await storage.transaction((tx) => tx.listDay(project.id, DAY))).toEqual({});
    expect(await ledger.heartbeat(ref, 'worker-1', 45_000)).toBeUndefined();
    expect(await ledger.settle(ref, 'worker-1', { status: 'succeeded' })).toBeUndefined();
  });

  it('leaves alone a run that took the id of a deleted one it still works on', async () => {
    let now = new Date('2026-12-06T10:00:00.000Z');
    const storage = new MemoryStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage, { clock: () => now });
    const { id: projectId } = await directory.createProject('w');
    const ref = { projectId, runId: 'run-sameid-01' };
    const ends: (() => void)[] = [];
    let begin = (): void => undefined;
    const executor: ICapabilityExecutor<{ say: string }> = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async ({ say }) => {
        await new Promise<void>((resolve) => {
          ends.push(resolve);
          begin();
        });
        return { result: say, usage: { units: 1, detail: {}, status: 'reported' } };
      },
    };
    // No heartbeat tells it that the first run is gone, as when the data host is out of reach.
    const worker = new RunWorker(ledger, [executor], {
      owner: 'worker-1',
      leaseMs: 45_000,
      heartbeatMs: 3_600_000,
    });
    /** Submits and dispatches a run; resolves once its segment works, to the end of that. */
    const start = async (say: string) => {
      const begun = new Promise<void>((resolve) => (begin = resolve));
      await ledger.admit({ ...ref, capability: 'c@1', request: { say }, requestDigest: say });
      const ended = worker.runOnce(ref);
      await begun;
      return { ended };
    };
    const first = await start('first');
    await ledger.discard(projectId, ref.runId);
    now = new Date('2026-12-06T10:05:00.000Z');
    await ledger.recover(10);
    const second = await start('second');
    ends[0]?.();
    await first.ended;
    expect(await ledger.get(projectId, ref.runId)).toMatchObject({ status: 'running' });
    ends[1]?.();
    await second.ended;
    expect(await ledger.get(projectId, ref.runId)).toMatchObject({
      status: 'succeeded',
      result: 'second',
    });
  });

  it('refuses to delete a project while its run works, and meters the run before deleting', async () => {
    const storage = new MemoryStorage();
    const directory = new Directory(storage);
    const ledger = new Ledger(storage, { clock });
    const owner = 'a_owner0000000000';
    const project = await directory.createProject('busy', undefined, owner);
    const ref = { projectId: project.id, runId: 'run-busy-0001' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const executor: ICapabilityExecutor = {
      capability: 'c@1',
      isAvailable: () => true,
      execute: async () => {
        enter();
        await released;
        return { result: 'done', usage: { units: 9, detail: {}, status: 'reported' } };
      },
    };
    const worker = new RunWorker(ledger, [executor], {
      owner: 'worker-1',
      leaseMs: 45_000,
      heartbeatMs: 10,
    });
    const working = worker.runOnce(ref);
    await entered;
    await expect(directory.removeProject(project.id)).rejects.toMatchObject({
      code: 'run_conflict',
      message: 'Cancel or finish active and reserved runs before deleting',
    });
    release();
    await working;
    expect(await ledger.get(project.id, ref.runId)).toMatchObject({ status: 'succeeded' });
    expect(await storage.transaction((tx) => tx.sumOwnedDay(DAY, 'c@1'))).toBe(9);
    await directory.removeProject(project.id);
    expect(await storage.transaction((tx) => tx.sumOwnedDay(DAY, 'c@1'))).toBe(9);
  });
});
