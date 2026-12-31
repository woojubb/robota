/** What the client does about a call that gets no answer, and what it makes of one that is refused. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PlatformApiError, PlatformClient } from '../client/index.js';

type TAnswer = Response | Error;
const BODY = { capability: 'text.echo@1', request: { text: 'hi' } };
const LOST = new TypeError('network down');
const json = (body: unknown, status = 200) => Response.json(body, { status });
const refused = (code: string, status: number, detail = {}) =>
  json({ error: { code, message: code, ...detail } }, status);

/** A client whose calls are answered by these in turn; the last one answers all that follow. */
function reach(...answers: (TAnswer | (() => TAnswer))[]) {
  const calls: { call: string; body?: unknown; signal: AbortSignal | null | undefined }[] = [];
  const pauses: number[] = [];
  const client = new PlatformClient({
    baseUrl: 'https://platform.test',
    token: 'key',
    pause: async (ms) => void pauses.push(ms),
    fetch: (async (input: URL, init: RequestInit) => {
      calls.push({
        call: `${init.method} ${input.pathname}${input.search}`,
        ...(init.body ? { body: JSON.parse(String(init.body)) } : {}),
        signal: init.signal,
      });
      const next = answers.length > 1 ? answers.shift() : answers[0];
      const answer = typeof next === 'function' ? next() : next;
      if (answer instanceof Error || !answer) throw answer;
      return answer.clone();
    }) as typeof fetch,
  });
  return { client, calls, pauses, called: () => calls.map(({ call }) => call) };
}
const refusalOf = (work: Promise<unknown>): Promise<PlatformApiError> =>
  work.then(
    () => Promise.reject(new Error('not refused')),
    (error: PlatformApiError) => error,
  );

afterEach(() => vi.restoreAllMocks());

it('never follows a redirect or accepts an ambiguous remote browser policy', async () => {
  const replies = [
    Response.redirect('https://elsewhere.test/'),
    json({ network: 'web' }, 202),
    json({ network: 'all' }),
    json({ network: 'web', extra: true }),
    json({}),
    json(null),
  ];
  for (const reply of replies) {
    const request = vi.fn(async () => reply.clone());
    const client = new PlatformClient({ baseUrl: 'https://platform.test', fetch: request });
    await expect(client.remoteBrowserNetwork()).rejects.toBeInstanceOf(PlatformApiError);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      new URL('https://platform.test/v1/project/remote-browser'),
      expect.objectContaining({ method: 'GET', redirect: 'manual' }),
    );
  }
});

it('omits absent resource filters on both routes and passes supplied values to the server', async () => {
  const { client, called } = reach(json({ rows: [] }));
  const dates = { from: '2026-12-01', to: '2026-12-31' };
  const all = { ...dates, service: undefined, action: undefined };
  await client.resourceUsage(all);
  await client.projectResourceUsage('p_1', all);
  await client.resourceUsage({ ...all, service: 'web' });
  await client.projectResourceUsage('p_1', { ...all, action: '' });
  const period = '?from=2026-12-01&to=2026-12-31';
  expect(called()).toEqual([
    `GET /v1/usage/resources${period}`,
    `GET /v1/projects/p_1/usage/resources${period}`,
    `GET /v1/usage/resources${period}&service=web`,
    `GET /v1/projects/p_1/usage/resources${period}&action=`,
  ]);
});

