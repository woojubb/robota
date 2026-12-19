import { describe, expect, it } from 'vitest';

import { LIMITS } from '../../shared/contract';
import {
  START,
  harness,
  makeAgent,
  newTurnId,
  publishAgent,
  type IHarness,
  type TAny,
} from './helpers';

const DAY = 86_400_000;
const OPERATOR = { authorization: 'Bearer operator-token-value' };
const SEARCH = { name: 'search_knowledge', arguments: { query: 'hours' } };
const LEAVE = (args: Record<string, unknown>) => ({ name: 'leave_message', arguments: args });
const GOOD = { name: 'Jo', contact: 'jo@x.com', note: 'Please call me' };

async function setup(options: Parameters<typeof harness>[0] = {}) {
  const h = harness(options);
  const cookie = await h.signIn('owner@x.com');
  const agent = await makeAgent(h, cookie, { name: 'Mina' });
  await publishAgent(h, cookie, agent.id);
  await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
    cookie,
    body: { title: 'Hours', text: 'We open at eight in the morning.' },
  });
  let n = 0;
  const say = (text: string, conversationId?: string) => {
    n += 1;
    return h.call('POST', `/api/public/${agent.slug}/messages`, {
      body: { text, turnId: newTurnId(), ...(conversationId ? { conversationId } : {}) },
      headers: { 'cf-connecting-ip': `10.0.${Math.floor(n / 250)}.${n % 250}` },
    });
  };
  const read = (id: string) => h.call('GET', `/api/turns/${id}`);
  const decide = (id: string, body: unknown) =>
    h.call('POST', `/api/turns/${id}/decision`, { body });
  const operator = (method: string, path: string, body?: unknown) =>
    h.call(method, path, {
      origin: false,
      headers: OPERATOR,
      ...(body === undefined ? {} : { body }),
    });
  return { h, cookie, agent, say, read, decide, operator };
}
const count = (h: IHarness, table: string) =>
  (h.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe('the mail everyone shares', () => {
  const limiter = (calls: string[], allow: () => boolean) => ({
    limit: async ({ key }: { key: string }) => {
      calls.push(key);
      return { success: allow() };
    },
  });
  const ask = (h: IHarness, email = 'a@x.com') =>
    h.call('POST', '/api/session/code', { body: { email, locale: 'en' } });

  it('is spent only for a mail that goes out', async () => {
    const calls: string[] = [];
    const h = harness({
      limiters: { signIn: limiter([], () => true), mail: limiter(calls, () => true) },
    });
    await ask(h);
    expect(calls).toHaveLength(1);
    await ask(h);
    expect(calls).toHaveLength(1);
    expect(h.mails).toHaveLength(1);
    await ask(h, 'not-an-address');
    expect(calls).toHaveLength(1);
  });

  it('is not spent for an address that may not sign up', async () => {
    const calls: string[] = [];
    const h = harness({
      signUp: false,
      limiters: { signIn: limiter([], () => true), mail: limiter(calls, () => true) },
    });
    expect((await ask(h, 'stranger@x.com')).status).toBe(202);
    expect(calls).toEqual([]);
    expect(h.mails).toHaveLength(0);
  });

  it('gives the code and its count back when the allowance is out', async () => {
    let allow = false;
    const h = harness({
      limiters: { signIn: limiter([], () => true), mail: limiter([], () => allow) },
    });
    expect((await ask(h)).body.error.code).toBe('rate_limited');
    expect(count(h, 'codes')).toBe(0);
    expect(h.mails).toHaveLength(0);
    allow = true;
    expect((await ask(h)).status).toBe(202);
    expect(h.mails).toHaveLength(1);
  });

  it('is told truthfully when sending fails, and the code and its count are given back', async () => {
    let fail = true;
    const h = harness({
      send: async (mail) => {
        if (fail) throw new Error('no route');
        h.mails.push(mail);
      },
    });
    const failed = await ask(h);
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('unavailable');
    expect(count(h, 'codes')).toBe(0);
    const days = h.db.prepare('SELECT SUM(count) AS n FROM code_days').get() as { n: number };
    expect(days.n).toBe(0);
    fail = false;
    expect((await ask(h)).status).toBe(202);
    expect(h.mails).toHaveLength(1);
  });
});

describe('reports', () => {
  const report = (h: IHarness, slug: string, detail = 'looks wrong', ip = 1) =>
    h.call('POST', `/api/public/${slug}/reports`, {
      body: { reason: 'deceptive', detail },
      headers: { 'cf-connecting-ip': `203.0.113.${ip}` },
    });

  it('are all kept, with the agent as it was, whatever the day’s count of mails', async () => {
    const { h, agent, cookie, operator } = await setup();
    h.mails.length = 0;
    for (let i = 0; i < 13; i += 1)
      expect((await report(h, agent.slug, `r${i}`, i + 1)).status).toBe(202);
    expect(h.mails).toHaveLength(10);
    expect(count(h, 'reports')).toBe(13);
    await h.call('PATCH', `/api/agents/${agent.id}`, { cookie, body: { name: 'Changed' } });
    const listed = await operator('GET', '/api/operator/reports');
    expect(listed.body.reports).toHaveLength(13);
    expect(listed.body.reports[0]).toMatchObject({
      slug: agent.slug,
      agentName: 'Mina',
      greeting: expect.stringContaining('Mina'),
      reason: 'deceptive',
    });
    expect(listed.body.reports[0].ownerId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  });

  it('are taken for an agent published in the last thirty days, and not older', async () => {
    const { h, agent, cookie } = await setup();
    await h.call('PUT', `/api/agents/${agent.id}/published`, {
      cookie,
      body: { published: false },
    });
    h.clock.now += 29 * DAY;
    expect((await report(h, agent.slug)).status).toBe(202);
    h.clock.now += 2 * DAY;
    expect((await report(h, agent.slug)).status).toBe(404);
    expect((await report(h, 'zzzzzzzzzz')).status).toBe(404);
  });

  it('name the owner and how to act in the mail to the operator', async () => {
    const { h, agent } = await setup();
    h.mails.length = 0;
    await report(h, agent.slug);
    const mail = h.mails[0];
    const stored = h.db.prepare('SELECT owner_id FROM reports').get() as { owner_id: string };
    expect(mail?.text).toContain(stored.owner_id);
    expect(mail?.text).toMatch(/operator routes/u);
  });

  it('name the agent at the service’s own address, wherever it was reported', async () => {
    const { h, agent } = await setup();
    h.mails.length = 0;
    await h.api(
      new Request(`https://former.test/api/public/${agent.slug}/reports`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
        body: JSON.stringify({ reason: 'deceptive', detail: 'x' }),
      }),
    );
    await Promise.all(h.background);
    expect(h.mails[0]?.text).toContain(`${h.deps.publicUrl}/a/${agent.slug}`);
    expect(h.mails[0]?.text).not.toContain('former.test');
  });

  it('are listed in pages, newest first, for the operator only', async () => {
    const { h, agent, operator } = await setup();
    for (let i = 0; i < 55; i += 1) {
      h.clock.now += 1000;
      await report(h, agent.slug, `r${i}`, i + 1);
    }
    const first = await operator('GET', '/api/operator/reports');
    expect(first.body.reports).toHaveLength(50);
    expect(first.body.reports[0].detail).toBe('r54');
    const next = await operator('GET', `/api/operator/reports?before=${first.body.next}`);
    expect(next.body.reports.map((entry: TAny) => entry.detail)).toEqual([
      'r4',
      'r3',
      'r2',
      'r1',
      'r0',
    ]);
    expect((await h.call('GET', '/api/operator/reports', { origin: false })).status).toBe(403);
  });
});

describe('what the operator does', () => {
  it('takes an owner down by id, also when the reported agent is already deleted', async () => {
    const { h, agent, cookie, operator } = await setup();
    await h.call('POST', `/api/public/${agent.slug}/reports`, {
      body: { reason: 'harmful', detail: 'x' },
    });
    const ownerId = (h.db.prepare('SELECT owner_id FROM reports').get() as TAny).owner_id;
    await h.call('DELETE', `/api/agents/${agent.id}`, { cookie });
    const other = await makeAgent(h, cookie, { name: 'Later' });
    await publishAgent(h, cookie, other.id);
    expect((await h.call('GET', `/api/public/${other.slug}`)).status).toBe(200);
    expect(
      (await operator('POST', `/api/operator/owners/${ownerId}`, { suspended: true })).body,
    ).toEqual({
      owner: ownerId,
      suspended: true,
    });
    expect((await h.call('GET', `/api/public/${other.slug}`)).status).toBe(404);
    expect(
      (await operator('POST', '/api/operator/owners/nobody', { suspended: true })).status,
    ).toBe(404);
    await operator('POST', `/api/operator/owners/${ownerId}`, { suspended: false });
    expect((await h.call('GET', `/api/public/${other.slug}`)).status).toBe(200);
  });

  it('keeps a suspended owner out of the try-out', async () => {
    const { h, agent, cookie, operator } = await setup();
    await operator('POST', `/api/operator/agents/${agent.slug}`, { suspended: true, owner: true });
    const tried = await h.call('POST', `/api/agents/${agent.id}/try`, {
      cookie,
      body: { text: 'hi' },
    });
    expect(tried.status).toBe(403);
    expect(h.platform.state.putCalls).toBe(0);
  });

  it('reads and deletes a conversation by address and id, or lists them by time', async () => {
    const { h, agent, say, read, operator } = await setup();
    const sent = await say('A private question');
    await read(sent.body.id);
    const from = new Date(START - 1000).toISOString();
    const to = new Date(START + 1000).toISOString();
    const listed = await operator(
      'GET',
      `/api/operator/agents/${agent.slug}/conversations?from=${from}&to=${to}`,
    );
    expect(listed.body.conversations.map((c: TAny) => c.id)).toEqual([sent.body.conversationId]);
    const one = await operator(
      'GET',
      `/api/operator/agents/${agent.slug}/conversations/${sent.body.conversationId}`,
    );
    expect(one.body.turns[0]).toMatchObject({ text: 'A private question' });
    expect(
      (await operator('GET', `/api/operator/agents/${agent.slug}/conversations?from=x&to=y`))
        .status,
    ).toBe(400);
    const gone = await operator(
      'DELETE',
      `/api/operator/agents/${agent.slug}/conversations/${sent.body.conversationId}`,
    );
    expect(gone.status).toBe(200);
    expect(count(h, 'conversations')).toBe(0);
    expect(count(h, 'turns')).toBe(0);
    expect(
      (
        await operator(
          'DELETE',
          `/api/operator/agents/${agent.slug}/conversations/${sent.body.conversationId}`,
        )
      ).status,
    ).toBe(404);
  });

  it('is for the operator alone, whatever the route', async () => {
    const { h, agent } = await setup();
    for (const [method, path] of [
      ['POST', '/api/operator/owners/x'],
      ['GET', '/api/operator/reports'],
      ['GET', `/api/operator/agents/${agent.slug}/conversations?from=0&to=1`],
      ['GET', `/api/operator/agents/${agent.slug}/conversations/x`],
      ['DELETE', `/api/operator/agents/${agent.slug}/conversations/x`],
      ['POST', '/api/operator/restore'],
    ] as const) {
      const r = await h.call(method, path, {
        origin: false,
        body: method === 'GET' ? undefined : {},
      });
      expect(r.status, `${method} ${path}`).toBe(403);
    }
  });
});

describe('restoring the data', () => {
  it('only says what it would do until it is told the exact words', async () => {
    const calls: unknown[] = [];
    const { h, operator } = await setup({
      restore: async (to) => {
        calls.push(to);
        return { undo: 'bookmark-to-undo' };
      },
    });
    const to = new Date(START - 10 * 60_000).toISOString();
    const plan = await operator('POST', '/api/operator/restore', { to });
    expect(plan.body).toMatchObject({ restored: false, to, confirm: `restore all data to ${to}` });
    expect(calls).toEqual([]);
    const wrong = await operator('POST', '/api/operator/restore', { to, confirm: 'yes' });
    expect(wrong.body.restored).toBe(false);
    expect(calls).toEqual([]);
    const done = await operator('POST', '/api/operator/restore', {
      to,
      confirm: plan.body.confirm,
    });
    expect(done.body).toEqual({ restored: true, to, undo: 'bookmark-to-undo' });
    expect(calls).toEqual([{ at: Date.parse(to) }]);
    expect(h.logs.some((entry) => entry.event === 'restored')).toBe(true);
  });

  it('refuses a time that is in the future, too recent, too old or not a time', async () => {
    const { operator } = await setup({ restore: async () => ({ undo: 'x' }) });
    for (const to of [
      new Date(START + 60_000).toISOString(),
      new Date(START - 5_000).toISOString(),
      new Date(START - 40 * DAY).toISOString(),
      'yesterday',
    ])
      expect((await operator('POST', '/api/operator/restore', { to })).status, to).toBe(400);
    expect((await operator('POST', '/api/operator/restore', {})).status).toBe(400);
  });

  it('is unavailable where nothing can be restored', async () => {
    const { operator } = await setup();
    const to = new Date(START - 10 * 60_000).toISOString();
    const r = await operator('POST', '/api/operator/restore', {
      to,
      confirm: `restore all data to ${to}`,
    });
    expect(r.status).toBe(503);
  });
});

describe('when the model cannot answer', () => {
  it('pauses on a spent budget, gives the message back and tells the operator once a day', async () => {
    const { h, agent, say, read, cookie } = await setup();
    h.platform.state.script = () => [{ fail: 'internal', reason: 'agent.run/model-billing' }];
    h.mails.length = 0;
    for (let i = 0; i < 3; i += 1) {
      const sent = await say(`m${i}`);
      expect((await read(sent.body.id)).body).toMatchObject({ status: 'failed', error: 'paused' });
    }
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(1);
    expect(h.mails[0]?.subject).toContain('model-billing');
    expect((await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.messagesToday).toBe(0);
    expect(
      count(h, 'visitor_daily') === 0 ||
        (h.db.prepare('SELECT SUM(messages) AS n FROM visitor_daily').get() as TAny).n === 0,
    ).toBe(true);
    h.clock.now += DAY;
    const next = await say('tomorrow');
    await read(next.body.id);
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(2);
  });

  it('treats a refused key like a spent budget, and each cause on its own', async () => {
    const { h, say, read } = await setup();
    h.mails.length = 0;
    h.platform.state.script = () => [
      { fail: 'internal', reason: 'agent.run/model-authentication' },
    ];
    expect((await read((await say('a')).body.id)).body.error).toBe('paused');
    h.platform.state.script = () => [{ fail: 'internal', reason: 'agent.run/model-billing' }];
    expect((await read((await say('b')).body.id)).body.error).toBe('paused');
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(2);
  });

  it('tells the operator after ten failures in a row of another cause, and gives each message back', async () => {
    const { h, agent, say, read, cookie } = await setup();
    h.platform.state.script = () => [{ fail: 'internal', reason: 'agent.run/model-server-error' }];
    h.mails.length = 0;
    for (let i = 0; i < 9; i += 1) await read((await say(`m${i}`)).body.id);
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(0);
    for (let i = 0; i < 3; i += 1) await read((await say(`n${i}`)).body.id);
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(1);
    expect((await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.messagesToday).toBe(0);
  });

  it('counts an answer between failures, so a few failures spread out say nothing', async () => {
    const { h, say, read } = await setup();
    h.mails.length = 0;
    for (let round = 0; round < 3; round += 1) {
      h.platform.state.script = () => [
        { fail: 'internal', reason: 'agent.run/model-server-error' },
      ];
      for (let i = 0; i < 5; i += 1) await read((await say(`f${round}${i}`)).body.id);
      h.platform.state.script = () => [{ output: 'Fine.' }];
      await read((await say(`ok${round}`)).body.id);
    }
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(0);
  });
});

describe('a run that used up its allowance', () => {
  it('is the service’s day for the visitor, given back, and no fault for the operator', async () => {
    const { h, agent, cookie, say, read } = await setup();
    h.platform.state.script = () => [{ fail: 'unit_limit', reason: 'agent.run/unit-limit' }];
    h.mails.length = 0;
    for (let i = 0; i < 12; i += 1) {
      const done = await read((await say(`m${i}`)).body.id);
      expect(done.body).toMatchObject({ status: 'failed', error: 'service_daily_limit' });
    }
    expect(h.mails.filter((mail) => mail.to === 'operator@mail.test')).toHaveLength(0);
    expect((await h.call('GET', `/api/agents/${agent.id}`, { cookie })).body.messagesToday).toBe(0);
  });

  it('is told to write only the answer, nothing before a search', async () => {
    const { h, say } = await setup();
    await say('hello');
    const instructions: string = [...h.platform.runs.values()].pop()?.request.instructions;
    expect(instructions).toMatch(/Write nothing before you search/u);
  });
});

describe('names that pass for the service', () => {
  it.each([
    'Robota',
    'ROBOTA support',
    'r o b o t a',
    'R.o.b.o.t.a',
    'R0b0ta',
    'rob0ta',
    'Rоbоta',
    'Robota-Desk',
    'R\u03bfbota',
    '\uB85C\uBCF4\uD0C0',
    '\uB85C \uBCF4 \uD0C0 \uC9C0\uC6D0',
  ])('refuses %s', async (name) => {
    const { h, cookie } = await setup();
    const r = await h.call('POST', '/api/agents', {
      cookie,
      body: { name, purpose: 'x', locale: 'en' },
    });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('name_reserved');
  });

  it('refuses a rename to one, and lets ordinary names through', async () => {
    const { h, cookie, agent } = await setup();
    const patched = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { name: 'Robota' },
    });
    expect(patched.body.error.code).toBe('name_reserved');
    for (const name of ['Roboto Cafe', 'Robot repair', 'Rob and Tina', 'Mina']) {
      const ok = await h.call('PATCH', `/api/agents/${agent.id}`, { cookie, body: { name } });
      expect(ok.status, name).toBe(200);
    }
  });

  it('is told in the code mail never to give the code to anyone', async () => {
    const h = harness();
    await h.call('POST', '/api/session/code', { body: { email: 'a@x.com', locale: 'en' } });
    expect(h.mails[0]?.text).toMatch(/Never type this code into a chat or give it to anyone/u);
    await h.call('POST', '/api/session/code', { body: { email: 'b@x.com', locale: 'ko' } });
    expect(h.mails[1]?.text.length).toBeGreaterThan(20);
  });
});

describe('a message for the owner', () => {
  const script =
    (draft: Record<string, unknown> = GOOD) =>
    () => [{ calls: [SEARCH, LEAVE(draft)] }, { output: 'I passed it on.' }];

  it('is told to the agent as it was sent', async () => {
    const { h, say, read, decide } = await setup();
    h.platform.state.script = script();
    const sent = await say('hi');
    await read(sent.body.id);
    await decide(sent.body.id, { approve: true, note: 'Edited note' });
    const answer = h.platform.runs
      .get(sent.body.id)
      ?.answered[0]?.toolResults.find((result) => result.output?.includes('was sent'));
    expect(answer?.output).toContain(
      JSON.stringify({ name: 'Jo', contact: 'jo@x.com', note: 'Edited note' }),
    );
  });

  it('stays in what the agent knows of the conversation when the turn failed afterwards', async () => {
    const { h, say, read, decide } = await setup();
    h.platform.state.script = script();
    const sent = await say('please tell the owner');
    await read(sent.body.id);
    h.platform.state.onAnswer = (id) => h.platform.state.expired.add(id);
    const failed = await decide(sent.body.id, { approve: true });
    expect(failed.body.status).toBe('failed');
    expect(failed.body.steps).toContainEqual({ kind: 'message', sent: true });
    h.platform.state.onAnswer = undefined;
    h.platform.state.script = () => [{ output: 'Anything else?' }];
    const next = await say('thanks', sent.body.conversationId);
    expect(next.status).toBe(202);
    const input: string = [...h.platform.runs.values()].pop()?.request.input;
    expect(input).toContain('"event":"message_sent"');
    expect(input).toContain('jo@x.com');
    expect(input).toContain('please tell the owner');
  });

  it('keeps nothing of a draft that is declined', async () => {
    const { h, say, read, decide } = await setup();
    h.platform.state.script = script();
    const sent = await say('hi');
    await read(sent.body.id);
    expect((await decide(sent.body.id, { approve: false })).body.status).toBe('done');
    const turn = h.db
      .prepare('SELECT draft, decision FROM turns WHERE id = ?')
      .get(sent.body.id) as TAny;
    expect(turn.draft).toBeNull();
    expect(JSON.parse(turn.decision)).toEqual(
      expect.objectContaining({ approve: false, name: '', contact: '', note: '' }),
    );
    expect(JSON.stringify(h.db.prepare('SELECT * FROM turns').all())).not.toContain('jo@x.com');
    expect(count(h, 'left_messages')).toBe(0);
  });

  it('may be as long as a message, and a longer draft is shortened onto the card', async () => {
    const { h, say, read, decide } = await setup();
    expect(LIMITS.noteChars).toBe(2_000);
    h.platform.state.script = script({ ...GOOD, note: 'n'.repeat(5_000) });
    const sent = await say('hi');
    const held = await read(sent.body.id);
    expect(held.body.status).toBe('confirm');
    expect(held.body.draft.note).toHaveLength(LIMITS.noteChars);
    expect((await decide(sent.body.id, { approve: true })).body.status).toBe('done');
    const stored = h.db.prepare('SELECT note FROM left_messages').get() as { note: string };
    expect(stored.note).toHaveLength(LIMITS.noteChars);
  });

  it('needs a way to reach the visitor that is one', async () => {
    const { h, say, read, decide } = await setup();
    for (const contact of ['not provided', 'n/a', 'none', 'unknown', '-']) {
      h.platform.state.script = script({ ...GOOD, contact });
      const sent = await say(`hi ${contact}`);
      expect((await read(sent.body.id)).body.status, contact).toBe('done');
      const results = h.platform.runs.get(sent.body.id)?.answered[0]?.toolResults ?? [];
      expect(
        results.some((result) => result.isError),
        contact,
      ).toBe(true);
    }
    for (const contact of [
      'jo@x.com',
      '010 1234 5678',
      '+44 20 7946 0958',
      'find me @mina_jo',
      'I will find you',
    ]) {
      h.platform.state.script = script({ ...GOOD, contact });
      const sent = await say(`hello ${contact}`);
      expect((await read(sent.body.id)).body.status, contact).toBe('confirm');
    }
    h.platform.state.script = script();
    const sent = await say('and last');
    await read(sent.body.id);
    expect((await decide(sent.body.id, { approve: true, contact: 'n/a' })).status).toBe(400);
  });
});

describe('long answers', () => {
  it('pass on the mark of a cut reply', async () => {
    const { h, say, read, cookie, agent } = await setup();
    h.platform.state.script = () => [{ output: 'One, two, three', cut: true }];
    const sent = await say('list ten places');
    const done = await read(sent.body.id);
    expect(done.body).toMatchObject({ status: 'done', cut: true });
    h.platform.state.script = () => [{ output: 'Short.' }];
    const other = await say('and one');
    expect((await read(other.body.id)).body.cut).toBeUndefined();
    const detail = await h.call(
      'GET',
      `/api/agents/${agent.id}/conversations/${sent.body.conversationId}`,
      { cookie },
    );
    expect(detail.body.turns[0]).toMatchObject({ reply: 'One, two, three', cut: true });
  });

  it('give the owner each turn’s steps and error', async () => {
    const { h, say, read, cookie, agent } = await setup();
    h.platform.state.script = () => [{ calls: [SEARCH] }, { output: 'At eight.' }];
    const good = await say('when');
    await read(good.body.id);
    h.platform.state.script = () => [{ fail: 'internal' }];
    const bad = await say('again', good.body.conversationId);
    await read(bad.body.id);
    const detail = await h.call(
      'GET',
      `/api/agents/${agent.id}/conversations/${good.body.conversationId}`,
      { cookie },
    );
    expect(detail.body.turns[0].steps).toEqual([
      { kind: 'search', query: 'hours', titles: ['Hours'], all: true },
    ]);
    expect(detail.body.turns[1]).toMatchObject({ error: 'unavailable', steps: [] });
  });

  it('mark a search that read everything for the visitor too', async () => {
    const { h, say, read } = await setup();
    h.platform.state.script = () => [{ calls: [SEARCH] }, { output: 'x' }];
    const sent = await say('when');
    const done = await read(sent.body.id);
    expect(done.body.steps[0]).toMatchObject({ kind: 'search', all: true });
    expect(h.platform.runs.size).toBe(1);
  });
});

describe('the owner’s lists and imports', () => {
  it('page the messages left, newest first', async () => {
    const { h, cookie, agent, say, read, decide } = await setup();
    h.platform.state.script = () => [{ calls: [LEAVE(GOOD)] }, { output: 'Done.' }];
    for (let i = 0; i < 23; i += 1) {
      h.clock.now += 1000;
      const sent = await say(`m${i}`);
      await read(sent.body.id);
      await decide(sent.body.id, { approve: true, note: `note ${i}` });
    }
    const first = await h.call('GET', `/api/agents/${agent.id}/messages`, { cookie });
    expect(first.body.messages).toHaveLength(20);
    expect(first.body.messages[0].note).toBe('note 22');
    const second = await h.call(
      'GET',
      `/api/agents/${agent.id}/messages?before=${first.body.next}`,
      {
        cookie,
      },
    );
    expect(second.body.messages.map((m: TAny) => m.note)).toEqual(['note 2', 'note 1', 'note 0']);
    expect(second.body.next).toBeUndefined();
    expect(
      (await h.call('GET', `/api/agents/${agent.id}/messages?before=bad`, { cookie })).status,
    ).toBe(400);
  });

  it('delete a conversation with what was left in it', async () => {
    const { h, cookie, agent, say, read, decide } = await setup();
    h.platform.state.script = () => [{ calls: [LEAVE(GOOD)] }, { output: 'Done.' }];
    const sent = await say('hi');
    await read(sent.body.id);
    await decide(sent.body.id, { approve: true });
    expect(count(h, 'left_messages')).toBe(1);
    const gone = await h.call(
      'DELETE',
      `/api/agents/${agent.id}/conversations/${sent.body.conversationId}`,
      { cookie },
    );
    expect(gone.status).toBe(200);
    expect(count(h, 'left_messages')).toBe(0);
    expect(count(h, 'turns')).toBe(0);
    expect(count(h, 'conversations')).toBe(0);
    expect(
      (
        await h.call(
          'DELETE',
          `/api/agents/${agent.id}/conversations/${sent.body.conversationId}`,
          {
            cookie,
          },
        )
      ).status,
    ).toBe(404);
  });

  it('give an address imported again the place of its earlier entry', async () => {
    const { h, cookie, agent } = await setup();
    const page = (word: string) =>
      `<html><head><title>About</title></head><body><p>${`${word} bread every morning. `.repeat(6)}</p></body></html>`;
    h.pages.set('https://shop.example.com/about', { body: page('We bake') });
    const url = 'https://shop.example.com/about';
    const first = await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { url },
    });
    h.pages.set(url, { body: page('We sell') });
    const second = await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { url },
    });
    expect(second.status).toBe(201);
    expect(second.body.id).toBe(first.body.id);
    const view = await h.call('GET', `/api/agents/${agent.id}`, { cookie });
    expect(view.body.knowledge).toHaveLength(2);
    const detail = await h.call('GET', `/api/agents/${agent.id}/knowledge/${first.body.id}`, {
      cookie,
    });
    expect(detail.body.text).toContain('We sell');
  });

  it('mark a page that was cut at the limit', async () => {
    const { h, cookie, agent } = await setup();
    const long = `<html><head><title>Long</title></head><body>${'<p>Plenty of words in a paragraph. </p>'.repeat(3_000)}</body></html>`;
    h.pages.set('https://shop.example.com/long', { body: long });
    const added = await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { url: 'https://shop.example.com/long' },
    });
    expect(added.body.cut).toBe(true);
    expect(added.body.chars).toBe(LIMITS.knowledgeChars);
    const short = await h.call('POST', `/api/agents/${agent.id}/knowledge`, {
      cookie,
      body: { title: 'Plain', text: 'Short text.' },
    });
    expect(short.body.cut).toBeUndefined();
  });
});

