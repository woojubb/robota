/** The app's own sentences: in the way the person wants to be spoken to, and true of what happened. */
import type { IStage } from '@robota-sdk/agent-platform-robota/testing';
import { describe, expect, it } from 'vitest';

import { stage } from '../../__tests__/stage';
import { receiptsFor } from '../post';
import post from '../post/ko.json';
import { voices } from '../reminders';
import { voiceFor } from '../thread';
import thread from '../thread/ko.json';

const letter = { to: 'minsu@example.com', subject: 'Friday', body: 'Friday at seven is fine.' };
const write = { calls: [{ name: 'write_mail', arguments: letter }] };
const add = { name: 'add_entry', arguments: { kind: 'todo', title: 'Tax' } };

/** What the assistant says last after a message that the model answers like this. */
async function said(script: IStage[], speech: 'polite' | 'casual' = 'polite', locale?: 'en') {
  const s = stage(locale ? { locale } : {});
  await s.request('PATCH /profile', { body: { speech } });
  // The stand-in takes the stages out of the list it is given.
  s.platform.state.script = () => [...script];
  const body = { id: 'message-1', text: 'Please', at: new Date(s.world.now).toISOString() };
  expect((await s.request('POST /messages', { body })).status).toBe(200);
  await s.calm();
  const last = () => s.ports.thread.history({ entries: 1, chars: 999, eachChars: 999 })[0]?.text;
  return { s, last };
}

describe('a turn that ends without words of the model', () => {
  it('does not say that something was done while only a card waits', async () => {
    const silent: IStage[] = [write, { output: '' }];
    const broken: IStage[] = [write, { fail: 'failed' }];
    for (const script of [silent, broken]) {
      expect((await said(script)).last()).toBe(thread.polite.waiting);
      expect((await said(script, 'casual')).last()).toBe(thread.casual.waiting);
    }
    expect((await said(silent, 'polite', 'en')).last()).toBe(
      'Please look at the card below and decide.',
    );
  });

  it('says what was done when something was, also beside a card', async () => {
    const both = { calls: [...write.calls, add] };
    expect((await said([both, { output: '' }])).last()).toBe(thread.polite.done);
    expect((await said([both, { fail: 'failed' }], 'casual')).last()).toBe(thread.casual.saved);
  });
});

describe('a receipt', () => {
  it('is said the way the person is spoken to', async () => {
    for (const speech of ['polite', 'casual'] as const) {
      const { s, last } = await said([write, { output: 'Here.' }], speech);
      const [card] = s.sql.all('SELECT id FROM actions');
      const route = `POST /actions/${String(card?.['id'])}`;
      expect((await s.request(route, { body: { approve: false } })).status).toBe(200);
      expect(last()).toBe(post.receipt[speech].letter.declined);
    }
  });
});

describe('the two ways of speaking', () => {
  const both = (pick: (speech: 'polite' | 'casual') => object) =>
    (['polite', 'casual'] as const).map((speech) => JSON.stringify(pick(speech)));
  /** The polite ending, at the end of a sentence. */
  const politeEnd = /\uC694[.?":]/u;

  it.each([
    ['thread', (speech: 'polite' | 'casual') => voiceFor({ locale: 'ko', speech })],
    ['receipts', (speech: 'polite' | 'casual') => receiptsFor({ locale: 'ko', speech })],
    ['reminders', (speech: 'polite' | 'casual') => voices.ko[speech]],
  ])('have the same sentences in %s, each in its own ending', (_section, pick) => {
    const [polite = '', casual = ''] = both(pick);
    const keys = (text: string) => text.match(/"\w+":/gu);
    expect(keys(casual)).toEqual(keys(polite));
    expect(polite).toMatch(politeEnd);
    expect(casual).not.toMatch(politeEnd);
    expect(polite + casual).not.toContain('!');
  });
});
