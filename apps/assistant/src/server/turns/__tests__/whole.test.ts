/** The turn with the agent's own words and the cards as they are, and only the platform stood in for. */
import { expect, it } from 'vitest';

import type { IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';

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
