/**
 * A host that has stopped admitting work checkpoints every live session durably before it stops,
 * and trusts the result only if every session confirmed it.
 *
 * Also what makes the stop meaningful: the admission the runtime is given reaches every session it
 * builds, a recipe-built session and a pooled one included.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import {
  createTestInteractiveSession,
  withHoldReadClaim,
} from '@robota-sdk/agent-interface/session/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNodeHostSessionStore } from '../../interactive/node-session-stores.js';
import { createActivityGate } from '../../interactive/__tests__/helpers/activity-gate.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { buildRuntimeSession, startRuntimeHost } from '../runtime-host.js';
import { createAgentRuntime } from '../session-runtime.js';
import { SessionPool } from '../session-pool.js';

import type {
  IInteractiveSession,
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  ISessionSaveOptions,
} from '@robota-sdk/agent-interface/session';
import type { InteractiveSession } from '../../interactive/interactive-session.js';

const testHost = createTestFrameworkHost();
const directories: string[] = [];
const sessions: InteractiveSession[] = [];

async function scratch(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'session-checkpoint-'));
  directories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown().catch(() => undefined)));
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function memoryStore(
  durable?: (record: IInteractiveSessionRecord, options?: ISessionSaveOptions) => unknown,
) {
  const records = new Map<string, IInteractiveSessionRecord>();
  const save = vi.fn((record: IInteractiveSessionRecord) => {
    records.set(record.id, structuredClone(record));
  });
  const saveDurable = vi.fn((record: IInteractiveSessionRecord, options?: ISessionSaveOptions) => {
    const result = durable?.(record, options);
    records.set(record.id, structuredClone(record));
    return result as void;
  });
  const store = withHoldReadClaim<
    Pick<IInteractiveSessionStore, 'load' | 'save' | 'list' | 'delete'> &
      Partial<Pick<IInteractiveSessionStore, 'saveDurable'>>
  >({
    load: (id) => {
      const record = records.get(id);
      return record === undefined ? { status: 'missing' } : { status: 'valid', record };
    },
    save,
    ...(durable === undefined ? {} : { saveDurable }),
    list: () => [],
    delete: (id) => {
      records.delete(id);
    },
  });
  return { store, save, saveDurable, records };
}

async function idleSession(
  store: IInteractiveSessionStore | undefined,
  answer = 'the saved answer',
): Promise<InteractiveSession> {
  const cwd = await scratch();
  const runtime = createAgentRuntime({
    host: testHost,
    cwd,
    provider: createScriptedProvider([{ text: answer }]).provider,
    sessionStore: store,
  });
  const session = runtime.createSession({ model: 'test-model', bare: true });
  sessions.push(session);
  await (
    await session.submit('Record this answer.')
  ).completed;
  return session;
}

describe('InteractiveSession.checkpointDurable', () => {
  it('saves the claimed record through the store flush, not an ordinary save', async () => {
    const { store, save, saveDurable } = memoryStore(() => undefined);
    const session = await idleSession(store);
    await vi.waitFor(() => expect(session.isExecuting()).toBe(false));
    save.mockClear();

    session.checkpointDurable();

    expect(save).not.toHaveBeenCalled();
    expect(saveDurable).toHaveBeenCalledOnce();
    expect(saveDurable.mock.calls[0]?.[0]).toMatchObject({
      messages: expect.arrayContaining([expect.objectContaining({ content: 'the saved answer' })]),
    });
    expect(saveDurable.mock.calls[0]?.[1]).toMatchObject({ claim: expect.any(Object) });
  });

  it('throws, and writes nothing, when the store cannot confirm a durable save', async () => {
    const { store, save } = memoryStore();
    const session = await idleSession(store);
    save.mockClear();

    expect(() => session.checkpointDurable()).toThrow(/cannot confirm a durable save/i);
    expect(save).not.toHaveBeenCalled();
  });

  it('throws for a session that persists nothing', async () => {
    const session = await idleSession(undefined);
    expect(() => session.checkpointDurable()).toThrow(/session store is required/i);
  });

  it.each([
    [
      'a flush the store reports as failed',
      () => {
        throw new Error('flush was not confirmed');
      },
      /flush was not confirmed/,
    ],
    ['a store that answers asynchronously', () => Promise.resolve(), /acknowledge synchronously/i],
  ])('throws for %s', async (_name, durable, message) => {
    const { store } = memoryStore(durable);
    const session = await idleSession(store);
    expect(() => session.checkpointDurable()).toThrow(message);
  });

  it('refuses while a turn runs, input is queued or a background agent job works', async () => {
    const { store, saveDurable } = memoryStore(() => undefined);
    const running = createScriptedProvider([{ text: 'first' }]).provider;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const cwd = await scratch();
    const session = createAgentRuntime({
      host: testHost,
      cwd,
      provider: {
        ...running,
        async chat(...args) {
          await held;
          return running.chat(...args);
        },
      },
      sessionStore: store,
    }).createSession({ model: 'test-model', bare: true });
    sessions.push(session);
    try {
      const turn = session.submit('hold this turn open');
      await vi.waitFor(() => expect(session.isExecuting()).toBe(true));
      expect(() => session.checkpointDurable()).toThrow(/still working/i);
      release();
      await (
        await turn
      ).completed;
      await vi.waitFor(() => expect(session.isExecuting()).toBe(false));

      const tasks = vi.spyOn(session, 'listBackgroundTasks');
      tasks.mockReturnValue([{ kind: 'agent', status: 'running' } as never]);
      expect(() => session.checkpointDurable()).toThrow(/still working/i);
      // Work that is not a model asking something does not make a record unfit to checkpoint.
      tasks.mockReturnValue([
        { kind: 'scheduled', status: 'sleeping' } as never,
        { kind: 'process', status: 'running' } as never,
        { kind: 'agent', status: 'completed' } as never,
      ]);
      expect(saveDurable).not.toHaveBeenCalled();
      session.checkpointDurable();
      expect(saveDurable).toHaveBeenCalledOnce();
    } finally {
      release();
    }
  });

  // A directory cannot be flushed on Windows, so the real file store has no durable save there.
  it.skipIf(process.platform === 'win32')(
    'writes the record to disk through the real file store, flush included',
    async () => {
      const baseDir = join(await scratch(), 'sessions');
      const store = createNodeHostSessionStore(baseDir, { sealing: 'plain' });
      const saveDurable = vi.spyOn(store, 'saveDurable');
      const session = await idleSession(store);
      await vi.waitFor(() => expect(session.isExecuting()).toBe(false));

      session.checkpointDurable();

      expect(saveDurable).toHaveBeenCalledOnce();
      const id = session.getSession().getSessionId();
      expect(await readFile(join(baseDir, `${id}.json`), 'utf8')).toContain('the saved answer');
    },
  );
});

function checkpointable(id: string, checkpointDurable: () => void = () => undefined) {
  const session = createTestInteractiveSession({
    getSession: () => ({ getSessionId: () => id }),
    shutdown: vi.fn(async () => undefined),
  });
  return Object.assign(session, {
    id,
    checkpointDurable: vi.fn(checkpointDurable),
    whenInitialized: () => Promise.resolve(),
  });
}

describe('SessionPool.checkpointAll', () => {
  function pool(...extra: Array<ReturnType<typeof checkpointable>>) {
    const primary = checkpointable('primary');
    const rest = [...extra];
    const live = new SessionPool<ReturnType<typeof checkpointable>>({
      primary,
      build: (id) => rest.shift() ?? checkpointable(id ?? 'fresh'),
      isBusy: () => false,
    });
    return { live, primary };
  }

  it('checkpoints the primary and every other live session once', async () => {
    const other = checkpointable('other');
    const { live, primary } = pool(other);
    (await live.acquire('other')).cancel();

    live.checkpointAll();

    expect(primary.checkpointDurable).toHaveBeenCalledOnce();
    expect(other.checkpointDurable).toHaveBeenCalledOnce();
  });

  it('tries every session, then throws every failure', async () => {
    const failing = checkpointable('failing', () => {
      throw new Error('this one was not confirmed');
    });
    const healthy = checkpointable('healthy');
    const { live, primary } = pool(failing, healthy);
    (await live.acquire('failing')).cancel();
    (await live.acquire('healthy')).cancel();

    let thrown: unknown;
    try {
      live.checkpointAll();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AggregateError);
    expect((thrown as AggregateError).errors).toEqual([
      expect.objectContaining({ message: 'this one was not confirmed' }),
    ]);
    expect(primary.checkpointDurable).toHaveBeenCalledOnce();
    expect(healthy.checkpointDurable).toHaveBeenCalledOnce();
  });

  it('throws for a session that cannot checkpoint at all', () => {
    const primary = createTestInteractiveSession({
      getSession: () => ({ getSessionId: () => 'primary' }),
    });
    const live = new SessionPool<IInteractiveSession>({
      primary,
      build: () => primary,
      isBusy: () => false,
    });
    expect(() => live.checkpointAll()).toThrow(AggregateError);
  });

  it('throws while a session is still starting, and after the pool has stopped', async () => {
    const starting = checkpointable('starting');
    let ready!: () => void;
    starting.whenInitialized = () =>
      new Promise<void>((resolve) => {
        ready = resolve;
      });
    const { live, primary } = pool(starting);
    const acquiring = live.acquire('starting');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(() => live.checkpointAll()).toThrow(/changing/i);
    expect(primary.checkpointDurable).not.toHaveBeenCalled();
    ready();
    (await acquiring).cancel();
    live.checkpointAll();

    await live.shutdownAll();
    expect(() => live.checkpointAll()).toThrow(/changing/i);
  });
});

describe('the admission a runtime is given', () => {
  const PAUSED = /paused for maintenance/i;

  it('reaches sessions built from its recipe and sessions its pool builds', async () => {
    const gate = createActivityGate();
    const cwd = await scratch();
    const runtime = createAgentRuntime({
      host: testHost,
      cwd,
      provider: createScriptedProvider([{ text: 'unused' }]).provider,
      sessionActivity: gate,
    });
    expect(runtime.sessionRecipe({ model: 'test-model', bare: true })).toMatchObject({
      sessionActivity: gate,
    });

    const direct = runtime.createSession({ model: 'test-model', bare: true });
    const recipeBuilt = buildRuntimeSession(
      runtime.sessionRecipe({ model: 'test-model', bare: true }),
    );
    const host = await startRuntimeHost({
      session: runtime.sessionRecipe({ model: 'test-model', bare: true }),
      pool: {},
    });
    sessions.push(direct, recipeBuilt);
    try {
      const lease = await host.pool!.acquire();
      gate.close();
      for (const session of [direct, recipeBuilt, lease.session]) {
        await expect(session.submit('refused')).rejects.toThrow(PAUSED);
      }
      lease.cancel();
      expect(gate.entered).toBe(0);
    } finally {
      await host.shutdown();
    }
  });
});
