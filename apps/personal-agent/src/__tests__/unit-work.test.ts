/**
 * The autonomous producers of work, held against a unit that is paused: the goal runner's tick and
 * runs, and the messages a channel brings. Each refuses while the lease lasts, leaves what it stands
 * for untouched, and works again after a resume or a lapse; a run or message that was admitted
 * finishes under its permit, and no permit is released twice.
 */
import { GoalBook } from '../goals/book.js';
import { createMemoryGoalStore } from '../testing/goals-memory-store.js';
import { describe, expect, it } from 'vitest';

import { createApprovalRegistry } from '../goals/approvals.js';
import { createChannelTurns } from '../channels/turns.js';
import { createGoalRunner } from '../goals/runner.js';
import { UNIT_PAUSED_MESSAGE } from '../base/unit/activity.js';
import { nextApproval } from '../testing/approval-events.js';
import { reachedBy } from '../testing/held-run.js';
import { testUnit } from '../testing/unit-kit.js';

import { CONNECTOR_ACTION_CALLS } from '../connectors/tools.js';
import { createRunList } from '../goals/run-list.js';
import type { ISessionActivity } from '@robota-sdk/agent-framework';
import type { IExtraSessionOptions } from '../base/sessions/agent.js';
import type { TRunSession } from '../goals/run-list.js';

type THandler = (event: never) => void;

interface IDeferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}
function deferred<T>(): IDeferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/**
 * A session whose turn ends when the test says so, or, with `prompt`, after the person answers a
 * permission prompt it raises: the shape of a turn parked on an approval.
 */
function scriptedSession(options: { hold?: IDeferred<void>; prompt?: boolean } = {}) {
  const handlers = new Map<string, Set<THandler>>();
  const emit = (event: string, payload: unknown): void => {
    for (const handler of handlers.get(event) ?? []) (handler as (value: unknown) => void)(payload);
  };
  const answered = deferred<boolean>();
  let open = true;
  const resolvePrompt = (approved: boolean): void => {
    if (!open) return;
    open = false;
    emit('prompt_resolved', { id: 'prompt-1' });
    answered.resolve(approved);
  };
  const submits: string[] = [];
  const session = {
    on: (event: string, handler: THandler) =>
      handlers.set(event, (handlers.get(event) ?? new Set()).add(handler)),
    off: (event: string, handler: THandler) => handlers.get(event)?.delete(handler),
    submit: async (text: string) => {
      submits.push(text);
      if (options.prompt === true) {
        queueMicrotask(() =>
          emit('permission_request', {
            id: 'prompt-1',
            toolName: 'BrowserSubmit',
            toolArgs: { method: 'POST', url: 'https://shop.example/buy' },
          }),
        );
        return {
          turnId: 't1',
          completed: answered.promise.then((approved) => ({
            response: approved ? 'Done.' : 'No.',
          })),
        };
      }
      return {
        turnId: 't1',
        completed: (options.hold?.promise ?? Promise.resolve()).then(() => ({ response: 'Done.' })),
      };
    },
    resolvePermission: (_id: string, approved: boolean) => resolvePrompt(approved),
    abort: () => resolvePrompt(false),
    shutdown: async () => undefined,
  };
  return { session: session as unknown as TRunSession, submits };
}

/** A goal runner whose sessions are recorded, with the admission each was opened on. */
function runnerOn(
  unit: ReturnType<typeof testUnit>,
  sessions: () => ReturnType<typeof scriptedSession>,
) {
  const book = new GoalBook({ store: createMemoryGoalStore() });
  const approvals = createApprovalRegistry(book);
  const opened: { extra: IExtraSessionOptions; scripted: ReturnType<typeof scriptedSession> }[] =
    [];
  const firstOpened = deferred<IExtraSessionOptions>();
  const runner = createGoalRunner({
    action: CONNECTOR_ACTION_CALLS,
    runs: createRunList(),
    book,
    approvals,
    activity: unit.activity,
    openSession: (extra) => {
      const scripted = sessions();
      opened.push({ extra, scripted });
      firstOpened.resolve(extra);
      return scripted.session;
    },
  });
  return {
    book,
    runner,
    opened,
    firstOpened: firstOpened.promise,
    asked: nextApproval(approvals),
  };
}

