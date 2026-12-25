/** Nothing a model or a page of the web wrote is kept with characters that nobody would see. */
import { expect, it } from 'vitest';

import type { TAgentStep } from '@robota-sdk/agent-platform-robota/contract';
import { visible } from '@robota-sdk/service-kit';

import type { IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';

const NOW = Date.parse('2026-12-19T00:41:00Z');
const HIDDEN = `\u{E0061}\u{E0062}\u200B\u202E\u00AD`;
const marked = (text: string) => `${text.slice(0, 2)}${HIDDEN}${text.slice(2)}${HIDDEN}`;

it('a whole turn leaves none of them behind', async () => {
  const s = stage({ locale: 'en' });
  s.platform.state.script = () => [
    {
      calls: [
        { name: 'add_entry', arguments: { kind: 'todo', title: marked('Wash the bedding') } },
        {
          name: 'remember',
          arguments: {
            text: marked('a friend from school'),
            about: 'person',
            name: marked('Minsu'),
          },
        },
        {
          name: 'write_mail',
          arguments: {
            to: 'minsu@example.com',
            subject: marked('Friday'),
            body: marked('Seven is fine.'),
          },
        },
      ],
    },
    { output: marked('I noted all of it.') },
  ];
  s.platform.state.onAnswer = (id) => {
    const source = { title: marked('A tea house'), url: 'https://tea.example.com/' };
    const step: TAgentStep = {
      type: 'tool_result',
      id: 'w1',
      name: 'web_search',
      output: '',
      sources: [source],
    };
    s.platform.runs.get(id)?.steps.push(step);
  };
  const body = { id: 'message-1', text: 'Note it all', at: new Date(NOW).toISOString() };
  expect((await s.request('POST /messages', { body })).status).toBe(200);
  await s.calm();

  const { items } = (await s.request<{ items: IItem[] }>('GET /thread')).body;
  expect(items.at(-1)).toMatchObject({
    text: 'I noted all of it.',
    sources: [{ title: 'A tea house' }],
    noted: [{ text: expect.stringContaining('a friend from school') }],
    cards: [
      { entry: { title: 'Wash the bedding' } },
      { action: { letter: { subject: 'Friday', body: 'Seven is fine.' } } },
    ],
  });
  const tables = s.sql
    .all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'")
    .map(({ name }) => String(name));
  for (const table of tables) {
    const kept = JSON.stringify(s.sql.all(`SELECT * FROM ${table}`));
    expect(visible(kept), table).toBe(kept);
  }
});
