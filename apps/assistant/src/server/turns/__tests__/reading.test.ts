import { describe, expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';
import ko from '../../agent/__fixtures__/requested-site.json';
import { talk } from './talk';

describe('a person requesting a reading from a specific site', () => {
  it('continues the requested visit through a date and delegation without sending either anywhere', async () => {
    const t = talk({ locale: 'en' });
    await t.say(ko.check);
    await t.say(ko.date);
    const items = await t.items();
    const datePos = items.find(({ text }) => text === ko.date)?.pos;
    expect(datePos).toBeDefined();
    const cards = [{ kind: 'reading', focus: 'daily', datePos }];
    expect(items.at(-1)?.cards).toEqual(cards);
    t.s.restart();
    for (const words of [ko.delegate, ko.please, ko.instead]) {
      await t.say(words);
      const reply = (await t.items()).at(-1);
      expect(reply?.cards).toEqual(cards);
      expect(reply?.text).toContain(ko.gender);
      expect(reply?.text).toContain(ko.refresh);
      expect(JSON.stringify(reply)).not.toContain('2000');
    }
    expect(t.seen.composed).toEqual([]);
    expect(t.seen.calls).toEqual([]);
    expect(t.s.world.reserved).toEqual([]);
    await t.say('What is 17 + 25?');
    expect(t.seen.composed.at(-1)?.words).toBe('What is 17 + 25?');
    expect(JSON.stringify(t.seen.composed)).not.toContain(ko.date);
    expect(t.s.ports.thread.find(['2000'], 20)).toEqual([]);
    const found = await t.s.request<{ matches: { pos: number }[] }>('POST /thread/search', {
      body: { text: '2000' },
    });
    expect(found.body.matches.map((one) => one.pos)).toEqual([datePos]);
  });

  it('keeps a new complete reply in chat after the previous selection window elapsed', async () => {
    const t = talk();
    await t.say(ko.original);
    await t.say(ko.thisTime);
    await t.later(2 * 3_600_000);
    await t.say(ko.born);
    const datePos = (await t.items()).at(-2)?.pos;
    const cards = [{ kind: 'reading', focus: 'love', datePos }];
    expect((await t.items()).at(-1)?.cards).toEqual(cards);
    expect(t.s.ports.thread.find(['2000'], 10)).toEqual([]);
    t.s.restart();
    await t.say(ko.thisTime);
    expect((await t.items()).at(-1)?.cards).toEqual(cards);
    expect(t.seen.composed).toEqual([]);
    await t.say(ko.badTime);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    expect(t.seen.composed).toEqual([]);
    await t.say('New subject');
    expect(JSON.stringify(t.seen.composed)).not.toContain('2000');
  });

  it.each([
    'Born 2000-02-29 at 1:05 PM',
    ko.solarBirth,
    '2000-02-29 1:05 PM',
    '2000-02-29 13:05 female',
  ])(
    'previews a supported calendar and time without sending the reply to the model (%s)',
    async (value) => {
      const t = talk();
      await t.say(ko.named);
      await t.say(value);
      const items = await t.items();
      const datePos = items.at(-2)?.pos;
      expect(datePos).toBeDefined();
      expect(items.at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love', datePos }]);
      expect(t.seen.composed).toEqual([]);
      expect(t.s.ports.thread.find(['2000'], 10)).toEqual([]);
      await t.say('Another topic');
      expect(JSON.stringify(t.seen.composed)).not.toContain(value);
    },
  );

  it('recovers a timed birth reply and a legacy refusal without using any saved profile', async () => {
    const t = talk();
    const { thread } = t.s.ports;
    for (const [i, text] of [ko.original, ko.thisTime, ko.born].entries()) {
      const turn = 'legacy-' + i;
      thread.add({ who: 'person', cause: 'said', turn, text });
      thread.add({ who: 'assistant', cause: 'answer', turn, text: 'I cannot enter it.' });
    }
    const datePos = (await t.items()).at(-2)?.pos;
    await t.say(ko.thisTime);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love', datePos }]);
    expect(t.seen.composed).toEqual([]);
    expect(thread.find(['2000'], 10)).toEqual([]);
    await t.later(30 * 60_000);
    await t.say(ko.thisTime);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
  });

  it('uses the latest standalone date in this request and never infers a date for the next one', async () => {
    const t = talk({ locale: 'ko' });
    await t.say('Check my daily fortune on Naver');
    await t.say('2000-02-29');
    expect((await t.items()).at(-1)?.text).toContain('gender');
    await t.say(ko.follow);
    await t.say('1999-12-01');
    const datePos = (await t.items()).at(-2)?.pos;
    await t.say('Can you do it for me?');
    const reply = (await t.items()).at(-1);
    expect(reply?.cards).toEqual([{ kind: 'reading', focus: 'love', datePos }]);
    expect(reply?.text).toContain('love');
    expect(reply?.text).toContain('refresh');
    expect(t.seen.calls).toEqual([]);
    await t.say(ko.check);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'daily' }]);
    await t.say(ko.also);
    expect(t.seen.composed.at(-1)?.words).toBe(ko.also);
    expect(JSON.stringify(t.seen.composed)).not.toMatch(/1999-12-01|2000-02-29/u);
  });

  it('recovers a recent human request even after a legacy refusal without trusting the assistant', async () => {
    const t = talk();
    const { thread } = t.s.ports;
    thread.add({ who: 'person', cause: 'said', text: ko.named, turn: 'source' });
    thread.add({ who: 'assistant', cause: 'answer', text: 'I cannot do that.', turn: 'source' });
    const datePos = thread.add({ who: 'person', cause: 'said', text: ko.date, turn: 'date' });
    thread.add({
      who: 'assistant',
      cause: 'answer',
      text: 'Try another site for 2000.',
      turn: 'date',
    });
    await t.say(ko.delegate);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love', datePos }]);
    expect(t.seen.calls).toEqual([]);
    expect(thread.find(['2000'], 10)).toEqual([]);
  });

  it('resumes an older human request after repeated refusals without reviving the old date', async () => {
    const t = talk();
    const { thread } = t.s.ports;
    for (const [i, text] of [ko.original, ko.date, ko.delegate, ko.thisTime].entries()) {
      const turn = 'old-' + i;
      thread.add({ who: 'person', cause: 'said', turn, text });
      thread.add({ who: 'assistant', cause: 'answer', turn, text: 'Site refused. '.repeat(200) });
    }
    await t.later(2 * 3_600_000);
    t.s.restart();
    await t.say(ko.thisTime);
    const resumed = (await t.items()).at(-1);
    expect(resumed?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    expect(resumed?.text).not.toContain('YYYY-MM-DD');
    expect(t.s.ports.thread.find(['2000'], 10)).toEqual([]);
    await t.say('1999-03-28');
    const datePos = (await t.items()).at(-2)?.pos;
    await t.say(ko.retryPolite);
    const reply = (await t.items()).at(-1)!;
    expect(reply.cards).toEqual([{ kind: 'reading', focus: 'love', datePos }]);
    expect(t.s.ports.thread.readingBirthAt(reply.pos, reply.id)?.date).toBe('1999-03-28');
    await t.later(30 * 60_000);
    await t.say(ko.retryNow);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    expect(t.seen.composed).toEqual([]);
    expect(t.seen.calls).toEqual([]);
  });

  it('does not offer a delayed date written before an explicit renewal', async () => {
    const t = talk();
    await t.say(ko.original);
    const at = t.s.world.now;
    await t.later(2 * 3_600_000);
    await t.say(ko.thisTime);
    const body = { id: 'delayed-date', at: new Date(at).toISOString(), text: ko.date };
    expect((await t.s.request('POST /messages', { body })).status).toBe(200);
    await t.s.calm();
    expect(t.seen.composed).toEqual([]);
    expect(t.s.ports.thread.find(['2000'], 10)).toEqual([]);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    await t.say(ko.again);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    expect(t.s.ports.thread.find(['2000'], 10)).toEqual([]);
  });

  it('keeps a date sent after timeout private and explains how to resume before sharing', async () => {
    const t = talk();
    await t.say('Open Naver for my daily fortune');
    await t.later(31 * 60_000);
    await t.say('2000-02-29');
    const reply = (await t.items()).at(-1);
    expect(reply?.cards).toEqual([{ kind: 'reading', focus: 'daily' }]);
    expect(reply?.text).toContain('try again');
    expect(t.seen.composed).toEqual([]);
    expect(t.s.ports.thread.find(['2000'], 10)).toEqual([]);
    await t.say('Try again');
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'daily' }]);
  });

  it('does not prolong a date offer by repeatedly retrying before expiry', async () => {
    const t = talk();
    await t.say(ko.original);
    await t.later(20 * 60_000);
    await t.say(ko.date);
    const datePos = (await t.items()).at(-2)?.pos;
    await t.say(ko.thisTime);
    const offer = (await t.items()).at(-1)!;
    expect(offer.cards).toEqual([{ kind: 'reading', focus: 'love', datePos }]);
    expect(t.s.ports.thread.readingBirthAt(offer.pos, offer.id)?.date).toBe('2000-02-29');
    await t.later(10 * 60_000);
    expect(t.s.ports.thread.readingBirthAt(offer.pos, offer.id)).toBeUndefined();
    await t.say(ko.retryPolite);
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
  });

  it.each([ko.retryNo, ko.retryExtra, ko.wrong, ko.different, 'Do not try again.'])(
    'does not resume across a cancellation or a change of task (%s)',
    async (words) => {
      const t = talk();
      await t.say(ko.named);
      await t.say(words);
      expect(t.seen.composed.at(-1)?.words).toBe(words);
      await t.say(ko.thisTime);
      expect(t.seen.composed.at(-1)?.words).toBe(ko.thisTime);
      expect((await t.items()).at(-1)?.cards).toBeUndefined();
    },
  );

  it('keeps the date out of the next platform request and recall after restart', async () => {
    const s = stage();
    let next = 0;
    for (const text of [ko.polite, ko.date, ko.delegate]) {
      const body = { id: `message-${++next}`, at: new Date(s.world.now).toISOString(), text };
      expect((await s.request('POST /messages', { body })).status).toBe(200);
      await s.calm();
    }
    expect(s.platform.state.requests).toBe(0);
    s.restart();
    const { agent } = s.ports;
    const composed = agent.compose({ words: 'Tell me a joke', searches: 1 });
    expect(composed.request.history).toBeDefined();
    expect(JSON.stringify(composed.request)).not.toContain(ko.date);
    const [answer] = agent.carryOut(
      [{ id: 'lookup', name: 'recall', arguments: { query: '2000' } }],
      {
        refs: agent.refs(composed.refs),
        run: 'run',
        turn: 'turn',
        startedAt: s.world.now,
        web: false,
      },
    );
    expect(answer?.output).toBeDefined();
    expect(answer?.isError).toBeFalsy();
    expect(answer?.output).not.toContain(ko.date);
  });

  it.each([
    '02/29/2000',
    '02/29/2000 13:05',
    'Feb 29, 2000 1:05 PM',
    '29th Feb 2000, female',
    '20000229 at 13:05',
    '\ub0a8\uc131 2000\ub144 2\uc6d4 29\uc77c\uc0dd \uc624\ud6c4 1\uc2dc 5\ubd84',
    ko.lunarBirth,
    '2000-02-29 14:15 PM',
    '2000-02-29 14:15 gender: unknown',
    '20000229',
    '01.02.03',
    'Feb 29, 2000',
    '2001-02-29',
    '2000.03/01',
    '2000\ub144 13\uc6d4 1\uc77c',
  ])(
    'keeps an ambiguous or invalid date in the guided exchange without using an older date (%s)',
    async (answer) => {
      const t = talk();
      await t.say(ko.named);
      await t.say('1999-01-01');
      await t.say(answer);
      const question = (await t.items()).at(-2);
      t.s.restart();
      await t.say(ko.delegate);
      for (const reply of (await t.items()).slice(-3).filter((item) => item.who === 'assistant')) {
        expect(reply.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
        expect(reply.text).toContain('YYYY-MM-DD');
      }
      expect(t.seen.composed).toEqual([]);
      expect(t.s.ports.thread.find([answer], 10).map((row) => row.pos)).not.toContain(
        question?.pos,
      );
      await t.say('Unrelated question');
      expect(JSON.stringify(t.seen.composed)).not.toContain(answer);
    },
  );

  it('offers manual entry after a future date and never reuses a superseded one', async () => {
    const t = talk();
    await t.say(ko.named);
    await t.say(ko.date);
    for (const words of ['2099-01-01', ko.delegate]) {
      await t.say(words);
      expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    }
    expect(t.seen.calls).toEqual([]);
    expect(t.s.ports.thread.find(['2099', '2000'], 10)).toEqual([]);
  });

  it.each(['removed', 'hidden', 'expired'])(
    'rechecks the original request before sharing a more recent date (%s)',
    async (reason) => {
      const t = talk();
      await t.say(ko.named);
      const [source] = await t.items();
      if (!source?.turn) throw new Error('missing source turn');
      await t.later(20 * 60_000);
      await t.say(ko.date);
      await t.say(ko.delegate);
      const offer = (await t.items()).at(-1);
      if (!offer) throw new Error('missing offer');
      const selected = () => t.s.ports.thread.readingBirthAt(offer.pos, offer.id);
      expect(selected()).toEqual({ date: '2000-02-29' });
      if (reason === 'removed') await t.s.request(`DELETE /turns/${source.turn}/words`);
      if (reason === 'hidden') t.s.ports.thread.hush([source.turn]);
      if (reason === 'expired') await t.later(10 * 60_000);
      expect(selected()).toBeUndefined();
    },
  );

  it.each(['hidden', 'deleted', 'stale', 'other', 'mixed'])(
    'stops carrying the source and date when the conversation changes (%s)',
    async (boundary) => {
      const t = talk();
      await t.say(ko.named);
      await t.say(ko.date);
      const turn = (await t.items()).at(-1)?.turn;
      if (!turn) throw new Error('missing date turn');
      if (boundary === 'hidden') t.s.ports.thread.hush([turn]);
      if (boundary === 'deleted') await t.s.request(`DELETE /turns/${turn}/words`);
      if (boundary === 'stale') await t.later(30 * 60_000);
      if (boundary === 'other') await t.say('Change the subject');
      if (boundary === 'mixed') await t.say(ko.mixed);
      await t.say(ko.delegate);
      expect((await t.items()).at(-1)?.cards).toBeUndefined();
      expect(t.seen.composed.at(-1)?.words).toBe(ko.delegate);
      expect(JSON.stringify(t.seen.composed)).not.toContain(ko.date);
    },
  );

  it('answers with the chosen topic before reserving a run, once across delivery and restart', async () => {
    const t = talk();
    t.s.world.dayUsed = true;
    const id = 'message-request';
    expect((await t.post(ko.original, id)).status).toBe(200);
    await t.s.calm();
    const items = await t.items();
    expect(items).toHaveLength(2);
    const [question, reply] = items;
    expect(question?.turn).toBeTruthy();
    expect(reply).toMatchObject({
      who: 'assistant',
      cause: 'answer',
      turn: question?.turn,
      cards: [{ kind: 'reading', focus: 'love' }],
    });
    expect(reply?.text).toContain(ko.love);
    expect(reply?.sources).toBeUndefined();
    expect(t.seen.announced).toEqual([[reply?.pos, 'own']]);
    expect(t.turn()).toBeUndefined();
    expect(t.rows('turns')).toMatchObject([{ state: 'done', request: null }]);
    expect(t.s.core.today('messages')).toBe(1);
    t.s.restart();
    await t.post(ko.original, id);
    await t.s.calm();
    expect(await t.items()).toEqual(items);
    expect(t.s.core.today('messages')).toBe(1);
    expect(t.seen.composed).toEqual([]);
    expect(t.seen.calls).toEqual([]);
    expect(t.s.world.reserved).toEqual([]);
    expect(t.rows('drops')).toEqual([]);
    await t.s.request(`DELETE /turns/${question?.turn}/words`);
    const erased = await t.items();
    expect(erased).toMatchObject([
      { who: 'gone', text: '' },
      { who: 'gone', text: '' },
    ]);
    expect(erased.every((item) => !item.cards)).toBe(true);
  });

  it('carries the source and updated focus across brief retries without inheriting an address', async () => {
    const t = talk({ locale: 'en' });
    await t.say('Open Naver for my daily fortune');
    expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus: 'daily' }]);
    for (const words of [
      ko.follow,
      ko.direct,
      ko.renew,
      ko.again,
      'Try again',
      ko.repeat,
      ko.thisTime,
      ko.retryPolite,
      ko.retryNow,
      'Could you try again?',
      'Please what about my love life?',
      ko.again,
    ]) {
      await t.say(words);
      const reply = (await t.items()).at(-1);
      expect(reply?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
      expect(reply?.text).toContain(/try again|love life/iu.test(words) ? 'love' : ko.love);
      expect(reply?.text).not.toMatch(/https:|copy|paste/iu);
    }
    expect(t.seen.calls).toEqual([]);
    await t.say('New topic');
    await t.say(ko.repeat);
    expect((await t.items()).at(-1)?.cards).toBeUndefined();
    expect(t.seen.composed.at(-1)?.words).toBe(ko.repeat);
  });

  it('answers a combined daily and love request in the language of the question', async () => {
    const t = talk({ locale: 'ko' });
    await t.say('Search Naver for my daily fortune and love life');
    const reply = (await t.items()).at(-1);
    expect(reply?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
    expect(reply?.text).toContain('love');
    expect(t.seen.calls).toEqual([]);
  });

  it.each([
    [ko.named, 'love'],
    [ko.check, 'daily'],
    [ko.polite, 'daily'],
    [ko.visit, 'daily'],
    [ko.visitLove, 'love'],
    [ko.checkLove, 'love'],
    [ko.quoted, 'love'],
    [ko.corrected, 'daily'],
    [ko.switchSite, 'love'],
    [ko.source, 'daily'],
    [ko.focus, 'love'],
    [ko.andFocus, 'love'],
    ['Check my daily fortune on Naver. I want to know about my love life.', 'love'],
    ['Search Naver for today’s fortune, especially my love life', 'love'],
    ['Search Naver for my daily fortune and love life. Born 1980-03-04.', 'love'],
    ['Please use Naver to check my fortune, not Desk', 'daily'],
    ['Search Naver for today’s fortune instead of using Desk', 'daily'],
    ['Go to Naver and check my horoscope. What about my love life?', 'love'],
  ])(
    'handles a single reading including a focus or source clarification for %s',
    async (words, focus) => {
      const t = talk();
      await t.say(words);
      expect((await t.items()).at(-1)?.cards).toEqual([{ kind: 'reading', focus }]);
      expect(t.seen.calls).toEqual([]);
    },
  );

  it('keeps a trailing second task when deciding what a retry means', async () => {
    const t = talk();
    await t.say(
      'Search Naver for my daily horoscope ' + 'x'.repeat(1600) + ' and remind me at noon.',
    );
    await t.say(ko.again);
    expect(t.seen.composed.at(-1)?.words).toBe(ko.again);
    expect((await t.items()).at(-1)?.cards).toBeUndefined();
  });

  it('ignores a source that can no longer be read', async () => {
    const t = talk();
    await t.say(ko.named);
    t.s.ports.thread.hush('all');
    await t.say(ko.direct);
    expect(t.seen.composed.at(-1)?.words).toBe(ko.direct);
    expect((await t.items()).at(-1)?.cards).toBeUndefined();
  });

  it('answers multiple waiting messages together without losing a separate request', async () => {
    const t = talk();
    const more = 'And remind me tomorrow.';
    t.s.core.change(() => {
      for (const text of [ko.named, more])
        t.s.ports.thread.add({ who: 'person', cause: 'said', text });
    });
    t.s.ports.turns.kick();
    await t.s.calm();
    expect(t.seen.composed.at(-1)?.words).toBe(ko.named + '\n\n' + more);
    expect(t.s.ports.thread.waiting()).toEqual([]);
    expect(t.turn()).toBeUndefined();
  });

  it('does not restart a reading from the final message of a combined task', async () => {
    const t = talk();
    t.s.core.change(() => {
      for (const text of ['And remind me tomorrow.', ko.named])
        t.s.ports.thread.add({ who: 'person', cause: 'said', text });
    });
    t.s.ports.turns.kick();
    await t.s.calm();
    await t.say(ko.delegate);
    expect(t.seen.composed.at(-1)?.words).toBe(ko.delegate);
    expect((await t.items()).at(-1)?.cards).toBeUndefined();
  });

  it.each([
    ko.mixed,
    ko.alarm,
    ko.before,
    ko.joined,
    ko.afterFocus,
    'Search Naver for my fortune. What is 17 + 25?',
    'Search Naver for my fortune, what is the capital of France?',
    'Search Naver for my fortune and love life. What is the time?',
    'What is a prime number? Search Naver for my fortune',
    'Search Naver for my fortune; sing a song',
    'Search Naver for my fortune especially love life then teach me yoga',
    ko.declined,
    ko.shared,
    ko.generic,
    ko.wrong,
    'Search Naver for my daily horoscope and remind me in an hour',
    'Why did you search Naver for my fortune?',
    'Check my horoscope on Naver and tell me the weather',
    'Explain this fortune from Naver: love horoscope: make room to talk',
  ])('leaves other tasks available to the normal turn for %s', async (words) => {
    const t = talk();
    await t.say(words);
    expect(t.seen.composed.at(-1)?.words).toBe(words);
    expect((await t.items()).at(-1)?.cards).toBeUndefined();
  });
});
