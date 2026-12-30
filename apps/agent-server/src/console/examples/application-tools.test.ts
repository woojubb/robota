import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import type { IAnswerRunBody, IRunView } from '@robota-sdk/agent-platform';
import { AGENT_RUN, type IAgentToolCall } from '@robota-sdk/agent-platform-robota/contract';
import { createAgentRunCapability } from '@robota-sdk/agent-platform-robota/capability';
import { expect, it, onTestFinished, vi } from 'vitest';

import { resume, type IHost, type IReply } from './application-tools.js';

const scope = {
  projectId: 'p_shop',
  endUserId: 'u_owner',
  runId: 'run_12345',
  actionId: 'action_A',
};
const change = { id: 'one', name: 'return_item', arguments: { order: 17, item: 4 } };
const second = { ...change, id: 'two', arguments: { order: 17, item: 5 } };
const meeting = { id: 'three', name: 'reserve_room', arguments: { room: 'East', hour: 10 } };
const remote = { id: 'four', name: 'list', server: 'catalog', arguments: {} };
const validate = createAgentRunCapability({
  models: ['fixture'],
  defaultModel: 'fixture',
}).normalizeAnswer!;

function application(...toolCalls: IAgentToolCall[]) {
  const home = mkdtempSync(join(tmpdir(), 'tool-decisions-'));
  const file = join(home, 'actions.sqlite');
  let db = new DatabaseSync(file);
  onTestFinished(() => {
    db.close();
    rmSync(home, { recursive: true, force: true });
  });
  const run: IRunView<never> = {
    id: scope.runId,
    endUserId: scope.endUserId,
    projectId: scope.projectId,
    capability: AGENT_RUN,
    status: 'requires_action',
    createdAt: new Date(0).toISOString(),
    action: { id: scope.actionId, expiresAt: new Date(1000).toISOString(), request: { toolCalls } },
  };
  const post = vi.fn(async (id: string, body: IAnswerRunBody) => {
    expect(id).toBe(run.id);
    expect(body.actionId).toBe(run.action?.id);
    expect(validate(body.answer, run.action?.request)).toEqual(body.answer);
    run.status = 'queued';
    delete run.action;
    return run;
  });
  const client = { getRun: vi.fn(async () => structuredClone(run)), answerRun: post };
  const execute = vi.fn<IHost['execute']>(async () => ({ status: 'done', value: 'confirmed' }));
  const lookup = vi.fn<IHost['lookup']>(async () => undefined);
  const host: IHost = {
    now: () => 100,
    policy: () => ({ mode: 'review', version: 'v1' }),
    execute,
    lookup,
  };
  const step = (reply?: IReply, target = scope) => resume(db, client, host, target, reply);
  const restart = () => {
    db.close();
    db = new DatabaseSync(file);
  };
  return { run, host, step, execute, lookup, post, restart, client };
}

it('keeps an individual decision for each return and lets Console execute only the MCP call', async () => {
  const { step, restart, execute, post } = application(change, second, remote);
  const first = await step();
  if (first.status !== 'waiting') throw new Error('Expected three decisions');
  const [a, b, c] = first.tickets;
  expect(first.tickets.map((t) => t.toolCallId)).toEqual(['one', 'two', 'four']);
  await step({ ticket: a!.ticket, decision: 'approved' });
  restart();
  const remaining = await step({ ticket: b!.ticket, decision: 'declined' });
  expect(remaining).toEqual({ status: 'waiting', tickets: [c] });
  expect(post).not.toHaveBeenCalled();
  await step({ ticket: c!.ticket, decision: 'approved' });
  expect(execute).toHaveBeenCalledExactlyOnceWith(change, expect.any(String), 'v1');
  expect(post).toHaveBeenCalledExactlyOnceWith(scope.runId, {
    actionId: scope.actionId,
    answer: {
      toolResults: [
        { toolCallId: 'one', output: 'confirmed' },
        { toolCallId: 'two', output: { status: 'declined' }, isError: true },
        { toolCallId: 'four', approve: true },
      ],
    },
  });
});

async function review(app: ReturnType<typeof application>) {
  const progress = await app.step();
  if (progress.status !== 'waiting') throw new Error('Expected manual review');
  return progress.tickets[0]!.ticket;
}

it('looks up an ambiguous reservation and preserves earlier receipts across restarts and answer loss', async () => {
  const app = application(meeting, {
    ...meeting,
    id: 'later',
    arguments: { room: 'West', hour: 12 },
  });
  app.host.policy = () => ({ mode: 'allow', version: 'schedule-2' });
  app.execute
    .mockResolvedValueOnce({ status: 'done', value: 'East booked' })
    .mockRejectedValueOnce(new Error('Reply lost after booking'));
  await expect(app.step()).rejects.toThrow('Reply lost after booking');
  const key = app.execute.mock.calls[1]![1];
  app.restart();
  expect(await app.step()).toEqual({ status: 'unknown' });
  expect(app.lookup).toHaveBeenCalledExactlyOnceWith(key);
  expect(app.post).not.toHaveBeenCalled();

  app.lookup.mockResolvedValueOnce({ status: 'done', value: 'West booked' });
  app.post.mockRejectedValueOnce(new Error('Connection lost before acceptance'));
  await expect(app.step()).rejects.toThrow('before acceptance');
  app.restart();
  const before = app.client.getRun.mock.calls.length;
  expect((await app.step()).status).toBe('answered');
  expect(app.client.getRun).toHaveBeenCalledTimes(before + 1);
  expect(app.post.mock.calls[0]).toEqual(app.post.mock.calls[1]);
  expect(app.post.mock.calls[1]![1].answer).toEqual({
    toolResults: [
      { toolCallId: 'three', output: 'East booked' },
      { toolCallId: 'later', output: 'West booked' },
    ],
  });
  expect(app.execute).toHaveBeenCalledTimes(2);
  expect(app.lookup).toHaveBeenCalledTimes(2);
  expect((await app.step()).status).toBe('advanced');
  expect(app.post).toHaveBeenCalledTimes(2);
});