describe('an agent’s own time', () => {
  it('is by the locale unless the page names one, and must be a real zone', async () => {
    const { h, cookie, agent } = await setup();
    await h.call('DELETE', `/api/agents/${agent.id}`, { cookie });
    const make = (body: Record<string, unknown>) =>
      h.call('POST', '/api/agents', { cookie, body: { name: 'Zed', purpose: 'p', ...body } });
    expect((await make({ locale: 'ko' })).body.timeZone).toBe('Asia/Seoul');
    expect((await make({ locale: 'en' })).body.timeZone).toBe('UTC');
    expect((await make({ locale: 'en', timeZone: 'America/Chicago' })).body.timeZone).toBe(
      'America/Chicago',
    );
    // A zone this server does not know falls back to the default of the language.
    for (const unknown of ['Mars/Base', 'Etc/Unknown', '+09:00']) {
      await h.call(
        'DELETE',
        `/api/agents/${(await h.call('GET', '/api/agents', { cookie })).body.agents[0]?.id}`,
        { cookie },
      );
      const made = await make({ locale: 'en', timeZone: unknown });
      expect(made.status, unknown).toBe(201);
      expect(made.body.timeZone, unknown).toBe('UTC');
    }
  });

  it('is changed on the agent, and is what the model is told of the hour', async () => {
    const { h, cookie, agent, say } = await setup();
    expect(
      (await h.call('PATCH', `/api/agents/${agent.id}`, { cookie, body: { timeZone: 'Nope' } }))
        .status,
    ).toBe(400);
    await h.call('PATCH', `/api/agents/${agent.id}`, { cookie, body: { timeZone: 'Asia/Seoul' } });
    await say('hello');
    const instructions: string = [...h.platform.runs.values()].pop()?.request.instructions;
    // Noon UTC is nine in the evening in Seoul.
    expect(instructions).toContain('21:00');
    expect(instructions).toContain('(Asia/Seoul)');
  });
});

