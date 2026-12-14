import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FunctionTool } from '@robota-sdk/agent-core';
import {
  createScriptedManagedProvider,
  createScriptedProvider,
  managedFinalReply,
  managedToolFrame,
} from '@robota-sdk/agent-core/testing';
import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IManagedTurnInput,
  TExecutionJournalRecord,
  TManagedToolBatch,
} from '@robota-sdk/agent-core';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';
import { NodeExecutionJournalStore, NodeSessionStore } from '@robota-sdk/agent-session/node';

import { InteractiveSession } from '../interactive-session.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import type { IEditCheckpointStore } from '../../checkpoints/edit-checkpoint-types.js';

const testHost = createTestFrameworkHost();

class TestInteractive extends InteractiveSession {
  owner() {
    return this.getSessionOrThrow();
  }
  tracker() {
    return this.histTracker;
  }
}

let root: string;
const opened: TestInteractive[] = [];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'framework-managed-journal-')));
});
afterEach(async () => {
  await Promise.all(opened.splice(0).map((session) => session.shutdown()));
  rmSync(root, { recursive: true, force: true });
});

const frame = () => managedToolFrame('frame-1', [['call-1']], 'Act');

function managedProvider(
  options: {
    frames?: boolean;
    restart?: boolean;
    beforeRun?: (input: IManagedTurnInput) => void;
  } = {},
) {
  const effect = vi.fn(async () => 'effect');
  const { provider } = createScriptedManagedProvider(
    [
      (input) => options.beforeRun?.(input),
      ...(options.frames ? [{ execute: frame() }] : []),
      (input) => managedFinalReply(`final-${input.binding.revision}`, 'managed answer'),
    ],
    {
      name: 'managed-fixture',
      version: 'fixture',
      ...(options.restart && {
        continuation: 'restartable' as const,
        position: (binding: IManagedConnectionBinding) => ({
          claims: { after: 'completed' as const, messageId: `final-${binding.revision - 1}` },
          state: { kind: 'fixture', version: 1, value: { frame: binding.revision } },
        }),
      }),
    },
  );
  vi.spyOn(provider, 'prepare');
  const tool = new FunctionTool(
    { name: 'Act', description: 'Fixture', parameters: { type: 'object', properties: {} } },
    effect,
  );
  return { provider, effect, tool };
}

function interactive(
  provider: IManagedRunProvider | ReturnType<typeof createScriptedProvider>['provider'],
  extra: Record<string, unknown> = {},
) {
  const session = new TestInteractive({
    model: 'test-model',
    host: testHost,
    cwd: root,
    provider: provider as never,
    bare: true,
    defaultTools: [],
    permissionMode: 'bypassPermissions',
    ...extra,
  });
  opened.push(session);
  return session;
}

function journals(): NodeExecutionJournalStore {
  return new NodeExecutionJournalStore(join(root, 'sessions'), { sealing: 'plain' });
}

function checkpointStore(overrides: Partial<IEditCheckpointStore>): IEditCheckpointStore {
  const target = {
    id: 'c',
    sessionId: 'fixture',
    sequence: 1,
    prompt: 'Fixture',
    createdAt: new Date(0).toISOString(),
    fileCount: 0,
  };
  const unreadable = { damaged: 0, newer: 0 };
  const restore = async () => ({
    target,
    restoredCheckpointCount: 0,
    restoredFileCount: 0,
    removedCheckpointCount: 0,
  });
  return {
    beginTurn: async () => target,
    captureFile: () => undefined,
    finalizeTurn: async () => undefined,
    list: () => [target],
    countUnreadable: () => unreadable,
    listing: () => ({ checkpoints: [target], unreadable }),
    inspect: () => ({
      target,
      capturedFiles: [],
      restoreToCheckpoint: { checkpointIds: [], fileCount: 0 },
      rollbackThroughCheckpoint: { checkpointIds: [], fileCount: 0 },
    }),
    restoreToCheckpoint: restore,
    rollbackThroughCheckpoint: restore,
    listCheckpointBranches: () => [target.id],
    checkpointAncestors: () => [],
    switchToCheckpoint: () => undefined,
    getActiveBranchPointer: () => undefined,
    restoreActiveBranch: () => undefined,
    ...overrides,
  };
}

