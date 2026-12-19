import { describe, expect, it } from 'vitest';

import type { IActionView, IEntryView } from '../../../shared/contract';
import { setting as conversation } from '../../delivery/__tests__/conversation';
import { receiptsFor } from '../../messages/post';
import { refuse, type IManyChange } from '../../person/feature';
import type { IAgenda, IMemory } from '../../person/ports';

const { many: said } = receiptsFor({ locale: 'en', speech: 'polite' });
const CALL = {
  run: 'run-1',
  turn: 'turn-1',
  startedAt: 0,
  web: false,
  refs: { id: () => undefined, ref: () => '' },
};
const TITLES = ['Yoga', 'Dentist', 'Tax papers', 'Bedding'];

function setting() {
  const entries = new Map(
    TITLES.map((title, index): [string, IEntryView] => [
      `e${index}`,
      { id: `e${index}`, kind: 'todo', title, state: 'open', updatedAt: 'then' },
    ]),
  );
  const memories = new Map(['No coffee', 'Yoga on Thursdays', 'Minsu'].map((t, i) => [`m${i}`, t]));
  const applied: { many: IManyChange; updatedAt?: Record<string, string> }[] = [];
  const agenda: Partial<IAgenda> = {
    briefing: () => ({ on: false, at: '08:00' }),
    view: (id) => entries.get(id),
    applyMany(many, updatedAt) {
      applied.push({ many, updatedAt });
      const same = (id: string) => entries.get(id)?.updatedAt === updatedAt[id];
      return { done: many.ids.filter(same), left: many.ids.filter((id) => !same(id)) };
    },
  };
  const memory: Partial<IMemory> = {
    named: (ids) =>
      ids.flatMap((id) => ({ id, text: memories.get(id) ?? '' })).filter((m) => m.text),
    applyMany(many) {
      applied.push({ many });
      return {
        done: many.ids.filter((id) => memories.has(id)),
        left: many.ids.filter((id) => !memories.has(id)),
      };
    },
  };
  const one = conversation({
    locale: 'en',
    ports: { agenda: agenda as IAgenda, memory: memory as IMemory },
  });
  const { s } = one;
  return {
    ...one,
    entries,
    memories,
    applied,
    agenda,
    propose: (many: IManyChange) => s.core.change(() => s.ports.actions.proposeMany(many, CALL)),
    decide: (id: string, body: Record<string, unknown>) =>
      s.request<{ action: IActionView }>(`POST /actions/${id}`, { body }),
  };
}

describe('many changes at once', () => {
  it('wait with the titles they are about, and nothing happens before', () => {
    const { s, propose, applied } = setting();
    const id = propose({ what: 'entries', does: 'remove', ids: ['e0', 'e1', 'gone', 'e2'] });
    expect(s.ports.actions.view(id)).toMatchObject({
      kind: 'many',
      state: 'waiting',
      many: { what: 'entries', does: 'remove', titles: ['Yoga', 'Dentist', 'Tax papers'] },
    });
    expect(applied).toEqual([]);
  });

  it('are carried out once, as they were shown', async () => {
    const { s, propose, decide, applied, receipt, refreshed } = setting();
    const change = { time: '19:00' };
    const id = propose({ what: 'entries', does: 'change', ids: ['e0', 'e1', 'e2'], change });
    expect(s.ports.actions.view(id)?.many?.change).toEqual(change);
    const answer = await decide(id, { approve: true });
    expect(answer.body.action.state).toBe('done');
    await decide(id, { approve: true });
    expect(applied).toEqual([
      {
        many: { what: 'entries', does: 'change', ids: ['e0', 'e1', 'e2'], change },
        updatedAt: { e0: 'then', e1: 'then', e2: 'then' },
      },
    ]);
    expect(receipt()).toBe(said.changed.replace('{count}', '3'));
    expect(refreshed).toContain(`action ${id}`);
  });

  it('are gone with the messages they stood in', () => {
    const { s, propose } = setting();
    const id = propose({ what: 'entries', does: 'remove', ids: ['e0', 'e1', 'e2'] });
    s.ports.actions.forget([id]);
    expect(s.ports.actions.view(id)).toBeUndefined();
    expect(s.ports.actions.waiting()).toBe(0);
  });

  it('leave alone what changed in the meantime, and name it', async () => {
    const { propose, decide, entries, receipt } = setting();
    const id = propose({ what: 'entries', does: 'remove', ids: ['e0', 'e1', 'e2'] });
    const dentist = entries.get('e1');
    if (dentist) entries.set('e1', { ...dentist, title: 'Dentist at four', updatedAt: 'now' });
    await decide(id, { approve: true });
    expect(receipt()).toBe(
      `${said.removed.replace('{count}', '2')} ${said.left.replace('{titles}', 'Dentist')}`,
    );
  });

  it('keep no copy of a memory: a deleted one is neither on the card nor in what is said', async () => {
    const { s, propose, decide, memories, items } = setting();
    const id = propose({ what: 'memories', does: 'remove', ids: ['m0', 'm1', 'm2'] });
    expect(s.ports.actions.view(id)?.many?.titles).toHaveLength(3);
    memories.delete('m1');
    expect(s.ports.actions.view(id)?.many?.titles).toEqual(['No coffee', 'Minsu']);
    await decide(id, { approve: true });
    const kept = JSON.stringify([s.sql.all('SELECT * FROM actions'), items]);
    expect(kept).not.toMatch(/coffee|Thursdays|Minsu/u);
    expect(items.at(-1)?.text).toBe(
      `${said.removed.replace('{count}', '2')} ${said.leftCount.replace('{count}', '1')}`,
    );
  });

  it('are refused when nothing is as it was', async () => {
    const { propose, decide, memories, receipt } = setting();
    const id = propose({ what: 'memories', does: 'remove', ids: ['m0', 'm1', 'm2'] });
    memories.clear();
    expect((await decide(id, { approve: true })).body.action.state).toBe('refused');
    expect(receipt()).toBe(said.none);
  });

  it('are left as they are when the person says so', async () => {
    const { propose, decide, applied, receipt } = setting();
    const id = propose({ what: 'memories', does: 'remove', ids: ['m0', 'm1', 'm2'] });
    expect((await decide(id, { approve: false })).body.action.state).toBe('declined');
    expect([applied, receipt()]).toEqual([[], said.declined]);
  });

  it('keep waiting when they cannot be made', async () => {
    const { s, propose, decide, agenda } = setting();
    const id = propose({ what: 'entries', does: 'change', ids: ['e0'], change: { time: '08:00' } });
    agenda.applyMany = () => refuse('past');
    expect((await decide(id, { approve: true })).status).toBe(422);
    expect(s.ports.actions.view(id)?.state).toBe('waiting');
    const letter = { to: 'a@example.com', subject: 'a', body: 'a' };
    expect((await decide(id, { approve: true, letter })).status).toBe(400);
  });

  it('are not proposed about nothing', () => {
    const { propose } = setting();
    expect(() => propose({ what: 'entries', does: 'remove', ids: ['gone'] })).toThrow('not_found');
  });
});