describe('closing sign-up', () => {
  const ask = (h: IHarness, email: string) =>
    h.call('POST', '/api/session/code', { body: { email, locale: 'en' } });

  it('keeps accounts working and sends no code to an address without one', async () => {
    const open = harness();
    await open.signIn('owner@x.com');
    const h = harness({ signUp: false });
    h.db.prepare("INSERT INTO users (id, email, created_at) VALUES ('u1', 'owner@x.com', 1)").run();
    const known = await ask(h, 'owner@x.com');
    const unknown = await ask(h, 'stranger@x.com');
    expect([known.status, unknown.status]).toEqual([202, 202]);
    expect(Object.keys(unknown.body)).toEqual(Object.keys(known.body));
    expect(h.mails.map((mail) => mail.to)).toEqual(['owner@x.com']);
    expect(count(h, 'codes')).toBe(1);
    const refused = await h.call('POST', '/api/session', {
      body: { email: 'stranger@x.com', code: '123456', requestId: unknown.body.requestId },
    });
    expect(refused.body.error.code).toBe('code_expired');
    expect(count(h, 'users')).toBe(1);
  });

  it('says so in the session', async () => {
    expect((await harness({ signUp: false }).call('GET', '/api/session')).body).toEqual({
      user: null,
      signUp: false,
    });
    expect((await harness().call('GET', '/api/session')).body.signUp).toBe(true);
  });
});

describe('what an agent starts with', () => {
  it('keeps the lines of its greeting', async () => {
    const { h, cookie, agent } = await setup();
    const patched = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { greeting: 'Hello!\nAsk me about hours.\n\nOr prices.' },
    });
    expect(patched.body.greeting).toBe('Hello!\nAsk me about hours.\n\nOr prices.');
  });

  it('drops the starter about passing a message on when messages are turned off', async () => {
    const { h, cookie, agent } = await setup();
    const before = await h.call('GET', `/api/agents/${agent.id}`, { cookie });
    expect(before.body.starters).toHaveLength(2);
    const off = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { takesMessages: false },
    });
    expect(off.body.starters).toEqual([before.body.starters[0]]);
    const custom = await h.call('PATCH', `/api/agents/${agent.id}`, {
      cookie,
      body: { takesMessages: false, starters: ['What do you sell?', before.body.starters[1]] },
    });
    expect(custom.body.starters).toHaveLength(2);
  });
});