describe('InteractiveSession managed turns', () => {
  it('runs a managed turn through the durable journal and seals the execution', async () => {
    const managed = managedProvider({ frames: true });
    const store = journals();
    const session = interactive(managed.provider, {
      execution: { journals: store },
      additionalTools: [managed.tool],
    });
    await session.submit('go');
    expect(managed.provider.prepare).toHaveBeenCalledOnce();
    expect(managed.effect).toHaveBeenCalledOnce();
    const id = session.owner().getSessionId();
    const directory = join(root, 'sessions', 'journals', id);
    const names = readdirSync(directory);
    expect(names.filter((name) => name.endsWith('.jsonl'))).toHaveLength(1);
    expect(names.filter((name) => name.endsWith('.sealed'))).toHaveLength(1);
    expect(await store.forSession(id).unresolved()).toEqual([]);
  });

  it('refuses a managed provider when the host supplied no journal, before any turn', () => {
    const managed = managedProvider();
    expect(() => interactive(managed.provider)).toThrow(/execution\.journals/);
    expect(managed.provider.prepare).not.toHaveBeenCalled();
  });

  it('leaves a model-step turn on its own path and never writes a journal', async () => {
    const scripted = createScriptedProvider([{ text: 'plain answer' }]);
    const store = journals();
    const append = vi.fn();
    const spied: IExecutionJournalStore = {
      forSession: (sessionId) => {
        const journal = store.forSession(sessionId);
        return {
          ...journal,
          unresolved: () => journal.unresolved(),
          seal: (...args) => journal.seal(...args),
          sealOf: (...args) => journal.sealOf(...args),
          read: (executionId) => journal.read(executionId),
          append: async (record: TExecutionJournalRecord) => {
            append(record);
            return journal.append(record);
          },
        };
      },
    };
    const session = interactive(scripted.provider, { execution: { journals: spied } });
    await session.submit('hi');
    expect(scripted.requests).toHaveLength(1);
    expect(append).not.toHaveBeenCalled();
    expect(readdirSyncOrEmpty(join(root, 'sessions', 'journals'))).toEqual([]);
  });

  it('refuses input behind a crashed execution, and abandoning it makes the session usable', async () => {
    const managed = managedProvider();
    const store = journals();
    // The crashed process left an unsealed execution under this session's journal.
    const crashed: IExecutionJournalStore = {
      forSession: () => store.forSession('crashed-session'),
    };
    await store.forSession('crashed-session').append({
      kind: 'model-request',
      recordId: 'r1',
      executionId: 'exec_crashed',
      callId: 'c1',
      providerId: 'p',
      modelId: 'm',
      messages: [],
      options: {},
    } as TExecutionJournalRecord);

    const session = interactive(managed.provider, { execution: { journals: crashed } });
    await expect(session.submit('again')).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
    });
    expect(managed.provider.prepare).not.toHaveBeenCalled();
    // The hold, not only the turn's own check, stands behind forks and moves.
    await expect(session.forkSession()).rejects.toMatchObject({
      code: 'EXECUTION_RECOVERY_REQUIRED',
    });

    const abandoned = await session.abandonUnresolvedExecutions();
    expect(abandoned.executionIds).toEqual(['exec_crashed']);
    expect(abandoned.message).toMatch(/may have changed files or reached outside/);
    expect(await store.forSession('crashed-session').sealOf('exec_crashed')).toMatchObject({
      reason: 'abandoned',
    });

    await session.submit('fresh');
    expect(managed.provider.prepare).toHaveBeenCalledOnce();
  });

  it('abandoning with nothing pending, or without a journal, changes nothing', async () => {
    const withJournal = interactive(managedProvider().provider, {
      execution: { journals: journals() },
    });
    expect(await withJournal.abandonUnresolvedExecutions()).toEqual({
      executionIds: [],
      message: 'No managed execution is waiting to be abandoned.',
    });
    const without = interactive(createScriptedProvider([{ text: 'plain' }]).provider);
    expect((await without.abandonUnresolvedExecutions()).executionIds).toEqual([]);
  });
});

