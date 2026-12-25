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
import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';

const CHECKED = { requirements: { checks: ['check'] } };
const claimsToBeDone: readonly TScriptedTurn[] = [
  { toolCalls: [{ name: 'report_goal_status', args: { status: 'satisfied', reason: 'done' } }] },
  { text: 'reported' },
];

const sessions: InteractiveSession[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.shutdown();
  await cleanUpSealedSessionFixtures();
});

function start(turns: readonly TScriptedTurn[], runCheck?: IGoalCheckPort['runCheck']) {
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
    bare: true,
    permissionMode: 'bypassPermissions',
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
    const { session } = start(claimsToBeDone, async (_command, signal) => {
      signal.addEventListener('abort', told.resolve, { once: true });
      running.resolve();
      await release.promise;
      order.push('check ended');
      throw signal.reason;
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