describe('the goal runner while the unit is paused', () => {
  it('starts nothing and consumes nothing, and runs the same goal after a resume', async () => {
    const unit = testUnit();
    const { book, runner, opened } = runnerOn(unit, () => scriptedSession());
    const goal = await book.create({ title: 'Check the mail', instructions: 'Look at the mail.' });
    unit.activity.quiesce('op-1', 5_000);

    expect(await runner.runDue()).toBe(0);
    expect(opened).toEqual([]);
    expect(await book.runs(goal.id)).toEqual([]);
    expect((await book.due()).map((due) => due.id)).toEqual([goal.id]);
    expect((await book.get(goal.id))?.status).toBe('active');

    unit.activity.resume('op-1');
    expect(await runner.runDue()).toBe(1);
    await runner.settled();
    expect((await book.get(goal.id))?.status).toBe('done');
    expect(await book.runs(goal.id)).toHaveLength(1);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
    await runner.stop();
  });

  it('runs the same goal after the lease lapses on its own', async () => {
    const unit = testUnit();
    const { book, runner } = runnerOn(unit, () => scriptedSession());
    const goal = await book.create({ title: 'Check', instructions: 'Check.' });
    unit.activity.quiesce('op-1', 1_000);
    expect(await runner.runDue()).toBe(0);
    unit.timers.advance(1_000);
    expect(await runner.runDue()).toBe(1);
    await runner.settled();
    expect((await book.get(goal.id))?.status).toBe('done');
    await runner.stop();
  });

  it('leaves every goal due when it is paused between two of them', async () => {
    const unit = testUnit();
    const hold = deferred<void>();
    const { book, runner, opened, firstOpened } = runnerOn(unit, () => scriptedSession({ hold }));
    const first = await book.create({ title: 'First', instructions: 'One.' });
    const second = await book.create({ title: 'Second', instructions: 'Two.' });
    const due = await book.due();
    expect(due).toHaveLength(2);
    // The lease begins as the tick looks at its first goal: that one was admitted, the other not.
    const original = book.startRun.bind(book);
    let begun = false;
    book.startRun = async (...args) => {
      const run = await original(...args);
      if (!begun) {
        begun = true;
        unit.activity.quiesce('op-1', 5_000);
      }
      return run;
    };
    expect(await runner.runDue()).toBe(1);
    await reachedBy(runner, firstOpened);
    expect(opened).toHaveLength(1);
    const waiting = (await book.due()).map((goal) => goal.id);
    expect(waiting).toHaveLength(1);
    expect([first.id, second.id]).toContain(waiting[0]);
    hold.resolve();
    await runner.settled();
    await runner.stop();
  });

  it('lets a run that was admitted finish, with its session admitted on the run’s permit and no longer after', async () => {
    const unit = testUnit();
    const hold = deferred<void>();
    const { book, runner, firstOpened } = runnerOn(unit, () => scriptedSession({ hold }));
    const goal = await book.create({ title: 'Long', instructions: 'Take your time.' });
    expect(await runner.runDue()).toBe(1);
    const admission = (await reachedBy(runner, firstOpened)).activity as ISessionActivity;

    // A lease begins mid-run: the run is what keeps the unit busy, and what it starts inside is admitted.
    unit.activity.quiesce('op-1', 5_000);
    expect(await unit.activity.idle()).toBe(false);
    expect(admission.enter()).toBeTypeOf('function');
    expect(unit.activity.enter()).toBeUndefined();

    hold.resolve();
    await runner.settled();
    expect((await book.get(goal.id))?.status).toBe('done');
    expect(admission.enter()).toBeUndefined();
    expect(await unit.activity.idle()).toBe(true);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
    await runner.stop();
  });

  it('is busy for as long as a run is parked on an approval, and idle once it is answered', async () => {
    const unit = testUnit();
    const { book, runner, asked } = runnerOn(unit, () => scriptedSession({ prompt: true }));
    await book.create({ title: 'Buy', instructions: 'Buy the ticket.' });
    expect(await runner.runDue()).toBe(1);
    const approval = await reachedBy(runner, asked);

    unit.activity.quiesce('op-1', 60_000);
    expect(await unit.activity.idle()).toBe(false);
    await runner.answer(approval.id, false);
    await runner.settled();
    expect(await unit.activity.idle()).toBe(true);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
    await runner.stop();
  });

  it('holds a permit through a tick that only recovers, and releases it once', async () => {
    const unit = testUnit();
    const gate = deferred<void>();
    const book = new GoalBook({ store: createMemoryGoalStore() });
    const runner = createGoalRunner({
      action: CONNECTOR_ACTION_CALLS,
      runs: createRunList(),
      book,
      approvals: createApprovalRegistry(book),
      activity: unit.activity,
      openSession: () => scriptedSession().session,
      beforeRunDue: async () => {
        await gate.promise;
      },
    });
    const tick = runner.runDue();
    await Promise.resolve();
    expect(unit.activity.stats().permits).toBe(1);
    gate.resolve();
    expect(await tick).toBe(0);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
    await runner.stop();
  });
});

