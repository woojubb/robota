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
  } finally {
    sendFirst.resolve();
    sendSecond.resolve();
    try {
      await Promise.all([primary.shutdown(), side.shutdown()]);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }
});