describe('InteractiveSession managed restart', () => {
  function sessionStore(): NodeSessionStore {
    return new NodeSessionStore(join(root, 'sessions'), { sealing: 'plain' });
  }

  function savedRecord(id: string) {
    const outcome = sessionStore().load(id);
    if (outcome.status !== 'valid') throw new Error('Expected saved conversation');
    return outcome.record;
  }

  function finalExecutionId(session: TestInteractive): string {
    const id = session.owner().getConversationSnapshot().messages.at(-1)?.metadata?.executionId;
    if (typeof id !== 'string') throw new Error('Expected final execution');
    return id;
  }

  it('attaches once under the same writer claim and keeps the completed tool effects', async () => {
    const first = managedProvider({ restart: true, frames: true });
    const original = interactive(first.provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
      additionalTools: [first.tool],
    });
    await (
      await original.submit('save this turn')
    ).completed;
    const id = original.owner().getSessionId();
    const execution = finalExecutionId(original);
    const journal = journals().forSession(id);
    expect(journal.restartPosition.current()).toBe(execution);
    const position = (await journal.sealOf(execution))?.evidence as unknown as
      { binding: IManagedConnectionBinding; position: IManagedRestartPosition } | undefined;
    expect(position?.position.claims).toEqual({ after: 'completed', messageId: 'final-0' });
    expect(first.effect).toHaveBeenCalledOnce();
    await original.shutdown();

    const next = managedProvider({
      restart: true,
      beforeRun: (input) => {
        if (input.restart) {
          expect(sessionStore().hasWriter(id)).toBe(true);
          expect(journal.restartPosition.current()).toBeUndefined();
        }
      },
    });
    const restored = interactive(next.provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
      resumeSessionId: id,
      additionalTools: [next.tool],
    });
    await (
      await restored.submit('continue this conversation')
    ).completed;
    expect(next.provider.prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        binding: position!.binding,
        restart: position!.position,
      }),
      expect.anything(),
    );
    expect(next.effect).not.toHaveBeenCalled();
    expect(first.effect).toHaveBeenCalledOnce();
    expect(savedRecord(id).messages.map((message) => message.content)).toContain('save this turn');
    const nextSeal = await journal.sealOf(finalExecutionId(restored));
    expect((nextSeal?.evidence as { binding?: { revision?: number } })?.binding?.revision).toBe(2);
    await (
      await restored.submit('same process')
    ).completed;
    expect(vi.mocked(next.provider.prepare).mock.calls.at(-1)?.[0].restart).toBeUndefined();
  });

  it('refuses the older saved transcript when a newer durable seal survived', async () => {
    const source = interactive(managedProvider({ restart: true }).provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
    });
    await (
      await source.submit('first saved conversation')
    ).completed;
    const id = source.owner().getSessionId();
    const older = savedRecord(id);
    const olderExecution = finalExecutionId(source);
    await (
      await source.submit('newer saved conversation')
    ).completed;
    const newerExecution = finalExecutionId(source);
    await source.shutdown();

    // Model a power loss that retained the durable journal and lost the newer conversation save.
    sessionStore().save(older);
    const journal = journals().forSession(id);
    expect((await journal.sealOf(olderExecution))?.evidence).toBeDefined();
    expect((await journal.sealOf(newerExecution))?.evidence).toBeDefined();
    expect(journal.restartPosition.current()).toBe(newerExecution);
    const next = managedProvider({ restart: true });
    const restored = interactive(next.provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
      resumeSessionId: id,
    });
    await expect((await restored.submit('must not replay')).completed).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'restart-unavailable',
    });
    expect(next.provider.prepare).not.toHaveBeenCalled();
  });

  it.each(['provider version', 'tool projection', 'journal receipts'])(
    'refuses a restart when the saved %s differs',
    async (change) => {
      const first = managedProvider({ restart: true, frames: true });
      const source = interactive(first.provider, {
        sessionStore: sessionStore(),
        execution: { journals: journals() },
        additionalTools: [first.tool],
      });
      await (
        await source.submit('saved tool turn')
      ).completed;
      const id = source.owner().getSessionId();
      const execution = finalExecutionId(source);
      await source.shutdown();

      const next = managedProvider({ restart: true });
      const provider =
        change === 'provider version'
          ? { ...next.provider, version: 'new-fixture' }
          : next.provider;
      if (change === 'journal receipts') {
        const path = join(
          root,
          'sessions',
          'journals',
          id,
          `${Buffer.from(execution).toString('hex')}.jsonl`,
        );
        const original = readFileSync(path, 'utf8');
        const changed = original.replace('"effect"', '"edited"');
        expect(changed).not.toBe(original);
        writeFileSync(path, changed, 'utf8');
      }
      const restored = interactive(provider, {
        sessionStore: sessionStore(),
        execution: { journals: journals() },
        resumeSessionId: id,
        additionalTools: change === 'tool projection' ? [] : [next.tool],
      });
      await expect((await restored.submit('must not attach')).completed).rejects.toMatchObject({
        code: 'MANAGED_CONTINUATION_ENDED',
        ended: 'restart-unavailable',
      });
      expect(next.provider.prepare).not.toHaveBeenCalled();
      expect(journals().forSession(id).restartPosition.current()).toBe(execution);
    },
  );

  it('retires a native position when a model-step turn takes over its conversation', async () => {
    const source = interactive(managedProvider({ restart: true }).provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
    });
    await (
      await source.submit('saved native turn')
    ).completed;
    const id = source.owner().getSessionId();
    const execution = finalExecutionId(source);
    await source.shutdown();

    const scripted = createScriptedProvider([{ text: 'plain continuation' }]);
    const switched = interactive(scripted.provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
      resumeSessionId: id,
    });
    await expect(
      (await switched.submit('model-step continuation')).completed,
    ).resolves.toMatchObject({
      response: 'plain continuation',
    });
    expect(scripted.requests).toHaveLength(1);
    const journal = journals().forSession(id);
    expect(journal.restartPosition.current()).toBeUndefined();
    expect((await journal.sealOf(execution))?.evidence).toBeDefined();
  });

  it('retires the saved position before a code rewind even if the rewind is interrupted', async () => {
    const source = interactive(managedProvider({ restart: true }).provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
    });
    await (
      await source.submit('saved turn')
    ).completed;
    const id = source.owner().getSessionId();
    const execution = finalExecutionId(source);
    const journal = journals().forSession(id);
    await expect(source.restoreEditCheckpoint('c')).rejects.toMatchObject({
      name: 'EditCheckpointsUnavailableError',
    });
    expect(journal.restartPosition.current()).toBe(execution);
    source.tracker().restoreActiveBranch({ branchId: 'main', checkpointId: 'c' });
    const restoreActiveBranch = vi.fn(() => {
      expect(journal.restartPosition.current()).toBeUndefined();
    });
    source.tracker().setEditCheckpointStore(
      checkpointStore({
        restoreActiveBranch,
        restoreToCheckpoint: async () => {
          expect(journal.restartPosition.current()).toBeUndefined();
          throw new Error('rewind interrupted');
        },
      }),
    );
    await expect(source.restoreEditCheckpoint('c')).rejects.toThrow('rewind interrupted');
    expect(restoreActiveBranch).toHaveBeenCalledOnce();
    await source.shutdown();
    const next = managedProvider({ restart: true });
    const restored = interactive(next.provider, {
      sessionStore: sessionStore(),
      execution: { journals: journals() },
      resumeSessionId: id,
    });
    await expect((await restored.submit('must not attach')).completed).rejects.toMatchObject({
      code: 'MANAGED_CONTINUATION_ENDED',
      ended: 'restart-unavailable',
    });
    expect(next.provider.prepare).not.toHaveBeenCalled();
  });
});