describe('a refusal', () => {
  it('for a limit says which one and when it starts over', async () => {
    const detail = { reason: 'project-units', resetsAt: '2026-12-20T00:00:00.000Z' };
    const { client } = reach(refused('quota_exceeded', 429, detail));
    const error = await refusalOf(client.putRun('run-00000001', BODY));
    expect(error).toBeInstanceOf(PlatformApiError);
    expect(error).toMatchObject({ code: 'quota_exceeded', status: 429, ...detail });
  });

  it('takes only words for them, whatever stands in the body', async () => {
    for (const odd of [{ reason: 5, resetsAt: {} }, { resetsAt: null }, {}]) {
      const error = await refusalOf(reach(refused('quota_exceeded', 429, odd)).client.usage());
      expect([error.code, error.reason, error.resetsAt]).toEqual([
        'quota_exceeded',
        undefined,
        undefined,
      ]);
    }
  });

  it('is told apart from a server that says nothing of use or cannot be reached', async () => {
    const said = [
      [new Response('<html>', { status: 502 }), 'internal', 502],
      [new Response('<html>'), 'internal', 200],
      [LOST, 'network', 0],
    ] as const;
    for (const [answer, code, status] of said)
      expect(await refusalOf(reach(answer).client.getRun('run-00000001'))).toMatchObject({
        name: 'PlatformApiError',
        code,
        status,
      });
  });

  it('is a lost connection too when the answer breaks off', async () => {
    const broken = () =>
      new Response(new ReadableStream({ start: (stream) => stream.error(new Error('gone')) }));
    const { client } = reach(broken);
    expect(await refusalOf(client.usage())).toMatchObject({ code: 'network', status: 0 });
  });
});

describe('the time of a call', () => {
  it('is bounded, and longer by what the server was asked to wait', async () => {
    const limits: number[] = [];
    const real = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      limits.push(ms);
      return real(ms);
    });
    const { client, calls } = reach(json({ id: 'run-00000001', status: 'running' }));
    await client.putRun('run-00000001', BODY);
    await client.getRun('run-00000001', 20);
    await client.getProjectRun('p_1', 'run-00000001', 20);
    expect(limits).toEqual([15_000, 35_000, 35_000]);
    expect(calls.every(({ signal }) => signal instanceof AbortSignal)).toBe(true);
  });

  it('that runs out is a server that could not be reached', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
    const client = new PlatformClient({
      baseUrl: 'https://platform.test',
      pause: () => Promise.resolve(),
      fetch: ((_input: URL, { signal }: RequestInit) =>
        Promise.reject(signal?.reason as Error)) as typeof fetch,
    });
    expect(await refusalOf(client.usage())).toMatchObject({ code: 'network', status: 0 });
  });
});

describe('a call that got no answer', () => {
  const run = json({ id: 'run-00000001', status: 'queued' });

  it('is made once more, after a pause, when it names what it is about or only reads', async () => {
    const repeated = [
      (client: PlatformClient) => client.putRun('run-00000001', BODY),
      (client: PlatformClient) => client.putProjectRun('p_1', 'run-00000001', BODY),
      (client: PlatformClient) => client.getRun('run-00000001'),
      (client: PlatformClient) => client.cancelRun('run-00000001'),
      (client: PlatformClient) => client.usage(),
    ];
    for (const call of repeated)
      for (const failure of [LOST, refused('internal', 500), new Response('', { status: 502 })]) {
        const { client, calls, pauses } = reach(failure, run);
        await call(client);
        expect(calls).toHaveLength(2);
        expect(calls[1]).toEqual({ ...calls[0], signal: calls[1]?.signal });
        expect(pauses).toEqual([500]);
      }
  });

  it('requires a retirement receipt that says whether a run was present', async () => {
    for (const failure of [LOST, refused('internal', 500)]) {
      const retry = reach(failure, json({ present: false }));
      expect(await retry.client.retireRun('run-00000001', BODY)).toEqual({ present: false });
      expect(retry.calls).toHaveLength(2);
      expect(retry.pauses).toEqual([500]);
    }
    const good = reach(json({ present: false }));
    expect(await good.client.retireRun('run-00000001', BODY)).toEqual({ present: false });
    expect(good.calls[0]).toMatchObject({
      call: 'POST /v1/runs/run-00000001/retire',
      body: { submission: BODY },
    });
    for (const malformed of [{}, { present: 0 }, null])
      await expect(
        reach(json(malformed)).client.retireRun('run-00000001', BODY),
      ).rejects.toMatchObject({ code: 'internal' });
  });

  it('is given up after the second time', async () => {
    const { client, calls } = reach(LOST);
    expect((await refusalOf(client.putRun('run-00000001', BODY))).code).toBe('network');
    expect(calls).toHaveLength(2);
  });

  it('is not made again when a second one would do something a second time', async () => {
    const once = [
      (client: PlatformClient) => client.createProject('One'),
      (client: PlatformClient) => client.issueKey('p_1', 'server'),
      (client: PlatformClient) => client.putWebhook('p_1', { url: 'https://a.test' }),
      (client: PlatformClient) => client.openSession('ann@example.com', 'a password'),
    ];
    for (const call of once) {
      const { client, calls } = reach(LOST);
      expect((await refusalOf(call(client))).code).toBe('network');
      expect(calls).toHaveLength(1);
    }
  });

  it('is not made again when it was refused, nor when it had waited already', async () => {
    const busy = reach(refused('quota_exceeded', 429));
    await refusalOf(busy.client.putRun('run-00000001', BODY));
    expect(busy.calls).toHaveLength(1);
    const waited = reach(LOST);
    await refusalOf(waited.client.getRun('run-00000001', 20));
    expect(waited.calls).toHaveLength(1);
  });

  it('does not end the wait for a run, unless it happens twice', async () => {
    const working = json({ id: 'run-00000001', status: 'running' });
    const done = json({ id: 'run-00000001', status: 'succeeded' });
    const { client } = reach(working, LOST, working, LOST, done);
    expect((await client.runToCompletion('run-00000001', BODY)).status).toBe('succeeded');
    const away = reach(working, LOST);
    expect((await refusalOf(away.client.waitForRun('run-00000001'))).code).toBe('network');
    expect(away.calls).toHaveLength(3);
  });
});

