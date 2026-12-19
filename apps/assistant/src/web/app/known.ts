/** What the page knows of the person, and how the server's answers are put into it. */
import type { IChanges, IItem, IStart } from '../../shared/contract';

export interface IKnown extends IStart {
  /** Everything from this position on is loaded. */
  from: number;
  /** Messages the person can still send today. */
  messagesLeft?: number;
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

export function fromStart(start: IStart): IKnown {
  return {
    ...start,
    items: put([], start.items),
    from: start.more ? lowest(start.items, Infinity) : 0,
  };
}

/** The numbers of the lists stay as they are until the lists were read again. */
export function withChanges(known: IKnown, changes: IChanges): IKnown {
  const here = changes.items.filter(({ pos }) => pos >= known.from);
  return {
    ...known,
    rev: changes.rev,
    items: here.length > 0 ? put(known.items, here) : known.items,
    turn: changes.turn,
    next: changes.next,
    messagesLeft: (changes as Pick<IKnown, 'messagesLeft'>).messagesLeft,
  };
}

export function withOlder(known: IKnown, older: { items: IItem[]; more: boolean }): IKnown {
  return {
    ...known,
    items: put(known.items, older.items),
    more: older.more,
    from: older.more ? lowest(older.items, known.from) : 0,
  };
}
