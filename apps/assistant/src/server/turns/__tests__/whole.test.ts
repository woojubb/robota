/** The turn with the agent's own words and the cards as they are, and only the platform stood in for. */
import type { IStage } from '@robota-sdk/agent-platform-robota/testing';
import { expect, it } from 'vitest';

import type { IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import done from '../../agent/__fixtures__/claims.json';

const letter = { to: 'minsu@example.com', subject: 'Friday', body: 'Friday at seven is fine.' };

it('a letter waits on a card under the answer, over a restart, and goes with the words', async () => {
  const s = stage({ locale: 'en' });
  s.platform.state.script = () => [
    { calls: [{ name: 'write_mail', arguments: letter }] },
    { output: 'Please check it before it goes.' },
  ];
  const body = { id: 'message-1', text: 'Write to Minsu', at: new Date(s.world.now).toISOString() };
  expect((await s.request('POST /messages', { body })).status).toBe(200);
  await s.calm();
  s.restart();
  const changes = async () =>
    (
      await s.request<{ items: IItem[] }>('GET /changes', {
        query: { after: '0', wait: '0', looking: '1' },
      })
    ).body.items;
  const answer = (await changes()).at(-1);
  expect(answer).toMatchObject({
    cause: 'answer',
    text: 'Please check it before it goes.',
    cards: [{ kind: 'action', action: { kind: 'letter', state: 'waiting', letter } }],
  });
  expect(s.world.mailed).toEqual([]);
  expect(s.platform.runs.size).toBe(0);
  expect((await s.request(`DELETE /turns/${answer?.turn}/words`)).status).toBe(200);
  expect((await changes()).slice(-2).map(({ who }) => who)).toEqual(['gone', 'gone']);
  expect(JSON.stringify(s.sql.all('SELECT * FROM actions'))).not.toContain('Friday');
});

const [dentist, english] = done.known.claims;
const coffee = done.known.claims.find(({ memories }) => memories);
/** Words that say something was removed, and what still stands there. */
interface IClaim {
  text?: string;
  entries?: string[];
  memories?: string[];
}
const refused = { calls: [{ name: 'remove_entries', arguments: { refs: ['e9'] } }] };
it.each<[string, IStage[], IClaim | undefined]>([
  ['an entry by its title', [], dentist],
  ['an entry by its title, in English', [], english],
  ['a memory by what it is about', [], coffee],
  ['anything, once a removal was refused', [refused], { text: done.refused.claims[0] }],
])(
  'what still stands there is never shown as removed without a mark: %s',
  async (_, calls, one) => {
    const { text = '', entries = [], memories = [] } = one ?? {};
    const s = stage({ locale: 'en' });
    for (const title of entries) {
      const body = { kind: 'appointment', title, date: '2026-12-24', time: '15:00' };
      expect((await s.request('POST /agenda', { body })).status).toBe(200);
    }
    for (const memory of memories) {
      const body = { about: 'me', text: memory };
      expect((await s.request('POST /memories', { body })).status).toBe(200);
    }
    s.platform.state.script = () => [...calls, { output: text }];
    const body = { id: 'message-1', text: 'Remove it', at: new Date(s.world.now).toISOString() };
    expect((await s.request('POST /messages', { body })).status).toBe(200);
    await s.calm();
    const { items } = (
      await s.request<{ items: IItem[] }>('GET /changes', {
        query: { after: '0', wait: '0', looking: '1' },
      })
    ).body;
    expect(items.at(-1)).toMatchObject({ cause: 'answer', text, unchanged: true });
    expect(s.platform.state.putCalls).toBe(2);
  },
);