describe('InteractiveSession over the file journal store', () => {
  it('runs several turns, survives a cancel, and restarts from the saved position', async () => {
    let cancelEntered!: () => void;
    const inCancelTurn = new Promise<void>((resolve) => (cancelEntered = resolve));
    let turns = 0;
    const { provider } = createScriptedManagedProvider(
      [
        async (input, host) => {
          turns += 1;
          if (turns === 2) {
            cancelEntered();
            await new Promise<void>((resolve) =>
              host.signal.addEventListener('abort', () => resolve(), { once: true }),
            );
            return { kind: 'interrupted' as const };
          }
          return managedFinalReply(
            `final-${input.binding.revision}`,
            turns === 1 ? 'one' : 'three',
          );
        },
      ],
      {
        name: 'managed-fixture',
        version: 'fixture',
        continuation: 'restartable',
        position: (binding: IManagedConnectionBinding) => ({
          claims: { after: 'completed' as const, messageId: `final-${binding.revision - 1}` },
          state: { kind: 'fixture', version: 1, value: { revision: binding.revision } },
        }),
      },
    );
    const sessionStore = new NodeSessionStore(join(root, 'sessions'), { sealing: 'plain' });
    const original = interactive(provider, { sessionStore, execution: { journals: journals() } });
    await expect((await original.submit('first')).completed).resolves.toMatchObject({
      response: 'one',
    });
    const cancel = new AbortController();
    const cancelled = original.submit('second', undefined, undefined, { signal: cancel.signal });
    await inCancelTurn;
    cancel.abort();
    await (await cancelled).completed.catch(() => undefined);
    await expect((await original.submit('third')).completed).resolves.toMatchObject({
      response: 'three',
    });
    const id = original.owner().getSessionId();
    const journal = journals().forSession(id);
    expect(await journal.unresolved()).toEqual([]);
    const saved = journal.restartPosition.current();
    expect(saved).toBe(
      original.owner().getConversationSnapshot().messages.at(-1)?.metadata?.executionId,
    );
    await original.shutdown();

    const next = managedProvider({ restart: true });
    const restored = interactive(next.provider, {
      sessionStore: new NodeSessionStore(join(root, 'sessions'), { sealing: 'plain' }),
      execution: { journals: journals() },
      resumeSessionId: id,
    });
    await expect((await restored.submit('after restart')).completed).resolves.toMatchObject({
      response: 'managed answer',
    });
    expect(next.provider.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ restart: expect.objectContaining({ claims: expect.anything() }) }),
      expect.anything(),
    );
    expect(await journals().forSession(id).unresolved()).toEqual([]);
  });
});