function channelOn(
  unit: ReturnType<typeof testUnit>,
  scripted: ReturnType<typeof scriptedSession>,
  managed = true,
) {
  const book = new GoalBook({ store: createMemoryGoalStore() });
  const approvals = createApprovalRegistry(book);
  const opened: IExtraSessionOptions[] = [];
  const channel = createChannelTurns({
    action: CONNECTOR_ACTION_CALLS,
    managed,
    book,
    approvals,
    activity: unit.activity,
    openSession: (extra) => {
      opened.push(extra);
      return scripted.session;
    },
  });
  return { channel, opened, asked: nextApproval(approvals) };
}

const KEY = { channel: 'messenger', conversationId: 'owner' } as const;

describe('a channel conversation on an install no host manages', () => {
  it('is held to no admission of its own, and its messages still count as work while they run', async () => {
    const unit = testUnit();
    const hold = deferred<void>();
    const scripted = scriptedSession({ hold });
    const { channel, opened } = channelOn(unit, scripted, false);
    const turn = channel.runTurn(KEY, 'hello');
    expect(unit.activity.stats().permits).toBe(1);
    expect(opened[0]!.activity).toBeUndefined();
    hold.resolve();
    expect(await turn).toBe('Done.');
    expect(await unit.activity.idle()).toBe(true);
    await channel.stop();
  });
});

describe('a channel message while the unit is paused', () => {
  it('is refused, opens no conversation, and is answered normally after a resume', async () => {
    const unit = testUnit();
    const scripted = scriptedSession();
    const { channel, opened } = channelOn(unit, scripted);
    unit.activity.quiesce('op-1', 5_000);

    await expect(channel.runTurn(KEY, 'hello')).rejects.toThrow(UNIT_PAUSED_MESSAGE);
    expect(opened).toEqual([]);
    expect(scripted.submits).toEqual([]);
    expect(unit.activity.stats().permits).toBe(0);

    unit.activity.resume('op-1');
    expect(await channel.runTurn(KEY, 'hello')).toBe('Done.');
    expect(scripted.submits).toEqual(['hello']);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
    await channel.stop();
  });

  it('runs a message that was admitted and is still waiting its turn, and the session is admitted only while one is in flight', async () => {
    const unit = testUnit();
    const hold = deferred<void>();
    const scripted = scriptedSession({ hold });
    const { channel, opened } = channelOn(unit, scripted);
    const first = channel.runTurn(KEY, 'first');
    const second = channel.runTurn(KEY, 'second');
    expect(unit.activity.stats().permits).toBe(2);

    unit.activity.quiesce('op-1', 5_000);
    expect(await unit.activity.idle()).toBe(false);
    const admission = opened[0]!.activity as ISessionActivity;
    expect(admission.enter()).toBeTypeOf('function');
    await expect(channel.runTurn(KEY, 'third')).rejects.toThrow(UNIT_PAUSED_MESSAGE);

    hold.resolve();
    expect(await first).toBe('Done.');
    expect(await second).toBe('Done.');
    expect(scripted.submits).toEqual(['first', 'second']);
    expect(admission.enter()).toBeUndefined();
    expect(await unit.activity.idle()).toBe(true);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
    await channel.stop();
  });

  it('stays busy while its turn is parked on an approval, and releases its permit when the turn fails', async () => {
    const unit = testUnit();
    const scripted = scriptedSession({ prompt: true });
    const { channel, asked } = channelOn(unit, scripted);
    const turn = channel.runTurn(KEY, 'buy it');
    await Promise.race([
      asked,
      turn.then(() => {
        throw new Error('The turn ended without asking');
      }),
    ]);
    unit.activity.quiesce('op-1', 60_000);
    expect(await unit.activity.idle()).toBe(false);
    await channel.stop();
    await turn.catch(() => undefined);
    expect(await unit.activity.idle()).toBe(true);
    expect(unit.activity.stats()).toMatchObject({ permits: 0, doubleReleases: 0 });
  });
});
