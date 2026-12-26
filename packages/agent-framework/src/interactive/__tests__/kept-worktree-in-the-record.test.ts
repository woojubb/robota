/**
 * A session that is shut down while a job of it works in a worktree of its own: the record names the
 * worktree that is kept, and a host that gives up on the job loses that name and nothing else.
 *
 * The process of the job is gone only when the test says so.
 */
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createWorktreeSubagentRunner } from '@robota-sdk/agent-executor';
import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { InMemorySandboxClient } from '@robota-sdk/agent-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { shutdownSessionBounded } from '../../runtime/session-shutdown.js';
import { decorateSessionStore } from '../session-store-view.js';
import {
  cleanUpSealedSessionFixtures,
  directory,
  sessionOptions,
  started,
  turn,
} from './helpers/sealed-session-fixtures.js';

import type { TInteractiveSessionOptions } from '../interactive-session.js';
import type {
  IInteractiveSessionRecord,
  ISessionSaveOptions,
} from '@robota-sdk/agent-interface/session';

const WORKTREE = { worktreePath: '/repo/.worktrees/agent_1', branchName: 'agent/agent_1' };
const REPLY = 'the reply of the turn';
/** Taken by the shutdown itself, so only a save the shutdown makes can carry it to the record. */
const SNAPSHOT = 'snapshot-1';

afterEach(cleanUpSealedSessionFixtures);

/** A promise the test settles. */
function held(): { readonly promise: Promise<void>; readonly settle: () => void } {
  let settle: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => (settle = resolve));
  return { promise, settle };
}

/**
 * A session with one finished turn and a job that runs in a worktree, which is left `clean` or not.
 * `leaving` settles when the shutdown has saved the record and goes on to what may take longer.
 */
async function sessionWithIsolatedJob(clean: boolean) {
  const gone = held();
  const leaving = held();
  const saves: IInteractiveSessionRecord[] = [];
  const files = new NodeSessionStore(directory(), { sealing: 'plain' });
  const store = decorateSessionStore(files, {
    save(value: IInteractiveSessionRecord, options?: ISessionSaveOptions) {
      saves.push(structuredClone(value));
      files.save(value, options);
    },
  });
  const cwd = directory();
  const options: Partial<TInteractiveSessionOptions> = {
    provider: createScriptedProvider([{ text: REPLY }]).provider,
    sandboxClient: new InMemorySandboxClient(),
    commandModules: [{ name: 'agents', sessionRequirements: ['runtime'] }],
    subagentRunnerFactory: (deps) =>
      createWorktreeSubagentRunner({
        runner: {
          start: ({ taskId }) => {
            let stop: (error: Error) => void = () => undefined;
            const result = new Promise<never>((_, reject) => (stop = reject));
            return {
              taskId,
              result,
              released: gone.promise,
              cancel: async (reason) => stop(new Error(reason)),
              send: () => Promise.resolve(),
            };
          },
        },
        worktreeAdapter: {
          prepare: () => ({ repoRoot: '/repo', ...WORKTREE }),
          isClean: () => clean,
          getStatus: () => '?? work.txt',
          remove: () => undefined,
        },
        hookTypeExecutors: [],
        trackBackgroundHook: deps.trackBackgroundHook,
      }),
  };
  const session = await started(sessionOptions(cwd, store, options));
  await turn(session, 'a question');
  await session.spawnAgentJob({
    agentType: 'general-purpose',
    label: 'Isolated job',
    prompt: 'Work',
    mode: 'background',
    isolation: 'worktree',
  });
  const inner = session.getSession();
  const shutdown = inner.shutdown.bind(inner);
  vi.spyOn(inner, 'shutdown').mockImplementation((given) => {
    leaving.settle();
    return shutdown(given);
  });
  return {
    session,
    saves,
    leaving: leaving.promise,
    /** The process of the job goes. */
    leave: gone.settle,
    /** What a session resumed now would read. */
    stored: (): IInteractiveSessionRecord => {
      const outcome = files.load(session.sessionId);
      if (outcome.status !== 'valid') throw new Error(`The record is ${outcome.status}.`);
      return outcome.record;
    },
  };
}

describe('a session shut down while a job of it works in a worktree of its own', () => {
  it('saves the kept worktree with its task once the process of the job is gone', async () => {
    const { session, leaving, leave, stored } = await sessionWithIsolatedJob(false);

    const down = session.shutdown();
    await leaving;
    const before = stored();
    expect(before.backgroundTasks).toMatchObject([{ kind: 'agent', status: 'cancelled' }]);
    expect(before.backgroundTasks?.[0]).not.toHaveProperty('worktreePath');
    expect(JSON.stringify(before.messages)).toContain(REPLY);
    expect(before.sandboxSnapshotId).toBe(SNAPSHOT);

    leave();
    await down;

    const after = stored();
    expect(after.backgroundTasks).toMatchObject([
      { status: 'cancelled', ...WORKTREE, worktreeStatus: '?? work.txt' },
    ]);
    // The later save says the same of everything else, although the session has ended by then.
    expect(after.messages).toEqual(before.messages);
    expect(after.history).toEqual(before.history);
  });

  it('loses only the name of the worktree when its host does not wait that long', async () => {
    const { session, saves, leaving, leave, stored } = await sessionWithIsolatedJob(false);

    const end = await shutdownSessionBounded(session, 'gave up waiting', {
      // The bound ends once the shutdown waits for the job.
      startTimer: (expire) => {
        void leaving.then(expire);
        return () => undefined;
      },
    });
    expect(end.outcome).toBe('left');
    const savedByThen = saves.length;

    leave();
    await session.shutdown();

    // The claim ended with the bound: the next session may hold the record by now.
    expect(saves).toHaveLength(savedByThen);
    const record = stored();
    expect(record.backgroundTasks).toMatchObject([{ kind: 'agent', status: 'cancelled' }]);
    expect(record.backgroundTasks?.[0]).not.toHaveProperty('worktreePath');
    expect(JSON.stringify(record.messages)).toContain(REPLY);
    expect(record.sandboxSnapshotId).toBe(SNAPSHOT);
  });

  it('is not saved again for a worktree that was removed', async () => {
    const { session, saves, leaving, leave, stored } = await sessionWithIsolatedJob(true);

    const down = session.shutdown();
    await leaving;
    const savedByThen = saves.length;
    leave();
    await down;

    expect(saves).toHaveLength(savedByThen);
    expect(stored().backgroundTasks?.[0]).not.toHaveProperty('worktreePath');
  });
});