describe('InteractiveSession code rewind and the managed continuation', () => {
  it.each([
    ['restoreEditCheckpoint', 'restoreToCheckpoint'],
    ['rollbackEditCheckpoint', 'rollbackThroughCheckpoint'],
    ['forkCheckpointBranch', 'restoreToCheckpoint'],
  ] as const)(
    '%s ends the continuation before the store is allowed to mutate',
    async (name, action) => {
      for (const outcome of ['finishes', 'fails'] as const) {
        const session = interactive(managedProvider().provider, {
          execution: { journals: journals() },
        });
        await session.abandonUnresolvedExecutions();
        const invalidate = vi.spyOn(session.owner(), 'endManagedContinuation');
        const fixture = checkpointStore({});
        const mutate = vi.fn(async (...args: [string, string]) => {
          expect(invalidate).toHaveBeenCalledOnce();
          if (outcome === 'fails') throw new Error('rewind failed');
          return fixture[action](...args);
        });
        session.tracker().setEditCheckpointStore({ ...fixture, [action]: mutate });
        if (outcome === 'fails') await expect(session[name]('c')).rejects.toThrow('rewind failed');
        else await session[name]('c');
        expect(mutate).toHaveBeenCalledOnce();
      }
    },
  );

  it('switchCheckpointBranch ends the continuation before the store switches', async () => {
    const session = interactive(managedProvider().provider, {
      execution: { journals: journals() },
    });
    await session.abandonUnresolvedExecutions();
    const invalidate = vi.spyOn(session.owner(), 'endManagedContinuation');
    const switchToCheckpoint = vi.fn(() => expect(invalidate).toHaveBeenCalledOnce());
    session.tracker().setEditCheckpointStore(checkpointStore({ switchToCheckpoint }));
    session.switchCheckpointBranch('c');
    expect(switchToCheckpoint).toHaveBeenCalledOnce();
  });
});

function readdirSyncOrEmpty(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}
