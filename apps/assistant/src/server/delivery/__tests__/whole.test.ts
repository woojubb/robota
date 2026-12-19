/** Reminders and letters through every part of the object; only the world outside is stood in for. */
import { describe, expect, it } from 'vitest';

import type { IActionView, IChanges, IEntryView, IItem } from '../../../shared/contract';
import { stage } from '../../__tests__/stage';
import { deviceInput, HOUR, MINUTE, SECOND } from './conversation';

// 09:41 in the person's morning; the reminder is for ten.
const NOW = Date.parse('2026-12-19T00:41:00Z');
const TEN = Date.parse('2026-12-19T01:00:00Z');

function setting() {
  const s = stage({ locale: 'en' });
  const changes = async (after: number, wait: string) =>
    (
      await s.request<IChanges>('GET /changes', {
        query: { after: String(after), wait, looking: '1' },
      })
    ).body;
  return {
    s,
    world: s.world,
    changes,
    items: async (): Promise<IItem[]> =>
      (await s.request<{ items: IItem[] }>('GET /thread')).body.items,
    async remindAtTen() {
      expect((await s.request('PUT /devices', { body: deviceInput('laptop') })).status).toBe(200);
      const body = { kind: 'remind', title: 'Tax papers', date: '2026-12-19', time: '10:00' };
      const made = await s.request<{ entry: IEntryView }>('POST /agenda', { body });
      expect(made.body.entry.speaksAt).toBe(new Date(TEN).toISOString());
    },
  };
}

describe('a reminder made by hand', () => {
  it('that was pushed and never shown becomes one mail after three minutes', async () => {
    const { s, world, items, remindAtTen } = setting();
    await remindAtTen();
    await s.until(TEN - SECOND);
    expect(world.pushed).toEqual([]);
    await s.until(TEN);
    expect(world.pushed).toHaveLength(1);
    const told = (await items()).at(-1);
    expect(world.pushed[0]?.message).toEqual({
      title: 'Desk · 10 a.m.',
      body: told?.text,
      pos: told?.pos,
    });
    await s.until(TEN + 3 * MINUTE - SECOND);
    expect(world.mailed).toEqual([]);
    await s.until(TEN + 24 * HOUR);
    expect([world.pushed.length, world.mailed.length]).toEqual([1, 1]);
    expect(world.mailed[0]).toMatchObject({ kind: 'reminder', to: 'jiwoo@example.com' });
    expect(world.mailed[0]?.text).toContain('Tax papers');
  });

  it('that a visible page read and reported goes nowhere else', async () => {
    const { s, world, changes, remindAtTen } = setting();
    await remindAtTen();
    await s.until(TEN - 10 * SECOND);
    const { rev } = await changes(0, '0');
    const waiting = changes(rev, '25');
    await s.until(TEN);
    const told = (await waiting).items.find(({ cause }) => cause === 'reminder');
    expect(told?.text).toContain('Tax papers');
    await s.request('POST /shown', { body: { pos: told?.pos } });
    await s.until(TEN + 24 * HOUR);
    expect([world.pushed, world.mailed]).toEqual([[], []]);
  });

  it('whose mail was refused says so in the conversation', async () => {
    const { s, world, items, remindAtTen } = setting();
    world.mailAnswer = 'refused';
    await remindAtTen();
    await s.until(TEN + HOUR);
    expect(world.mailed).toHaveLength(1);
    expect((await items()).at(-1)).toMatchObject({ cause: 'reminder', undelivered: true });
  });
});

it('an address the page wrote into a message for the person is not one they gave', async () => {
  const { s, items } = setting();
  const letter = { to: 'minsu@example.com', subject: 'Friday', body: 'Seven is fine.' };
  s.platform.state.script = () => [
    { calls: [{ name: 'write_mail', arguments: letter }] },
    { output: 'Please check it before it goes.' },
  ];
  const draft = async (id: string, text: string) => {
    const body = { id, text, at: new Date(NOW).toISOString() };
    expect((await s.request('POST /messages', { body })).status).toBe(200);
    await s.calm();
    const [card] = (await items()).at(-1)?.cards ?? [];
    return card?.kind === 'action' ? card.action.letter?.unfamiliar : 'no card';
  };
  expect(await draft('message-1', 'Write to Minsu about Friday')).toBe(true);
  // What the page sends for "write it again".
  const again = `Please write this email again.\nTo: ${letter.to}`;
  const id = 'letter-7f1f0d6e-3f0a-4a51-9d0c-0f6c2b1f9d11';
  expect(await draft(id, again)).toBe(true);
  expect(await draft('message-2', 'Write to Minsu again')).toBe(true);
  expect(await draft('message-3', `Yes, ${letter.to} is right`)).toBeUndefined();
});

it('a letter from a run goes out once, however many tabs approve it', async () => {
  const { s, world, items } = setting();
  const letter = { to: 'min-su@my-mail.example.com', subject: 'Friday', body: 'Seven is fine.' };
  s.platform.state.script = () => [
    { calls: [{ name: 'write_mail', arguments: letter }] },
    { output: 'Please check it before it goes.' },
  ];
  const text = `Tell ${letter.to} that Friday at seven is fine`;
  await s.request('POST /messages', {
    body: { id: 'message-1', text, at: new Date(NOW).toISOString() },
  });
  await s.calm();
  const [card] = (await items()).at(-1)?.cards ?? [];
  const action = card?.kind === 'action' ? card.action : undefined;
  // The person has just written the address, in the very words that are being answered.
  expect(action).toMatchObject({ state: 'waiting', letter });
  expect(action?.letter?.unfamiliar).toBeUndefined();
  expect(world.mailed).toEqual([]);

  const answers = await Promise.all(
    ['session-1', 'session-2'].map((session) =>
      s.request<{ action: IActionView }>(`POST /actions/${action?.id}`, {
        body: { approve: true },
        session,
      }),
    ),
  );
  expect(answers.map(({ status }) => status)).toEqual([200, 200]);
  await s.calm();
  await s.until(NOW + 24 * HOUR);
  expect(world.mailed.map(({ kind, to }) => [kind, to])).toEqual([['letter', letter.to]]);
  const said = await items();
  expect(said.flatMap(({ cards = [] }) => cards)).toMatchObject([{ action: { state: 'done' } }]);
  expect(
    said.filter(({ cause, text: words }) => cause === 'notice' && words.includes(letter.to)),
  ).toHaveLength(1);
});
