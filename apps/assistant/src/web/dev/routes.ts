/** Every route of a signed-in person, answered from the world in memory. */
import { LIMITS, type IEntryView, type IRoutes, type TRouteName } from '../../shared/contract';
import { excerpt, phraseIndex, searchPhrase } from '../../shared/thread-search';
import { TEXTS } from './scenes';
import { before, change, changesAfter, entry, put, Refused, startOf, type IWorld } from './world';

const STEP_MS = 1_400;
const HOUR_MS = 3_600_000;

type THandlers = {
  [K in TRouteName]: (
    world: IWorld,
    input: { id: string; query: Record<string, string>; body: IRoutes[K]['body'] },
  ) => IRoutes[K]['answer'] | Promise<IRoutes[K]['answer']>;
};

const newId = () => Math.random().toString(36).slice(2, 12);
const rev = (world: IWorld) => ({ rev: world.rev });

/** Goes through what an answer can be doing, and answers. */
function answer(world: IWorld, turn: string): void {
  const t = TEXTS[world.locale];
  const doings = ['thinking', 'recalling', 'searching', 'reading'] as const;
  doings.forEach((doing, index) => {
    setTimeout(() => {
      if (index > 0 && world.turn?.id !== turn) return;
      const query = doing === 'searching' ? { query: t.searchQuery } : {};
      world.turn = { id: turn, state: 'working', doing, ...query };
      change(world);
    }, index * STEP_MS);
  });
  setTimeout(() => {
    if (world.turn?.id !== turn) return;
    world.turn = undefined;
    put(world, { id: newId(), who: 'assistant', cause: 'answer', text: t.echo, turn });
  }, doings.length * STEP_MS);
}

function changeEntry(world: IWorld, id: string, how: (was: IEntryView) => IEntryView) {
  const was = world.entries.find((one) => one.id === id);
  if (!was) throw new Refused('not_found');
  const now = { ...how(was), updatedAt: new Date().toISOString() };
  world.entries = world.entries.map((one) => (one.id === id ? now : one));
  change(world, 'agenda');
  showCards(world, (card) =>
    card.kind === 'entry' && card.entry.id === id ? { ...card, entry: now } : card,
  );
  return { entry: now };
}

type TCards = NonNullable<IWorld['items'][number]['cards']>;
function showCards(world: IWorld, how: (card: TCards[number]) => TCards[number]): void {
  for (const item of world.items) {
    const cards = item.cards?.map(how);
    if (cards && cards.some((card, index) => card !== item.cards?.[index]))
      put(world, { ...item, cards });
  }
}

function forget(world: IWorld, which: (id: string) => boolean): { removed: number } {
  const left = world.memories.filter(({ id }) => !which(id));
  const removed = world.memories.length - left.length;
  world.memories = left;
  change(world, 'memory');
  return { removed };
}

