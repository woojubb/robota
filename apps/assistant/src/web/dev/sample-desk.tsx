/** A desk with a person's things on it and no server behind it, for the tests and for looking at screens. */
import type { ReactNode } from 'react';

import type {
  IEntryView,
  IItem,
  ILetter,
  IMemoryView,
  IRoutes,
  TLocale,
  TRouteName,
} from '../../shared/contract';
import { CallError, type TCall } from '../app/client';
import { DeskContext, type IDesk, type IDeskActions } from '../app/desk';
import { openKept } from '../app/kept';
import { LocaleContext } from '../app/words';
import fixtures from './__fixtures__/screens.json';

/** Saturday, 19 December 2026, 9:41 in Seoul: the morning of the approved screens. */
export const NOW = Date.parse('2026-12-19T00:41:00Z');
const AT = new Date(NOW).toISOString();

export interface ICallMade {
  route: TRouteName;
  signal?: AbortSignal;
  params?: readonly string[];
  query?: unknown;
  body?: unknown;
}
type TAnswers = {
  [K in TRouteName]?: (input: ICallMade) => IRoutes[K]['answer'] | Promise<IRoutes[K]['answer']>;
};

export function sampleEntries(
  locale: TLocale,
): Record<keyof typeof fixtures.ko.entries, IEntryView> {
  const { entries: title } = fixtures[locale];
  const open = { state: 'open', updatedAt: AT } as const;
  const at = (date: string, time: string) => ({
    date,
    time,
    at: new Date(`${date}T${time}:00+09:00`).toISOString(),
  });
  const said = (date: string, time: string) => {
    const when = at(date, time);
    return { ...when, speaksAt: when.at };
  };
  return {
    left: {
      id: 'e1',
      kind: 'remind',
      title: title.left,
      date: '2026-12-19',
      time: '09:00',
      ...open,
    },
    briefing: {
      id: 'e2',
      kind: 'briefing',
      title: title.briefing,
      ...said('2026-12-20', '08:00'),
      repeat: { every: 'day' },
      ...open,
    },
    tax: { id: 'e3', kind: 'remind', title: title.tax, ...said('2026-12-20', '09:00'), ...open },
    dentist: {
      id: 'e4',
      kind: 'appointment',
      title: title.dentist,
      ...at('2026-12-21', '15:00'),
      leadMinutes: 60,
      speaksAt: '2026-12-21T05:00:00.000Z',
      ...open,
    },
    yoga: {
      id: 'e5',
      kind: 'remind',
      title: title.yoga,
      ...said('2026-12-24', '19:00'),
      repeat: { every: 'week', days: [4] },
      ...open,
    },
    insurance: {
      id: 'e6',
      kind: 'look',
      title: title.insurance,
      ...said('2026-12-31', '10:00'),
      ...open,
    },
    quilt: { id: 'e7', kind: 'todo', title: title.quilt, ...open },
    done: { id: 'e8', kind: 'todo', title: title.done, state: 'done', updatedAt: AT },
    gone: { id: 'e9', kind: 'todo', title: title.gone, state: 'gone', updatedAt: AT },
  };
}

export function sampleMemories(locale: TLocale): Record<string, IMemoryView> {
  const { memories: text } = fixtures[locale];
  const talk = { from: 'talk', at: AT, words: true } as const;
  const written = { from: 'written', at: AT, words: false } as const;
  return {
    job: { id: 'm1', about: 'me', text: text.job, ...talk },
    coffee: { id: 'm2', about: 'me', text: text.coffee, ...talk },
    yoga: { id: 'm3', about: 'routine', text: text.yoga, ...talk },
    friend: { id: 'm4', about: 'person', name: text.friendName, text: text.friend, ...written },
    place: { id: 'm5', about: 'place', name: text.placeName, text: text.place, ...talk },
  };
}

export const sampleLetter = (locale: TLocale): ILetter => ({
  to: 'minsu@example.com',
  ...fixtures[locale].letter,
});

export const sampleWords = (locale: TLocale): IItem[] =>
  fixtures[locale].said.map((text, index) => ({
    pos: index + 1,
    id: `i${index + 1}`,
    who: index === 0 ? 'person' : 'assistant',
    cause: index === 0 ? 'said' : 'answer',
    text,
    at: AT,
  }));

export function sampleDesk(
  locale: TLocale,
  change: Partial<IDesk & IDeskActions> = {},
  answers: TAnswers = {},
): { desk: IDesk & IDeskActions; calls: ICallMade[] } {
  const calls: ICallMade[] = [];
  const call = (async (route: TRouteName, input: Omit<ICallMade, 'route'> = {}) => {
    const made = { route, ...input };
    calls.push(made);
    const answer = answers[route] as ((input: ICallMade) => unknown) | undefined;
    if (!answer) throw new CallError('unavailable');
    return answer(made);
  }) as TCall;
  const desk: IDesk & IDeskActions = {
    person: 'p1',
    rev: 1,
    profile: {
      email: 'jiwoo@example.com',
      locale,
      zone: 'Asia/Seoul',
      callMe: fixtures[locale].name,
      speech: 'polite',
      briefing: { on: true, at: '08:00' },
      quiet: { on: true, from: '23:00', to: '08:00' },
      mailReminders: true,
      browserHost: 'managed',
      testBrowserAllowed: false,
      devices: 1,
    },
    items: [],
    more: false,
    from: 0,
    older: 'idle',
    unsent: [],
    unread: 0,
    messagesLeft: 100,
    entries: Object.values(sampleEntries(locale)),
    memories: Object.values(sampleMemories(locale)),
    pushKey: 'BA',
    offline: false,
    call,
    refresh: () => undefined,
    editEntry: () => undefined,
    signOut: () => Promise.resolve(),
    leave: () => Promise.resolve(),
    signedOut: () => undefined,
    say: () => undefined,
    sendNow: () => undefined,
    discard: () => undefined,
    loadOlder: () => undefined,
    shown: () => undefined,
    seen: () => undefined,
    kept: openKept('p1'),
    ...change,
  };
  return { desk, calls };
}

export function OnDesk({ desk, children }: { desk: IDesk & IDeskActions; children: ReactNode }) {
  return (
    <LocaleContext value={desk.profile.locale}>
      <DeskContext value={desk}>{children}</DeskContext>
    </LocaleContext>
  );
}