describe('an answer', () => {
  const body = { actionId: 'act_1', answer: { ok: true } };
  const conflict = refused('run_conflict', 409);
  const moved = json({ id: 'run-00000001', status: 'running' });
  const answers = [
    ['/v1/runs/run-00000001', (client: PlatformClient) => client.answerRun('run-00000001', body)],
    [
      '/v1/projects/p_1/runs/run-00000001',
      (client: PlatformClient) => client.answerProjectRun('p_1', 'run-00000001', body),
    ],
  ] as const;

  it('that was taken although its receipt was lost is one, and the run tells', async () => {
    for (const [path, answer] of answers) {
      const { client, called } = reach(LOST, conflict, moved);
      expect(await answer(client)).toEqual({ id: 'run-00000001', status: 'running' });
      expect(called()).toEqual([`POST ${path}/answer`, `POST ${path}/answer`, `GET ${path}`]);
    }
  });

  it('finds an accepted answer after both repeatable sends lose their receipts', async () => {
    for (const [path, answer] of answers) {
      const { client, called } = reach(LOST, LOST, moved);
      expect(await answer(client)).toEqual({ id: 'run-00000001', status: 'running' });
      expect(called()).toEqual([`POST ${path}/answer`, `POST ${path}/answer`, `GET ${path}`]);
    }
  });

  it('keeps the unanswered fault when observing the run also fails', async () => {
    const { client, called } = reach(LOST, refused('internal', 502), LOST);
    expect(await refusalOf(client.answerRun('run-00000001', body))).toMatchObject({
      code: 'internal',
      status: 502,
    });
    expect(called()).toEqual([
      'POST /v1/runs/run-00000001/answer',
      'POST /v1/runs/run-00000001/answer',
      'GET /v1/runs/run-00000001',
      'GET /v1/runs/run-00000001',
    ]);
  });

  it('that somebody else gave first, or that came after the end, goes by the run too', async () => {
    const asksMore = { id: 'run-00000001', status: 'requires_action', action: { id: 'act_2' } };
    const over = { id: 'run-00000001', status: 'failed', error: { code: 'expired', message: '' } };
    for (const now of [asksMore, over])
      expect(await reach(conflict, json(now)).client.answerRun('run-00000001', body)).toEqual(now);
  });

  it('that the run still waits for was refused', async () => {
    const waits = { id: 'run-00000001', status: 'requires_action', action: { id: 'act_1' } };
    const { client } = reach(conflict, json(waits));
    expect((await refusalOf(client.answerRun('run-00000001', body))).code).toBe('run_conflict');
  });

  it('that is refused for another reason stays refused, and nothing is read', async () => {
    const { client, calls } = reach(refused('invalid_request', 400), moved);
    expect((await refusalOf(client.answerRun('run-00000001', body))).code).toBe('invalid_request');
    expect(calls).toHaveLength(1);
  });
});

