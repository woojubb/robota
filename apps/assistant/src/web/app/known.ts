/** What the page knows of the person, and how the server's answers are put into it. */
import type { IChanges, IItem, IStart } from '../../shared/contract';

export interface IKnown extends IStart {
  /** Everything from this position on is loaded. */
  from: number;
  /** Changes to items before that: what is being loaded can be older than they are. */
  before: readonly IItem[];
}

const lowest = (items: readonly IItem[], otherwise: number) =>
  items.reduce((least, { pos }) => Math.min(least, pos), otherwise);

function put(items: readonly IItem[], changed: readonly IItem[]): IItem[] {
  const byPosition = new Map(items.map((item) => [item.pos, item]));
  for (const item of changed) {
    if (item.who === 'gone') byPosition.delete(item.pos);
    else byPosition.set(item.pos, item);
  }
  return [...byPosition.values()].sort((one, other) => one.pos - other.pos);
}

/** One for each position, removals included. */
const latest = (items: readonly IItem[], changed: readonly IItem[]): IItem[] => [
  ...new Map([...items, ...changed].map((item) => [item.pos, item])).values(),
];

export function fromStart(start: IStart): IKnown {
  return {
    ...start,
    items: put([], start.items),
    before: [],
    from: start.more ? lowest(start.items, Infinity) : 0,
  };
}

/** The numbers of the lists stay as they are until the lists were read again. */
export function withChanges(known: IKnown, changes: IChanges): IKnown {
  const here = changes.items.filter(({ pos }) => pos >= known.from);
  const before = changes.items.filter(({ pos }) => pos < known.from);
  return {
    ...known,
    rev: changes.rev,
    items: here.length > 0 ? put(known.items, here) : known.items,
    before: before.length > 0 ? latest(known.before, before) : known.before,
    turn: changes.turn,
    browser: changes.browser,
    next: changes.next,
    messagesLeft: changes.messagesLeft,
  };
}

export function withOlder(known: IKnown, older: { items: IItem[]; more: boolean }): IKnown {
  const from = older.more ? lowest(older.items, known.from) : 0;
  return {
    ...known,
    items: put(
      put(known.items, older.items),
      known.before.filter(({ pos }) => pos >= from),
    ),
    before: known.before.filter(({ pos }) => pos < from),
    more: older.more,
    from,
  };
}
