import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createStateFiles } from '../../base/host/node/state-files.js';
import { createChannelHub } from '../hub.js';
import { createChannelTurns } from '../turns.js';
import { createUnitActivity } from '../../base/unit/activity.js';
import { createMemoryGoalStore } from '../../testing/goals-memory-store.js';
import { createApprovalRegistry } from '../../goals/approvals.js';
import { GoalBook } from '../../goals/book.js';
import type { TRunSession } from '../../goals/run-list.js';
import type { IChannelReceiver } from '../hub.js';
import { privateBotChannel } from '../node/telegram-channel.js';
import type { IStateFiles } from '../../base/host/host.js';
import type { TBotRequest, TBotResponse } from '../node/telegram-api.js';

let files: IStateFiles;
const now = 1_800_000_000;
const owner = 4_000_000_001;
const record = 'telegram-54321.json';
beforeEach(() => {
  files = createStateFiles(mkdtempSync(join(tmpdir(), 'bot-test-')));
});
afterEach(() => rmSync(files.path, { recursive: true, force: true }));

function agent(
  updates: TBotResponse[],
  replies: TBotResponse[] = [],
  notifications = false,
  receiver?: IChannelReceiver,
) {
  const notices: string[] = [];
  const alert = Promise.withResolvers<void>();
  const turns: string[] = [];
  const attempts: TBotRequest[] = [];
  const waits: number[] = [];
  const claims: unknown[] = [];
  const pendingAtWarning: unknown[] = [];
  let drained!: () => void;
  let release!: (r: TBotResponse) => void;
  const waiting = new Promise<void>((resolve) => {
    drained = resolve;
  });
  const blocked = new Promise<TBotResponse>((resolve) => {
    release = resolve;
  });
  const hub = createChannelHub({
    answerApproval: async () => {
      throw new Error('No action');
    },
  });
  hub.receive(
    receiver ?? {
      runTurn: async (key, text) => {
        turns.push(text);
        claims.push(JSON.parse(files.read(record) ?? '{}'));
        return `${key.channel} replied to ${text}`;
      },
      interrupt: () => undefined,
    },
  );
  const binding = privateBotChannel({
    owner,
    files,
    notifications,
    seconds: () => now,
    wait: async (duration) => {
      waits.push(duration);
    },
    notice: async (text) => {
      pendingAtWarning.push(JSON.parse(files.read(record) ?? '{}').pending);
      notices.push(text);
      alert.resolve();
    },
    broker: {
      request: async (request) => {
        attempts.push(request);
        if (request.action === 'identify') return { kind: 'bot', id: 54321 };
        if (request.action === 'send') return replies.shift() ?? { kind: 'sent' };
        const next = updates.shift();
        if (next === undefined) drained();
        return next ?? blocked;
      },
      close: async () => {
        release({ kind: 'unavailable' });
      },
    },
  });
  return {
    start: () => hub.connect(binding),
    close: () => hub.disconnect('telegram'),
    waiting,
    hub,
    turns,
    claims,
    attempts,
    waits,
    notices,
    pendingAtWarning,
    notified: alert.promise,
    binding,
  };
}

it('claims each authorized message before a turn and confirms it only after handoff', async () => {
  const first = agent([
    { kind: 'update', id: 11 },
    { kind: 'update', id: 12, text: 'one' },
    { kind: 'update', id: 12, text: 'replay' },
    { kind: 'update', id: 13, text: 'two' },
  ]);
  await first.start();
  await first.waiting;
  expect(first.turns).toEqual(['one', 'two']);
  expect(first.claims).toEqual([
    { owner, offset: 13, at: now, pending: true },
    { owner, offset: 14, at: now, pending: true },
  ]);
  expect(
    first.attempts.filter((item) => item.action === 'poll').map((item) => item.offset),
  ).toEqual([undefined, 12, 13, 13, 14]);
  expect(JSON.parse(files.read(record)!)).toEqual({ owner, offset: 14, at: now, pending: false });
  await expect(agent([]).start()).rejects.toThrow('already');
  await first.close();
  const next = agent([{ kind: 'update', id: 13, text: 'late replay' }]);
  await next.start();
  await next.waiting;
  expect(next.turns).toEqual([]);
  expect(next.attempts[1]).toEqual({ action: 'poll', offset: 14 });
  await next.close();
});

it('reports an interrupted handoff in the Feed without replaying it or sending its text', async () => {
  files.write(record, JSON.stringify({ owner, offset: 13, at: now, pending: true }));
  const current = agent([{ kind: 'update', id: 12, text: 'already claimed' }]);
  await current.start();
  await current.waiting;
  expect(current.turns).toEqual([]);
  expect(current.notices).toHaveLength(1);
  expect(current.notices[0]).toContain('Check');
  expect(current.attempts.some((r) => r.action === 'send')).toBe(false);
  expect(JSON.parse(files.read(record)!).pending).toBe(false);
  await current.close();
});