export const HANDLERS: THandlers = {
  'GET /start': (world) => startOf(world),
  async 'GET /changes'(world, { query }) {
    const after = Number(query['after']);
    if (world.rev <= after)
      await new Promise<void>((resolve) => {
        world.waiting.add(resolve);
        setTimeout(resolve, Number(query['wait']) * 1_000);
      });
    return changesAfter(world, after);
  },
  'POST /messages'(world, { body }) {
    if (world.items.some(({ id }) => id === body.id)) return rev(world);
    if (body.text.length > LIMITS.messageChars) throw new Refused('invalid');
    if (world.messagesLeft === 0) throw new Refused('person_daily_limit');
    world.messagesLeft -= 1;
    const turn = newId();
    put(world, { id: body.id, who: 'person', cause: 'said', text: body.text, at: body.at, turn });
    answer(world, turn);
    return rev(world);
  },
  'GET /thread': (world, { query }) => before(world, Number(query['before'])),
  'POST /remote-browser': () => ({ status: 'unavailable' }),
  'POST /temporary-search': () => ({ results: [] }),
  'POST /thread/search': (world, { body }) => {
    const phrase = searchPhrase(body.text);
    if (!phrase) throw new Refused('invalid');
    const matches = world.items.toReversed().flatMap(({ who, text, pos, at, turn }) =>
      who === 'gone' || (who === 'person' && (!turn || turn === world.turn?.id)) || phraseIndex(text, phrase) < 0
        ? [] : [{ pos, who, text: excerpt(text, phrase), at }],
    );
    return { matches: matches.slice(0, LIMITS.threadMatches) };
  },
  'DELETE /turns/:id/words'(world, { id }) {
    for (const item of world.items.filter(({ turn }) => turn === id))
      put(world, { ...item, who: 'gone', text: '' });
    return rev(world);
  },
  'POST /turns/:id/again'(world) {
    answer(world, newId());
    return rev(world);
  },
  'POST /turns/:id/stop'(world) {
    world.turn = undefined;
    return { rev: change(world) };
  },
  'GET /agenda': (world) => ({ entries: world.entries }),
  'POST /agenda'(world, { body }) {
    const added = entry(body, newId());
    world.entries = [...world.entries, added];
    change(world, 'agenda');
    return { entry: added };
  },
  'PATCH /agenda/:id': (world, { id, body }) =>
    changeEntry(world, id, (was) => entry({ ...was, ...body } as IEntryView, id)),
  'DELETE /agenda/:id': (world, { id }) =>
    changeEntry(world, id, (was) => ({ ...was, state: 'gone' })),
  'POST /occurrences/:id'(world, { id, body }) {
    const told = world.items
      .flatMap(({ cards = [] }) => cards)
      .find((card) => card.kind === 'entry' && card.occurrence === id);
    if (told?.kind !== 'entry') throw new Refused('not_found');
    showCards(world, (card) =>
      card.kind === 'entry' && card.occurrence === id ? { ...card, answers: [] } : card,
    );
    const later = body.answer === 'hour' ? HOUR_MS : 24 * HOUR_MS;
    return changeEntry(world, told.entry.id, (was) =>
      body.answer === 'done'
        ? { ...was, state: 'done' }
        : { ...was, speaksAt: new Date(Date.now() + later).toISOString() },
    );
  },
  'GET /memories': (world) => ({ memories: world.memories }),
  'POST /memories'(world, { body }) {
    const at = new Date().toISOString();
    const memory = { ...body, id: newId(), from: 'written' as const, at, words: false };
    world.memories = [...world.memories, memory];
    change(world, 'memory');
    return { memory };
  },
  'PUT /memories/:id'(world, { id, body }) {
    const was = world.memories.find((one) => one.id === id);
    if (!was) throw new Refused('not_found');
    const memory = { ...was, text: body.text, id: newId() };
    world.memories = world.memories.map((one) => (one.id === id ? memory : one));
    change(world, 'memory');
    return { memory };
  },
  'GET /memories/:id/words': (world) => ({ items: startOf(world).items.slice(0, 2) }),
  'DELETE /memories/:id': (world, { id }) => forget(world, (one) => one === id),
  'DELETE /memories': (world) => forget(world, () => true),
  'POST /actions/:id'(world, { id, body }) {
    const card = world.items
      .flatMap(({ cards = [] }) => cards)
      .find((one) => one.kind === 'action' && one.action.id === id);
    if (card?.kind !== 'action') throw new Refused('not_found');
    const action = {
      ...card.action,
      ...(body.approve && body.letter ? { letter: body.letter } : {}),
      state: body.approve ? ('done' as const) : ('declined' as const),
      decidedAt: new Date().toISOString(),
    };
    showCards(world, (one) =>
      one.kind === 'action' && one.action.id === id ? { kind: 'action', action } : one,
    );
    return { action };
  },
  'POST /mcp-approvals/:id'(world, { id, body }) {
    const card = world.items
      .flatMap(({ cards = [] }) => cards)
      .find((one) => one.kind === 'mcp' && one.approval.id === id);
    if (card?.kind !== 'mcp') throw new Refused('not_found');
    const approval = {
      ...card.approval,
      state: body.approve ? ('approved' as const) : ('declined' as const),
      decidedAt: new Date().toISOString(),
    };
    showCards(world, (one) =>
      one.kind === 'mcp' && one.approval.id === id ? { kind: 'mcp', approval } : one,
    );
    return { approval };
  },
  'GET /connections': () => ({ connections: [] }),
  // The development world cannot prove discovery against an external server.
  'POST /connections': () => {
    throw new Refused('unavailable');
  },
  'POST /connections/oauth/start': () => {
    throw new Refused('unavailable');
  },
  'POST /connections/oauth/finish': () => {
    throw new Refused('unavailable');
  },
  'PUT /connections/:id/token': () => {
    throw new Refused('unavailable');
  },
  'PATCH /connections/:id': () => {
    throw new Refused('not_found');
  },
  'DELETE /connections/:id': () => {
    throw new Refused('not_found');
  },
  'GET /companions': () => ({ companions: [] }),
  'POST /companion-pair-code': () => {
    throw new Refused('unavailable');
  },
  'DELETE /companions/:id': () => {
    throw new Refused('not_found');
  },
  'POST /companion-claim': () => {
    throw new Refused('forbidden');
  },
  'POST /companion-verify': () => {
    throw new Refused('forbidden');
  },
  'GET /companion-services': () => ({ services: [] }),
  'PATCH /companion-services/:id': () => {
    throw new Refused('not_found');
  },
  'DELETE /companion-services/:id': () => {
    throw new Refused('not_found');
  },
  'POST /companion-service': () => {
    throw new Refused('forbidden');
  },
  'POST /companion-job-claim': () => {
    throw new Refused('forbidden');
  },
  'POST /companion-job-complete/:id': () => {
    throw new Refused('forbidden');
  },
  'GET /profile': (world) => ({ profile: world.profile }),
  'PATCH /profile'(world, { body }) {
    world.profile = { ...world.profile, ...body };
    world.locale = world.profile.locale;
    change(world, 'profile');
    return { profile: world.profile };
  },
  'PUT /devices'(world) {
    world.profile = { ...world.profile, devices: 1 };
    change(world, 'profile');
    return { devices: 1 };
  },
  'DELETE /devices'(world) {
    world.profile = { ...world.profile, devices: 0 };
    change(world, 'profile');
    return { devices: 0 };
  },
  'POST /shown': () => ({}),
  'GET /export': (world) => startOf(world),
};