describe('running to the end', () => {
  const asks = (id: string) =>
    json({ id: 'run-00000001', status: 'requires_action', action: { id, request: { n: id } } });
  const done = json({ id: 'run-00000001', status: 'succeeded' });

  it('answers what the run asks, as often as it asks, and waits in between', async () => {
    const { client, calls } = reach(
      asks('act_1'),
      json({ id: 'run-00000001', status: 'running' }),
      asks('act_2'),
      done,
    );
    const run = await client.runToCompletion('run-00000001', BODY, {
      answer: ({ action }) => Promise.resolve({ was: action?.request }),
    });
    expect(run.status).toBe('succeeded');
    expect(calls.map(({ call, body }) => [call, body])).toEqual([
      ['PUT /v1/runs/run-00000001', BODY],
      ['POST /v1/runs/run-00000001/answer', { actionId: 'act_1', answer: { was: { n: 'act_1' } } }],
      ['GET /v1/runs/run-00000001?wait=20', undefined],
      ['POST /v1/runs/run-00000001/answer', { actionId: 'act_2', answer: { was: { n: 'act_2' } } }],
    ]);
  });

  it('answers a project’s run where it belongs, and one that was submitted before', async () => {
    const answer = () => ({ ok: true });
    const owned = reach(asks('act_1'), done);
    await owned.client.runInProject('p_1', 'run-00000001', BODY, { answer });
    expect(owned.called()[1]).toBe('POST /v1/projects/p_1/runs/run-00000001/answer');
    const waiting = reach(asks('act_1'), done);
    await waiting.client.waitForRun('run-00000001', { answer });
    expect(waiting.called()[1]).toBe('POST /v1/runs/run-00000001/answer');
  });

  it('gives the run back when it asks and nobody here answers', async () => {
    const run = await reach(asks('act_1')).client.runToCompletion('run-00000001', BODY);
    expect(run.status).toBe('requires_action');
  });

  it('that takes longer than it may is no lost connection, and what fails in between fails it', async () => {
    const working = json({ id: 'run-00000001', status: 'running' });
    const late = reach(working).client.waitForRun('run-00000001', { timeoutMs: -1 });
    expect(await refusalOf(late)).toMatchObject({ code: 'timeout', status: 0 });
    const own = new Error('the tool broke');
    const answer = () => Promise.reject(own);
    const { client } = reach(asks('act_1'));
    expect(await refusalOf(client.waitForRun('run-00000001', { answer }))).toBe(own);
  });
});

describe('deleting the runs of an end user', () => {
  it('goes on until there are no more, and says what is still ending', async () => {
    const { client, called } = reach(
      json({ deleted: 200, stopping: 1, more: true }),
      json({ deleted: 12, stopping: 1, more: false }),
    );
    expect(await client.deleteEndUserRuns('u_ann')).toEqual({
      deleted: 212,
      stopping: 1,
      more: false,
    });
    expect(called()).toEqual(Array(2).fill('DELETE /v1/end-users/u_ann/runs'));
  });

  it('is bounded, and then says that there are more', async () => {
    const { client, calls } = reach(json({ deleted: 200, stopping: 0, more: true }));
    expect((await client.deleteEndUserRuns('u_ann')).more).toBe(true);
    expect(calls).toHaveLength(50);
  });

  it('never takes an unclear answer for a deletion', async () => {
    for (const unclear of [json({}), json({ deleted: 1 }), json(null)]) {
      const { client } = reach(unclear);
      expect((await refusalOf(client.deleteEndUserRuns('u_ann'))).code).toBe('internal');
      expect((await refusalOf(client.deleteRun('run-00000001'))).code).toBe('internal');
    }
  });
});
