/** A conversation to stand in for the thread: it keeps items, and has them delivered as the thread does. */
import { vi } from 'vitest';

import type { IItem } from '../../../shared/contract';
import { stage, type IStageOptions } from '../../__tests__/stage';
import type { IFeature } from '../../person/feature';
import type { INewItem, IThread } from '../../person/ports';

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;

/** A point of the curve and a secret: their form is checked, and nothing is encrypted with them. */
const KEYS = {
  p256dh: [
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLex',
    'hqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  ].join(''),
  auth: ['BTBZMqHH6r4Tts7J', '_aSIgg'].join(''),
};
export const endpointOf = (name: string) => `https://push.example.com/${name}`;
export const deviceInput = (name: string) => ({
  endpoint: endpointOf(name),
  keys: KEYS,
  label: name,
});

export function setting(options: IStageOptions = {}) {
  const items: IItem[] = [];
  const refreshed: string[] = [];
  /** The first words are written while the stage is still being built. */
  let now = () => 0;

  function add(item: INewItem): number {
    const known = items.find(({ id }) => id === item.id);
    if (known) return known.pos;
    const pos = items.length + 1;
    items.push({
      pos,
      id: item.id ?? `item-${pos}`,
      who: item.who,
      cause: item.cause,
      text: item.text,
      at: new Date(item.at ?? now()).toISOString(),
    });
    if (item.deliver) s.ports.delivery.announce(pos, item.deliver.urgency, item.deliver.at);
    return pos;
  }
  const item = (pos: number) => items.find((one) => one.pos === pos);
  const thread: IThread = {
    add,
    item,
    amend(pos, change) {
      const found = item(pos);
      if (found && change.undelivered) found.undelivered = true;
    },
    remove: () => 0,
    hush: () => undefined,
    ofTurns: () => [],
    refresh: (kind, id) => void refreshed.push(`${kind} ${id}`),
    waiting: () => [],
    take: () => undefined,
    history: () => [],
    readingBirthAt: () => undefined,
    find: (asked, limit) =>
      items
        .filter(({ text }) => asked.some((word) => text.toLowerCase().includes(word)))
        .reverse()
        .slice(0, limit)
        .map(({ pos, who, text, at }) => ({
          pos,
          role: who === 'person' ? ('user' as const) : ('assistant' as const),
          text,
          at: Date.parse(at),
        })),
  };
  const s = stage({ ...options, ports: { thread, ...options.ports } });
  now = () => s.world.now;

  /** Something is told now: a reminder that was set for `at`, or what the assistant says of its own. */
  function tell(text: string, at?: number): number {
    return s.core.change(() =>
      add({
        who: 'assistant',
        cause: at === undefined ? 'answer' : 'reminder',
        text,
        deliver: at === undefined ? { urgency: 'own' } : { urgency: 'set', at },
      }),
    );
  }

  return {
    s,
    world: s.world,
    items,
    refreshed,
    tell,
    said: (text: string) => add({ who: 'person', cause: 'said', text }),
    /** What the app said last about something that was approved. */
    receipt: () => items.filter(({ cause }) => cause === 'notice').at(-1)?.text,
    /** Stands in for the agenda: the first of the parts to be woken, tells a reminder at its time. */
    remind(at: number, text: string) {
      let due: number | undefined = at;
      const agenda: IFeature = {
        name: 'reminders',
        wakeAt: () => due,
        onWake() {
          due = undefined;
          tell(text, at);
        },
      };
      (s.person.features as IFeature[]).unshift(agenda);
      s.core.change(() => undefined);
    },
    subscribe: (name = 'laptop', session = 'session-1') =>
      s.request<{ devices: number }>('PUT /devices', { body: deviceInput(name), session }),
    shown: (pos: number) => s.request('POST /shown', { body: { pos } }),
    /** For work that never ends: rings the alarm once when it is due by then, and waits for nothing. */
    async ring(at: number) {
      s.world.now = Math.max(s.world.now, at);
      if (s.world.alarm !== null && s.world.alarm <= s.world.now) {
        s.world.alarm = null;
        s.person.wake();
      }
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}
