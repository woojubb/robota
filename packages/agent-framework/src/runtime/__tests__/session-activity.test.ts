import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { expect, it, vi } from 'vitest';

import { buildRuntimeSession, createAgentRuntime } from '../../index.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  ISessionSaveOptions,
} from '@robota-sdk/agent-interface/session';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it('shares admission with recipe-built sessions and holds queued turns through the actual projection save', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'session-activity-'));
  const firstStarted = deferred();
  const sendFirst = deferred();
  const secondStarted = deferred();
  const sendSecond = deferred();
  const scripted = createScriptedProvider([{ text: 'first answer' }, { text: 'second answer' }]);
  let starts = 0;
  let active = 0;
  let frozen = true;
  let checkpointing = false;
  const activeDuringSecondRecordSave: number[] = [];
  const records = new Map<string, IInteractiveSessionRecord>();
  const runtime = createAgentRuntime({
    host: createTestFrameworkHost(),
    cwd,
    provider: {
      ...scripted.provider,
      async chat(...args) {
        starts += 1;
        if (starts === 1) {
          firstStarted.resolve();
          await sendFirst.promise;
        } else if (starts === 2) {
          secondStarted.resolve();
          await sendSecond.promise;
        }
        return scripted.provider.chat(...args);
      },
    },
    sessionStore: withHoldReadClaim<
      Pick<IInteractiveSessionStore, 'load' | 'save' | 'list' | 'delete'>
    >({
      load(id) {
        const record = records.get(id);
        return record === undefined ? { status: 'missing' } : { status: 'valid', record };
      },
      save(record) {
        if (record.messages.some((message) => message.content === 'second answer')) {
          activeDuringSecondRecordSave.push(active);
        }
        records.set(record.id, structuredClone(record));
      },
      list: () => [],
      delete: (id) => {
        records.delete(id);
      },
    }),
    sessionActivity: {
      isCheckpointing: () => checkpointing,
      enter() {
        if (frozen) return undefined;
        active += 1;
        return () => {
          active -= 1;
        };
      },
    },
  });
  const primary = runtime.createSession({ bare: true });
  const side = buildRuntimeSession(runtime.sessionRecipe({ bare: true }));
  try {
    await expect(primary.submit('blocked primary')).rejects.toThrow(/paused for maintenance/i);
    await expect(side.submit('blocked side')).rejects.toThrow(/paused for maintenance/i);
    await expect(primary.invokeRuntimeTool('fixture', {})).rejects.toThrow(
      /paused for maintenance/i,
    );
    await expect(primary.executeCommand('fixture', '')).rejects.toThrow(/paused for maintenance/i);
    expect(starts).toBe(0);
    frozen = false;

    const first = primary.submit('first');
    expect(active).toBe(1);
    await firstStarted.promise;
    checkpointing = true;
    expect(() => primary.checkpointForHostMaintenance()).toThrow(/session is busy/i);
    checkpointing = false;
    const abort = new AbortController();
    const cancelled = await primary.submit('cancel this', undefined, undefined, {
      signal: abort.signal,
    });
    expect(active).toBe(2);
    abort.abort();
    await expect(cancelled.completed).rejects.toMatchObject({ reason: 'cancelled' });
    expect(active).toBe(1);

    const second = await primary.submit('second');
    expect(active).toBe(2);
    sendFirst.resolve();
    await secondStarted.promise;
    await expect((await first).completed).resolves.toMatchObject({ response: 'first answer' });
    expect(active).toBe(1);
    sendSecond.resolve();
    await expect(second.completed).resolves.toMatchObject({ response: 'second answer' });
    await vi.waitFor(() => expect(active).toBe(0));
    expect(activeDuringSecondRecordSave.length).toBeGreaterThan(1);
    expect(activeDuringSecondRecordSave.every((count) => count === 1)).toBe(true);
    expect(starts).toBe(2);

    const failed = await primary.submit('no provider answer remains');
    await expect(failed.completed).rejects.toThrow(/script exhausted/i);
    expect(active).toBe(0);
    checkpointing = true;
    expect(() => primary.checkpointForHostMaintenance()).toThrow(/does not support durable/i);
    checkpointing = false;
  } finally {
    sendFirst.resolve();
    sendSecond.resolve();
    try {
      await Promise.all([
        expect(primary.shutdown()).rejects.toThrow(/does not support durable/i),
        expect(side.shutdown()).rejects.toThrow(/does not support durable/i),
      ]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
});

it.each(['confirmed', 'refused', 'standalone'])(
  'settles idle shutdown after the final record save for %s storage',
  async (mode) => {
    const cwd = await mkdtemp(join(tmpdir(), 'session-durable-close-'));
    const records = new Map<string, IInteractiveSessionRecord>();
    const trace: string[] = [];
    const failure = new Error('Final record storage refused the write');
    let closing = false;
    const store = withHoldReadClaim({
      load(id: string): ReturnType<IInteractiveSessionStore['load']> {
        const record = records.get(id);
        return record === undefined ? { status: 'missing' } : { status: 'valid', record };
      },
      save(record: IInteractiveSessionRecord) {
        if (closing) {
          trace.push('ordinary');
          if (mode === 'standalone') throw failure;
        }
        records.set(record.id, structuredClone(record));
      },
      saveDurable(record: IInteractiveSessionRecord, options?: ISessionSaveOptions) {
        expect(options?.claim).toBeDefined();
        expect(record.messages.some((message) => message.content === 'saved answer')).toBe(true);
        trace.push('durable');
        if (mode === 'refused') throw failure;
        records.set(record.id, structuredClone(record));
      },
      list: () => [],
      delete: (id: string) => {
        records.delete(id);
      },
    });
    const session = createAgentRuntime({
      host: createTestFrameworkHost(),
      cwd,
      provider: createScriptedProvider([{ text: 'saved answer' }]).provider,
      sessionStore: store,
      ...(mode !== 'standalone' && {
        sessionActivity: { enter: () => () => {}, isCheckpointing: () => false },
      }),
    }).createSession({ bare: true });
    try {
      const turn = await session.submit('Save the answer before going idle.');
      await turn.completed;
      const core = session.getSession();
      const id = core.getSessionId();
      const shutdownCore = core.shutdown.bind(core);
      vi.spyOn(core, 'shutdown').mockImplementation(async (options) => {
        await shutdownCore(options);
        trace.push('core settled');
      });
      expect(store.hasWriter(id)).toBe(true);
      closing = true;

      const shutdown = session.shutdown();
      if (mode === 'refused') await expect(shutdown).rejects.toBe(failure);
      else await expect(shutdown).resolves.toBeUndefined();
      expect(session.shutdown()).toBe(shutdown);
      expect(store.hasWriter(id)).toBe(false);
      if (mode === 'standalone') {
        expect(trace).toContain('ordinary');
        expect(trace).not.toContain('durable');
      } else {
        expect(trace.slice(-2)).toEqual(['core settled', 'durable']);
      }
    } finally {
      await session.shutdown().catch(() => undefined);
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

it('durably checkpoints the claimed session only during the host seal and requires a synchronous confirmation', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'session-durable-checkpoint-'));
  const records = new Map<string, IInteractiveSessionRecord>();
  const ordinary = vi.fn((record: IInteractiveSessionRecord) => {
    records.set(record.id, structuredClone(record));
  });
  const durable = vi.fn<(record: IInteractiveSessionRecord, options?: ISessionSaveOptions) => unknown>();
  let checkpointing = false;
  const runtime = createAgentRuntime({
    host: createTestFrameworkHost(),
    cwd,
    provider: createScriptedProvider([{ text: 'saved answer' }]).provider,
    sessionStore: withHoldReadClaim({
      load(id: string): ReturnType<IInteractiveSessionStore['load']> {
        const record = records.get(id);
        return record === undefined ? { status: 'missing' } : { status: 'valid', record };
      },
      save: ordinary,
      saveDurable: durable,
      list: () => [],
      delete: (id: string) => {
        records.delete(id);
      },
    }),
    sessionActivity: {
      enter: () => (checkpointing ? undefined : () => {}),
      isCheckpointing: () => checkpointing,
    },
  });
  const session = runtime.createSession({ bare: true });
  try {
    await (await session.submit('Record this answer.')).completed;
    expect(() => session.checkpointForHostMaintenance()).toThrow(/requires the host maintenance seal/i);
    expect(durable).not.toHaveBeenCalled();

    checkpointing = true;
    const priorWrites = ordinary.mock.calls.length;
    const scheduled = vi
      .spyOn(session, 'listBackgroundTasks')
      .mockReturnValue([{ kind: 'scheduled', status: 'sleeping' } as never]);
    expect(() => session.checkpointForHostMaintenance()).toThrow(/session is busy/i);
    expect(durable).not.toHaveBeenCalled();
    scheduled.mockRestore();
    expect(session.checkpointForHostMaintenance()).toBeUndefined();
    expect(durable).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: expect.arrayContaining([expect.objectContaining({ content: 'saved answer' })]),
      }),
      expect.objectContaining({ claim: expect.any(Object), provenance: 'owner' }),
    );

    durable.mockRejectedValueOnce(new Error('async failure'));
    expect(() => session.checkpointForHostMaintenance()).toThrow(/acknowledge synchronously/i);

    durable.mockReturnValueOnce(false);
    expect(() => session.checkpointForHostMaintenance()).toThrow(/did not confirm/i);

    durable.mockImplementationOnce(() => {
      throw new Error('filesystem did not confirm');
    });
    expect(() => session.checkpointForHostMaintenance()).toThrow('filesystem did not confirm');
    expect(ordinary.mock.calls).toHaveLength(priorWrites);
  } finally {
    try {
      await session.shutdown();
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
});
