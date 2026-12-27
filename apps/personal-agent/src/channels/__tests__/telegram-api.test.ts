import { describe, expect, it } from 'vitest';
import { createTelegramApi } from '../node/telegram-api.js';

const token = '54321:synthetic_fixture';
const owner = 4_000_000_001;
const now = 1_800_000_000;
const direct = {
  message_id: 1,
  date: now,
  text: 'hello',
  from: { id: owner, is_bot: false },
  chat: { id: owner, type: 'private' },
};

function fixture(...answers: (Response | Error)[]) {
  const requests: { url: string; body: unknown; redirect?: string }[] = [];
  const request = createTelegramApi(
    token,
    owner,
    {
      lookup: async () => ['203.0.113.10'],
      fetch: async (url, init) => {
        requests.push({
          url: String(url),
          body: JSON.parse(String(init?.body)),
          redirect: init?.redirect,
        });
        const next = answers.shift();
        if (next instanceof Response) return next;
        throw next;
      },
    },
    () => now,
  );
  return { request, requests };
}
const ok = (result: unknown) => Response.json({ ok: true, result });
const update = (message: unknown) => ok([{ update_id: 12, message }]);

describe('private bot API', () => {
  it('checks the dedicated bot, polls one update and replies only to its configured owner', async () => {
    const { request, requests } = fixture(
      ok({ id: 54321, is_bot: true }),
      ok({ url: '' }),
      update(direct),
      ok({ message_id: 91, chat: direct.chat }),
    );
    expect(await request({ action: 'identify' })).toEqual({ kind: 'bot', id: 54321 });
    expect(await request({ action: 'poll', offset: 11 })).toEqual({
      kind: 'update',
      id: 12,
      text: 'hello',
    });
    expect(await request({ action: 'send', text: 'a *plain* reply' })).toEqual({ kind: 'sent' });
    expect(requests.map(({ url }) => url)).toEqual(
      ['getMe', 'getWebhookInfo', 'getUpdates', 'sendMessage'].map(
        (method) => `https://api.telegram.org/bot${token}/${method}`,
      ),
    );
    expect(requests.every(({ redirect }) => redirect === 'manual')).toBe(true);
    expect(requests[2]?.body).toEqual({
      offset: 11,
      timeout: 25,
      limit: 1,
      allowed_updates: ['message'],
    });
    expect(requests[3]?.body).toEqual({
      chat_id: owner,
      text: 'a *plain* reply',
      link_preview_options: { is_disabled: true },
    });
  });
  it('does not expose unwanted senders or content across the process boundary', async () => {
    for (const change of [
      { from: { id: owner - 1, is_bot: false } },
      { chat: { id: owner - 1, type: 'private' } },
      { chat: { id: owner, type: 'group' } },
      { from: { id: owner, is_bot: true } },
      { via_bot: {} },
      { forward_origin: {} },
      { forward_date: now },
      { sender_chat: {} },
      { business_connection_id: 'business' },
      { is_automatic_forward: true },
      { edit_date: now },
      { text: '   ' },
      { text: token },
      { text: undefined },
      { text: 'x'.repeat(4097) },
      { date: now - 86401 },
      { date: now + 600 },
    ]) {
      expect(await fixture(update({ ...direct, ...change })).request({ action: 'poll' })).toEqual({
        kind: 'update',
        id: 12,
      });
    }
    expect(
      await fixture(ok([{ update_id: 12, edited_message: direct }])).request({ action: 'poll' }),
    ).toEqual({ kind: 'update', id: 12 });
  });
  it('never replaces a webhook or forwards untrusted error details', async () => {
    const { request, requests } = fixture(
      ok({ id: 54321, is_bot: true }),
      ok({ url: 'https://example.org/private' }),
    );
    expect(await request({ action: 'identify' })).toEqual({ kind: 'conflict' });
    expect(requests).toHaveLength(2);
    for (const answer of [
      Response.redirect('https://example.org'),
      new Error(token),
      new Response(token),
      Response.json({ ok: false, description: token }, { status: 500 }),
    ]) {
      const attempt = fixture(answer);
      expect(await attempt.request({ action: 'send', text: 'reply' })).toEqual({
        kind: 'unavailable',
      });
      expect(attempt.requests).toHaveLength(1);
    }
    expect(
      await fixture(
        Response.json(
          { ok: false, error_code: 429, parameters: { retry_after: 3 } },
          { status: 429 },
        ),
      ).request({ action: 'poll' }),
    ).toEqual({ kind: 'retry', seconds: 3 });
    expect(await fixture(new Response('', { status: 409 })).request({ action: 'poll' })).toEqual({
      kind: 'conflict',
    });
    expect(await fixture(new Response('', { status: 401 })).request({ action: 'poll' })).toEqual({
      kind: 'refused',
    });
  });
});