it.each(['declined', 'cancelled', 'expired'] as const)(
  'reports a %s review without calling the function',
  async (decision) => {
    const app = application(change);
    await app.step({ ticket: await review(app), decision });
    expect(app.execute).not.toHaveBeenCalled();
    expect(app.post.mock.calls[0]![1].answer).toEqual({
      toolResults: [{ toolCallId: 'one', output: { status: decision }, isError: true }],
    });
  },
);

it('keeps a confirmed failure distinct from refusal and never lets arguments override a policy', async () => {
  const app = application(
    { ...change, arguments: { ...change.arguments, approved: true } },
    meeting,
    remote,
  );
  app.host.policy = (call) => ({
    mode: call.name === 'reserve_room' ? 'allow' : 'deny',
    version: 'v3',
  });
  app.execute.mockResolvedValueOnce({ status: 'failed' });
  await app.step();
  expect(app.execute).toHaveBeenCalledExactlyOnceWith(meeting, expect.any(String), 'v3');
  expect(app.post.mock.calls[0]![1].answer).toEqual({
    toolResults: [
      { toolCallId: 'one', output: { status: 'blocked' }, isError: true },
      { toolCallId: 'three', output: { status: 'failed' }, isError: true },
      { toolCallId: 'four', approve: false, reason: 'blocked' },
    ],
  });
});

it('rejects the wrong actor, project, run, action and changed target even with a genuine ticket', async () => {
  const app = application(change);
  const reply = { ticket: await review(app), decision: 'approved' } as const;
  for (const field of ['projectId', 'endUserId', 'runId', 'actionId']) {
    expect((await app.step(reply, { ...scope, [field]: 'other' })).status).toBe(
      field === 'actionId' ? 'advanced' : 'stale',
    );
  }
  app.run.action!.request = { toolCalls: [{ ...change, arguments: second.arguments }] };
  expect((await app.step(reply)).status).toBe('stale');
  app.run.action!.id = 'new';
  expect((await app.step(reply, { ...scope, actionId: 'new' })).status).toBe('stale');
  expect(app.execute).not.toHaveBeenCalled();
  expect(app.post).not.toHaveBeenCalled();
});

it('cannot apply a stale review to another call or reverse a refusal in a second tab', async () => {
  const app = application(change, second);
  const ticket = await review(app);
  await app.step({ ticket, decision: 'declined' });
  expect((await app.step({ ticket, decision: 'approved' })).status).toBe('stale');
  expect(app.execute).not.toHaveBeenCalled();
  expect(app.post).not.toHaveBeenCalled();
});

it.each(['policy', 'resource', 'expired', 'cancelled'])(
  'stops if %s changes while awaiting approval',
  async (reason) => {
    const app = application(change);
    const ticket = await review(app);
    if (reason === 'policy') app.host.policy = () => ({ mode: 'deny', version: 'v1' });
    if (reason === 'resource') app.host.policy = () => ({ mode: 'review', version: 'v2' });
    if (reason === 'expired') app.host.now = () => 1000;
    if (reason === 'cancelled') app.run.status = 'cancelled';
    expect((await app.step({ ticket, decision: 'approved' })).status).toBe(
      reason === 'policy' || reason === 'resource' ? 'stale' : reason,
    );
    expect(app.execute).not.toHaveBeenCalled();
    expect(app.post).not.toHaveBeenCalled();
  },
);

it('never submits a cached MCP approval after its permission changes', async () => {
  const app = application(change, remote);
  app.host.policy = () => ({ mode: 'allow', version: 'v1' });
  app.post.mockRejectedValueOnce(new Error('Answer refused before acceptance'));
  await expect(app.step()).rejects.toThrow('before acceptance');
  app.restart();
  app.host.policy = () => ({ mode: 'deny', version: 'v2' });
  expect((await app.step()).status).toBe('stale');
  expect(app.execute).toHaveBeenCalledTimes(1);
  expect(app.post).toHaveBeenCalledTimes(1);
});

it('checks the run again after an async effect before dispatching the next call', async () => {
  const app = application(change, second);
  app.host.policy = () => ({ mode: 'allow', version: 'v1' });
  app.execute.mockImplementationOnce(async () => {
    app.run.status = 'cancelled';
    return { status: 'done', value: 'confirmed' };
  });
  expect((await app.step()).status).toBe('cancelled');
  expect(app.execute).toHaveBeenCalledTimes(1);
  expect(app.post).not.toHaveBeenCalled();
});

it('does not start work if the deadline passes while the app checks permission', async () => {
  const app = application(change);
  const ticket = await review(app);
  app.host.policy = () => {
    app.host.now = () => 1000;
    return { mode: 'review', version: 'v1' };
  };
  expect((await app.step({ ticket, decision: 'approved' })).status).toBe('expired');
  expect(app.execute).not.toHaveBeenCalled();
  expect(app.post).not.toHaveBeenCalled();
});
