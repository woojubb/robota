/** Which messages go with a memory that was kept later than it was told, with the real conversation. */
import { expect, it } from 'vitest';

import type { IItem, IMemoryView } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import talks from './__fixtures__/talks.json';

interface ITalk {
  name: string;
  steps: { say: string; answer?: string; keep?: { text: string; asked: boolean }[] }[];
  deleted: string;
  gone: string[];
  stays: string[];
}

it.each(talks as ITalk[])('$name', async ({ steps, deleted, gone, stays }) => {
  const s = stage();
  let said = 0;
  for (const { say, answer = 'OK.', keep = [] } of steps) {
    const calls = keep.map(({ text, asked }) => ({
      name: 'remember',
      arguments: { text, about: 'me', ...(asked ? { asked } : {}) },
    }));
    s.platform.state.script = () => [...(calls.length > 0 ? [{ calls }] : []), { output: answer }];
    const at = new Date(s.world.now).toISOString();
    await s.request('POST /messages', { body: { id: `message-${(said += 1)}`, text: say, at } });
    await s.calm();
    await s.until(s.world.now + 60_000);
  }
  const { memories } = (await s.request<{ memories: IMemoryView[] }>('GET /memories')).body;
  const memory = memories.find(({ text }) => text === deleted);
  const answer = await s.request(`DELETE /memories/${memory?.id}`, { query: { words: '1' } });
  expect(answer.status).toBe(200);
  const { items } = (await s.request<{ items: IItem[] }>('GET /thread')).body;
  const left = items.map(({ text }) => text).join('\n');
  expect(gone.filter((words) => left.includes(words))).toEqual([]);
  expect(stays.filter((words) => !left.includes(words))).toEqual([]);
});
