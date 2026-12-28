import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterEach, describe, expect, it } from 'vitest';

// Plain JavaScript, as the delivery runs it.
import { checkLive, reminderMoment, wallClock } from '../../../scripts/live-check.mjs';
import { PERSON_HEADER } from '../../shared/contract';

type TItems = Record<string, unknown>[];
const servers: ReturnType<typeof createServer>[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

const bodyOf = async (request: IncomingMessage) => {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return text ? (JSON.parse(text) as Record<string, string>) : {};
};

/** A site that answers as the plan says, one entry for each time the page asks what changed. */
async function site(changes: { items?: TItems; turn?: unknown; status?: number }[]) {
  const seen: string[] = [];
  let entry: Record<string, string> = {};
  let said = '';
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    seen.push(`${request.method} ${path.split('?')[0]}`);
    const body = await bodyOf(request);
    const say = (status: number, value: unknown, headers = {}) => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(JSON.stringify(value));
    };
    if (path === '/api/health') return say(200, { ok: true, schema: 1, late: 0 });
    if (path === '/api/check/session') {
      if (request.headers.authorization !== 'Bearer token') return say(404, {});
      return say(200, { ok: true }, { 'set-cookie': 'session=abc; Path=/' });
    }
    if (request.headers.cookie !== 'session=abc')
      return say(401, { error: { code: 'signed_out' } });
    if (path === '/api/me/start')
      return say(200, { person: 'p1', rev: 4, profile: { zone: 'Asia/Seoul' } });
    if (request.headers[PERSON_HEADER] !== 'p1') return say(401, { error: { code: 'signed_out' } });
    if (path === '/api/me/agenda') {
      entry = { id: 'e1', ...body };
      return say(200, { entry });
    }
    if (path === '/api/me/messages') {
      said = body.id ?? '';
      return say(200, { rev: 5 });
    }
    if (path.startsWith('/api/me/changes')) {
      const next = changes.shift() ?? {};
      const items = (next.items ?? []).map((item) =>
        item.id === '$check' ? { ...item, id: said } : item,
      );
      return say(next.status ?? 200, { rev: 5, items, turn: next.turn });
    }
    return say(200, {});
  });
  servers.push(server);
  await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    entry: () => entry,
  };
}

const check = { id: '$check', cause: 'said', who: 'person', text: 'Reply.', turn: 'check-turn' };
const answer = { cause: 'answer', who: 'assistant', text: 'Hello.', turn: 'check-turn' };
const reminder = {
  cause: 'reminder',
  at: new Date(reminderMoment(Date.now()) + 2_000).toISOString(),
  cards: [{ kind: 'entry', entry: { id: 'e1' } }],
};

describe('the live check', () => {
  it('sets a reminder for the next full minute that is not too near, in the clock of the zone', () => {
    const at = (time: string) =>
      new Date(reminderMoment(Date.parse(`2026-12-19T${time}Z`))).toISOString();
    expect(at('10:00:10')).toBe('2026-12-19T10:01:00.000Z');
    expect(at('10:00:50')).toBe('2026-12-19T10:02:00.000Z');
    expect(wallClock(Date.parse('2026-12-19T15:01:00Z'), 'Asia/Seoul')).toEqual({
      date: '2026-12-20',
      time: '00:01',
    });
  });

  it('wants an answer and a reminder that came by itself, and cleans up', async () => {
    const live = await site([
      { status: 503 },
      { items: [check, answer] },
      { items: [answer, reminder] },
    ]);
    expect(await checkLive(live.url, 'token', { every: 1, requireAnswer: true })).toMatch(
      /^answered; a reminder came \d+ s after its time\. Temporary search disabled\. Live chat search, weather and temporary search not exercised\.$/u,
    );
    expect(live.entry()).toMatchObject({ kind: 'remind' });
    expect(live.seen.at(-1)).toBe('DELETE /api/me/agenda/e1');
  });

  it('still wants the reminder when the day has no room for an answer', async () => {
    const live = await site([
      {
        items: [check],
        turn: { id: 'check-turn', state: 'waiting', reason: 'service_daily_limit' },
      },
      { items: [reminder] },
    ]);
    expect(await checkLive(live.url, 'token', { every: 1 })).toMatch(
      /^no room for an answer \(service_daily_limit\); a reminder/u,
    );
  });

  it('does not count a full day as a live answer, and removes the reminder', async () => {
    const live = await site([
      {
        items: [check],
        turn: { id: 'check-turn', state: 'waiting', reason: 'service_daily_limit' },
      },
      { items: [reminder] },
    ]);
    await expect(checkLive(live.url, 'token', { every: 1, requireAnswer: true })).rejects.toThrow(
      'the live answer did not arrive: service_daily_limit',
    );
    expect(live.seen.at(-1)).toBe('DELETE /api/me/agenda/e1');
  });

  it('does not accept an earlier turn answer for the check message', async () => {
    const old = { ...answer, turn: 'old-turn' };
    const live = await site([
      { items: [old], turn: { id: 'check-turn', state: 'waiting', reason: 'service_daily_limit' } },
      {
        items: [check, old],
        turn: { id: 'check-turn', state: 'waiting', reason: 'service_daily_limit' },
      },
      { items: [reminder] },
    ]);
    await expect(checkLive(live.url, 'token', { every: 1, requireAnswer: true })).rejects.toThrow(
      'the live answer did not arrive: service_daily_limit',
    );
    expect(live.seen.at(-1)).toBe('DELETE /api/me/agenda/e1');
  });

  it('says what went wrong', async () => {
    const failed = await site([
      { items: [check], turn: { id: 'check-turn', state: 'failed', reason: 'unavailable' } },
    ]);
    await expect(checkLive(failed.url, 'token')).rejects.toThrow('the answer failed: unavailable');
    const closed = await site([]);
    await expect(checkLive(closed.url, 'wrong')).rejects.toThrow('no check session: 404');
  });

  it('fails when another service answers at the address', async () => {
    const server = createServer((_, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, schema: 1 }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => void server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await expect(checkLive(`http://127.0.0.1:${port}`, undefined)).rejects.toThrow(
      /another service answers/u,
    );
  });

  it('only reads the health when it was given no token', async () => {
    const live = await site([]);
    const evidence = await checkLive(live.url, undefined);
    expect(evidence).toContain('nothing was said');
    expect(evidence).toContain('Live chat search, weather and temporary search not exercised');
    expect(live.seen).toEqual(['GET /api/health']);
  });

  it('does not count health alone as a live answer', async () => {
    const live = await site([]);
    await expect(checkLive(live.url, undefined, { requireAnswer: true })).rejects.toThrow(
      'a check token is required for a live answer',
    );
    expect(live.seen).toEqual(['GET /api/health']);
  });
});
