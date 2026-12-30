/** The states the pages can be looked at in, by name. */
import type { IEntryView, IItem, IMemoryView, TErrorCode, TLocale } from '../../shared/contract';
import en from './__fixtures__/en.json';
import ko from './__fixtures__/ko.json';
import { entry, type IWorld } from './world';

export const TEXTS: Readonly<Record<TLocale, typeof ko>> = { ko, en };
const MINUTE = 60_000;
const DAY = 1_440;

const pad = (value: number) => String(value).padStart(2, '0');
/** YYYY-MM-DD so many days from today on the clock of the machine. */
function dateIn(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

export function bare(locale: TLocale): IWorld {
  return {
    person: 'dev',
    locale,
    signedIn: true,
    profile: {
      email: 'jiwoo@example.com',
      locale,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      callMe: TEXTS[locale].callMe,
      speech: 'polite',
      briefing: { on: true, at: '08:00' },
      quiet: { on: true, from: '23:00', to: '08:00' },
      mailReminders: true,
      browserHost: 'managed',
      testBrowserAllowed: true,
      devices: 0,
    },
    messagesLeft: 100,
    items: [],
    entries: [],
    memories: [],
    lists: { agenda: 1, memory: 1, profile: 1 },
    rev: 1,
    waiting: new Set(),
  };
}

type TSaid = Partial<IItem> & { ago: number; text: string };
function say(world: IWorld, ...said: TSaid[]): void {
  for (const { ago: minutes, ...item } of said) {
    const pos = world.items.length + 1;
    const turn = `t${pos}`;
    world.items.push({
      pos,
      id: `i${pos}`,
      who: 'assistant',
      cause: item.who === 'person' ? 'said' : 'answer',
      at: ago(minutes),
      turn,
      rev: 1,
      ...item,
    });
  }
}

/** What everybody has who has used it for some days. */
function lived(locale: TLocale) {
  const world = bare(locale);
  const t = TEXTS[locale];
  const entries: Record<'briefing' | 'tax' | 'yoga' | 'insurance' | 'blanket', IEntryView> = {
    briefing: {
      ...entry({ kind: 'todo', title: t.briefingTitle, date: dateIn(1), time: '08:00' }, 'e1'),
      kind: 'briefing',
      repeat: { every: 'day' },
    },
    tax: entry({ kind: 'remind', title: t.taxTitle, date: dateIn(1), time: '09:00' }, 'e2'),
    yoga: entry(
      {
        kind: 'appointment',
        title: t.yogaTitle,
        date: dateIn(3),
        time: '19:00',
        repeat: { every: 'week', days: [4] },
        leadMinutes: 60,
      },
      'e3',
    ),
    insurance: entry(
      { kind: 'look', title: t.insuranceTitle, date: dateIn(4), time: '10:00' },
      'e4',
    ),
    blanket: entry({ kind: 'todo', title: t.blanketTitle }, 'e5'),
  };
  const memory = (id: string, text: string, given: Partial<IMemoryView>): IMemoryView => ({
    id,
    text,
    about: 'me',
    from: 'talk',
    at: ago(DAY),
    words: true,
    ...given,
  });
  const memories = {
    job: memory('m1', t.memoryJob, {}),
    coffee: memory('m2', t.memoryCoffee, {}),
    yoga: memory('m3', t.memoryYoga, { about: 'routine' }),
    minsu: memory('m4', t.memoryMinsu, {
      about: 'person',
      name: t.minsu,
      from: 'written',
      words: false,
    }),
  };
  world.entries = Object.values(entries);
  world.memories = Object.values(memories);
  return { world, t, entries, memories };
}

function first(locale: TLocale): IWorld {
  const world = bare(locale);
  delete world.profile.callMe;
  say(world, { ago: 0, text: TEXTS[locale].first, cause: 'first' });
  return world;
}

/** The second approved screen: the first words and the first reminder. */
function begun(locale: TLocale): IWorld {
  const world = first(locale);
  const t = TEXTS[locale];
  const tax = entry({ kind: 'remind', title: t.taxTitle, date: dateIn(1), time: '09:00' }, 'e2');
  world.entries = [tax];
  say(
    world,
    { ago: 0, who: 'person', text: t.taxAsk },
    { ago: 0, text: t.taxAnswer, cards: [{ kind: 'entry', entry: tax }] },
    { ago: 0, text: t.pushOffer, cause: 'notice', cards: [{ kind: 'push' }] },
  );
  return world;
}

function day(locale: TLocale): IWorld {
  const { world, t, entries, memories } = lived(locale);
  const { yoga, coffee } = memories;
  say(
    world,
    { ago: DAY + 30, who: 'person', text: t.taxAsk },
    { ago: DAY + 30, text: t.taxAnswer, cards: [{ kind: 'entry', entry: entries.tax }] },
    { ago: 125, text: t.briefing, cause: 'briefing' },
    { ago: 121, who: 'person', text: t.insuranceAsk },
    { ago: 121, text: t.insuranceAnswer, cards: [{ kind: 'entry', entry: entries.insurance }] },
    { ago: 12, who: 'person', text: t.cafeAsk },
    { ago: 12, text: t.cafeAnswer, used: [yoga, coffee] },
    { ago: 11, who: 'person', text: t.teaAsk },
    {
      ago: 10,
      text: t.teaAnswer,
      sources: [
        { title: t.teaSourceOne, url: 'https://tea.example.com/hours' },
        { title: t.teaSourceTwo, url: 'https://www.example.org/seongsu' },
      ],
    },
  );
  return world;
}

function cards(locale: TLocale): IWorld {
  const { world, t, entries } = lived(locale);
  const open = { createdAt: ago(9), expiresAt: ago(-14 * DAY) };
  const letter = { to: 'minsu@example.com', subject: t.letterSubject, body: t.letterBody };
  say(
    world,
    {
      ago: 30,
      text: t.taxTold,
      cause: 'reminder',
      cards: [
        {
          kind: 'entry',
          entry: entries.tax,
          occurrence: 'o1',
          answers: ['done', 'hour', 'tomorrow'],
        },
      ],
    },
    { ago: 25, text: t.lookTold, cause: 'look', undelivered: true },
    { ago: 20, who: 'person', text: t.rememberAsk },
    { ago: 20, text: t.remembered, noted: [{ id: 'm9', text: t.memoryQuiet }] },
    { ago: 15, who: 'person', text: t.promiseAsk },
    { ago: 15, text: t.promiseAnswer, notOnAgenda: true },
    { ago: 12, who: 'person', text: t.unchangedAsk },
    { ago: 12, text: t.unchangedAnswer, unchanged: true },
    { ago: 10, who: 'person', text: t.manyAsk },
    {
      ago: 10,
      text: t.manyAnswer,
      cards: [
        {
          kind: 'action',
          action: {
            ...open,
            id: 'a1',
            kind: 'many',
            state: 'waiting',
            many: { what: 'entries', does: 'remove', titles: t.manyTitles },
          },
        },
      ],
    },
    { ago: 9, who: 'person', text: t.letterAsk },
    {
      ago: 9,
      text: t.letterAnswer,
      cards: [
        { kind: 'action', action: { ...open, id: 'a2', kind: 'letter', state: 'waiting', letter } },
      ],
    },
  );
  return world;
}

/** The last words wait for their answer, and this is how it goes. */
function answering(locale: TLocale, turn: IWorld['turn']): IWorld {
  const world = day(locale);
  const t = TEXTS[locale];
  world.items = world.items.slice(0, -1);
  world.turn = turn?.doing === 'searching' ? { ...turn, query: t.searchQuery } : turn;
  return world;
}
const stopped = (state: 'waiting' | 'failed', reason: TErrorCode) => (locale: TLocale) =>
  answering(locale, { id: 't8', state, reason });

/** Months of talk, with a long answer at the end. */
function long(locale: TLocale): IWorld {
  const { world, t } = lived(locale);
  for (let i = 80; i > 0; i -= 1)
    say(
      world,
      ...t.talk.map((text, at) => ({
        ago: i * 400 + (t.talk.length - at),
        text: `${text} (${i})`,
        ...(at % 2 === 0 ? { who: 'person' as const } : {}),
      })),
    );
  say(
    world,
    { ago: 2, who: 'person', text: t.insuranceAsk },
    { ago: 1, text: t.longAnswer, cut: true },
  );
  return world;
}

export const SCENES: Readonly<Record<string, (locale: TLocale) => IWorld>> = {
  first,
  begun,
  day,
  cards,
  long,
  working: (locale) => answering(locale, { id: 't8', state: 'working', doing: 'searching' }),
  waiting: stopped('waiting', 'unavailable'),
  full: stopped('waiting', 'service_daily_limit'),
  failed: stopped('failed', 'unavailable'),
  empty: bare,
  last: (locale) => ({ ...day(locale), messagesLeft: 3 }),
  broken: (locale) => ({ ...day(locale), broken: true }),
  abroad: (locale) => {
    const world = day(locale);
    return { ...world, profile: { ...world.profile, zone: 'America/New_York' } };
  },
  out: (locale) => ({ ...bare(locale), signedIn: false }),
};
