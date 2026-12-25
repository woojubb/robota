/**
 * A stop reaches the turn in whatever part of it runs, before its model run and after it as well, and
 * a shutdown is over only once the turn is, with all that finalizes it.
 */
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { InteractiveSession } from '../interactive-session.js';
import { cleanUpSealedSessionFixtures, directory } from './helpers/sealed-session-fixtures.js';

import type { IGoalCheckPort } from '../../goal/goal-check-port.js';
import type { ICommandModule } from '../../command-api/index.js';
import type { IMemoryStore, IStartupMemory } from '../../memory/types.js';
import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';

const CHECKED = { requirements: { checks: ['check'] } };
const claimsToBeDone: readonly TScriptedTurn[] = [
  { toolCalls: [{ name: 'report_goal_status', args: { status: 'satisfied', reason: 'done' } }] },
  { text: 'reported' },
];

const NO_STARTUP_MEMORY: IStartupMemory = { content: '', path: '', lineCount: 0, truncated: false };

const sessions: InteractiveSession[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.shutdown();
  await cleanUpSealedSessionFixtures();
});

interface IStartOptions {
  readonly runCheck?: IGoalCheckPort['runCheck'];
  readonly memoryStore?: Pick<IMemoryStore, 'loadStartupMemory' | 'recall'>;
  readonly commandModules?: readonly ICommandModule[];
}

function start(
  turns: readonly TScriptedTurn[],
  { runCheck, memoryStore, commandModules }: IStartOptions = {},
) {
  const { provider, requests } = createScriptedProvider(turns);
  const session = new InteractiveSession({
    host: createTestFrameworkHost({
      createGoalCheckPort: () => ({
        readSource: () => Promise.resolve({ uncommitted: [] }),
        isPartOf: () => Promise.resolve(true),
        runCheck: runCheck ?? (() => Promise.reject(new Error('No check may run.'))),
      }),
    }),
    cwd: directory(),
    provider,
    model: 'test-model',
    contextMaxTokens: 200_000,
    permissionMode: 'bypassPermissions',
    ...(commandModules === undefined ? {} : { commandModules }),
    ...(memoryStore === undefined
      ? { bare: true }
      : {
          memoryStore: memoryStore as IMemoryStore,
          recallMemory: { budget: { maxTopics: 1, maxTopicChars: 100 } },
        }),
  });
  sessions.push(session);
  return { session, requests };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('a turn that is stopped', () => {
  it('before its model run ends without one', async () => {
    const { session, requests } = start([{ text: 'an answer nobody waits for' }]);
    const ended: string[] = [];
    session.on('complete', () => ended.push('complete'));
    session.on('interrupted', () => ended.push('interrupted'));
    // The prompt is announced while the turn is still being prepared.
    session.on('user_message', () => session.abort());
    await (
      await session.submit('hello')
    ).completed;
    expect(ended).toEqual(['interrupted']);
    expect(requests).toHaveLength(0);
  });

  it('by a shutdown before its model run ends without one', async () => {
    const { session, requests } = start([{ text: 'an answer nobody waits for' }]);
    const down = deferred();
    session.on('user_message', () => void session.shutdown().then(down.resolve));
    await (
      await session.submit('hello')
    ).completed;
    await down.promise;
    expect(requests).toHaveLength(0);
  });

  it("after its model run does not start the goal's checks", async () => {
    const { session } = start(claimsToBeDone);
    const errors: Error[] = [];
    session.on('error', (error) => errors.push(error));
    const interrupted = deferred();
    session.on('interrupted', interrupted.resolve);
    session.on('context_update', () => {
      // The last one is told once the model run is over, before the turn is finalized.
      if (!session.getSession().isRunning()) session.abort();
    });
    await session.setGoal('answer', CHECKED);
    await interrupted.promise;
    expect(errors).toEqual([]);
    expect(session.getGoalState()).toMatchObject({ status: 'active', progress: [{}] });
  });
});

describe('a shutdown while a turn is being finalized', () => {
  it('is over only after the turn', async () => {
    const order: string[] = [];
    const running = deferred();
    const told = deferred();
    const release = deferred();
    const { session } = start(claimsToBeDone, {
      runCheck: async (_command, signal) => {
        signal.addEventListener('abort', told.resolve, { once: true });
        running.resolve();
        await release.promise;
        order.push('check ended');
        throw signal.reason;
      },
    });
    session.on('interrupted', () => order.push('turn ended'));
    await session.setGoal('answer', CHECKED);
    await running.promise;

    const down = session.shutdown().then(() => order.push('shut down'));
    await told.promise;
    // A session with nothing to wait for, asked later, is done first.
    await start([]).session.shutdown();
    order.push('another session shut down');
    release.resolve();
    await down;

    expect(order).toEqual(['another session shut down', 'check ended', 'turn ended', 'shut down']);
  });
});

describe('a shutdown and a turn that cannot be waited for as usual', () => {
  it('starts no accepted turn that reads its memory while the shutdown begins', async () => {
    const reading = deferred();
    const read = deferred();
    const ending = deferred();
    const end = deferred();
    let hold = false;
    const { session, requests } = start([{ text: 'an answer nobody waits for' }], {
      memoryStore: {
        loadStartupMemory: async () => {
          if (hold) {
            reading.resolve();
            await read.promise;
          }
          return NO_STARTUP_MEMORY;
        },
        recall: () => Promise.resolve({ content: '', references: [], truncated: false }),
      },
      commandModules: [
        {
          name: 'slow-to-end',
          shutdown: () => {
            ending.resolve();
            return end.promise;
          },
        },
      ],
    });
    await session.whenInitialized();
    hold = true;
    const refused = expect(session.submit('hello')).rejects.toThrow('shutting down');
    await reading.promise;
    const down = session.shutdown();
    // The shutdown has stopped what ran, and is not over.
    await ending.promise;
    read.resolve();
    await refused;
    expect(requests).toHaveLength(0);
    end.resolve();
    await down;
  });

  it('is over although a listener threw while the turn was finalized', async () => {
    const { session } = start([{ text: 'an answer' }], {
      memoryStore: {
        loadStartupMemory: () => Promise.resolve(NO_STARTUP_MEMORY),
        recall: () =>
          Promise.resolve({
            content: 'a fact',
            references: [{ topic: 't', path: 't.md', score: 1, truncated: false }],
            truncated: false,
          }),
      },
    });
    session.on('memory_event', () => {
      throw new Error('a listener failed');
    });
    let turn: Promise<unknown> | undefined;
    session.on('user_message', () => {
      turn ??= session.shutdown();
    });
    await expect(session.submit('hello')).rejects.toThrow('a listener failed');
    expect(session.isExecuting()).toBe(false);
    await turn;
  });
});