it('forgets a stale offset after retention and refuses damaged or reassigned state', async () => {
  files.write(record, 'broken');
  await expect(agent([]).start()).rejects.toThrow('checkpoint');
  files.write(record, JSON.stringify({ owner: 7, offset: 500, at: now, pending: false }));
  await expect(agent([]).start()).rejects.toThrow('checkpoint');
  files.write(record, JSON.stringify({ owner, offset: 500, at: now - 604800, pending: false }));
  const current = agent([{ kind: 'update', id: 3, text: 'after inactivity' }]);
  await current.start();
  await current.waiting;
  expect(current.turns).toEqual(['after inactivity']);
  await current.close();
});

it('honors explicit flood control without retrying an ambiguous send', async () => {
  const current = agent(
    [
      { kind: 'unavailable' },
      { kind: 'retry', seconds: 5 },
      { kind: 'update', id: 4, text: 'hello' },
    ],
    [{ kind: 'retry', seconds: 2 }, { kind: 'unavailable' }],
  );
  await current.start();
  await current.waiting;
  expect(current.waits).toEqual([1, 5, 2]);
  expect(current.turns).toEqual(['hello']);
  expect(current.attempts.filter((r) => r.action === 'send')).toHaveLength(2);
  expect(current.notices).toHaveLength(1);
  await current.close();
});

it('isolates direct replies and sends proactive reports only by explicit choice', async () => {
  for (const optIn of [false, true]) {
    const current = agent([], [], optIn);
    await current.start();
    await current.waiting;
    await expect(current.binding.adapter.send('another', 'message')).rejects.toThrow('owner');
    await current.hub.notify('report');
    await current.hub.announceApproval({ approvalId: 'p', title: 'sensitive', detail: 'secret' });
    const sends = current.attempts.filter((r) => r.action === 'send').map((r) => r.text);
    expect(sends).toEqual([
      ...(optIn ? ['report'] : []),
      'Approval needed. Approve or decline it in your Feed.',
    ]);
    await current.close();
  }
});

it('answers the platform Start button locally and announces a stopped poller in the Feed', async () => {
  const current = agent([{ kind: 'update', id: 1, text: '/start' }, { kind: 'conflict' }]);
  await current.start();
  await current.notified;
  expect(current.notices[0]).toContain('Direct messages stopped');
  expect(current.turns).toEqual([]);
  expect(current.attempts.find((item) => item.action === 'send')?.text).toContain('Feed');
  await expect(current.binding.adapter.send(String(owner), 'report')).rejects.toThrow();
  await current.close();
});

it('does not submit text after a checkpoint write failure', async () => {
  files = {
    ...files,
    write: () => {
      throw new Error('unavailable');
    },
  };
  const current = agent([{ kind: 'update', id: 1, text: 'hello' }]);
  await current.start();
  await current.notified;
  expect(current.notices[0]).toContain('Direct messages stopped');
  expect(current.turns).toEqual([]);
  expect(current.attempts).toEqual([{ action: 'identify' }, { action: 'poll' }]);
  await current.close();
});

it.each(['partial', 'rejected'] as const)(
  'warns before settling a %s turn and never replays it',
  async (failure) => {
    const book = new GoalBook({ store: createMemoryGoalStore() });
    let submitted = 0;
    const receiver = createChannelTurns({
      activity: createUnitActivity(),
      managed: false,
      book,
      approvals: createApprovalRegistry(book),
      action: { tool: 'Act', describe: () => undefined, read: () => undefined },
      openSession: () =>
        ({
          on: () => undefined,
          abort: () => undefined,
          shutdown: async () => undefined,
          submit: async () => {
            submitted++;
            return {
              turnId: 't',
              completed:
                failure === 'partial'
                  ? Promise.resolve({ response: 'Private partial reply', interrupted: true })
                  : Promise.reject(new Error('Private execution failure')),
            };
          },
        }) as unknown as TRunSession,
    });
    const message = { kind: 'update', id: 12, text: 'Transfer' } as const;
    const current = agent([message, message], [], false, receiver);
    await current.start();
    await current.waiting;
    await current.close();
    await receiver.stop();
    const restart = agent([message]);
    await restart.start();
    await restart.waiting;
    await restart.close();
    expect(submitted).toBe(1);
    expect(current.attempts.filter((item) => item.action === 'send')).toEqual([]);
    expect(current.pendingAtWarning).toEqual([true]);
    expect(current.notices).toEqual([
      'A direct message or reply was interrupted. Check your chats and Feed before repeating a request. The agent will not repeat it automatically.',
    ]);
    expect(JSON.parse(files.read(record)!)).toEqual({ owner, at: now, offset: 13, pending: false });
    expect(restart.turns).toEqual([]);
    expect(restart.notices).toEqual([]);
  },
);
