import { describe, expect, it } from 'vitest';

import ko from '../../agent/__fixtures__/requested-site.json';
import { talk } from './talk';

describe('a person requesting a reading from a specific site', () => {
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
    for (const words of [ko.follow, ko.direct, ko.renew, ko.again, 'Try again', ko.repeat]) {
      await t.say(words);
      const reply = (await t.items()).at(-1);
      expect(reply?.cards).toEqual([{ kind: 'reading', focus: 'love' }]);
      expect(reply?.text).toContain(words === 'Try again' ? 'love' : ko.love);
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

  it.each([
    ko.mixed,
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
