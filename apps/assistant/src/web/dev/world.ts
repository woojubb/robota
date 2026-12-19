/** A person's object as far as the pages can tell, in the memory of the development server. */
import type {
  IChanges,
  IEntryInput,
  IEntryView,
  IItem,
  IMemoryView,
  IProfile,
  IStart,
  ITurnView,
  TErrorCode,
  TLocale,
} from '../../shared/contract';

const AT_START = 30;

export class Refused extends Error {
  constructor(readonly code: TErrorCode) {
    super(code);
  }
}

export interface IWorld {
  /** One for each scene, so that what the browser keeps of one is not found in the next. */
  person: string;
  locale: TLocale;
  signedIn: boolean;
  /** Requests fail while it is set. */
  broken?: boolean;
  profile: IProfile;
  messagesLeft: number;
  items: (IItem & { rev: number })[];
  turn?: ITurnView;
  entries: IEntryView[];
  memories: IMemoryView[];
  lists: IChanges['lists'];
  rev: number;
  waiting: Set<() => void>;
}

export function change(world: IWorld, list?: keyof IChanges['lists']): number {
  world.rev += 1;
  if (list) world.lists = { ...world.lists, [list]: world.rev };
  for (const wake of world.waiting) wake();
  world.waiting.clear();
  return world.rev;
}

/** A new item at the end, or an old one in its new shape. */
export function put(
  world: IWorld,
  item: Omit<IItem, 'pos' | 'at'> & { pos?: number; at?: string },
) {
  const pos = item.pos ?? (world.items.at(-1)?.pos ?? 0) + 1;
  const at = item.at ?? new Date().toISOString();
  const rev = change(world);
  world.items = [...world.items.filter((one) => one.pos !== pos), { ...item, pos, at, rev }].sort(
    (one, other) => one.pos - other.pos,
  );
}

const bare = ({ rev: _rev, ...item }: IItem & { rev: number }): IItem => item;

function next(world: IWorld): IChanges['next'] {
  const coming = world.entries
    .filter(({ state, at }) => state === 'open' && at && Date.parse(at) > Date.now())
    .sort((one, other) => Date.parse(one.at ?? '') - Date.parse(other.at ?? ''))[0];
  return coming?.at ? { title: coming.title, at: coming.at } : undefined;
}

export function changesAfter(world: IWorld, after: number): IChanges {
  return {
    rev: world.rev,
    items: world.items.filter(({ rev }) => rev > after).map(bare),
    ...(world.turn ? { turn: world.turn } : {}),
    ...(next(world) ? { next: next(world) } : {}),
    messagesLeft: world.messagesLeft,
    lists: world.lists,
  };
}

export function startOf(world: IWorld): IStart {
  return {
    ...changesAfter(world, 0),
    items: world.items.slice(-AT_START).map(bare),
    more: world.items.length > AT_START,
    person: world.person,
    profile: world.profile,
    entries: world.entries,
    memories: world.memories,
    pushKey: '',
  };
}

export function before(world: IWorld, pos: number): { items: IItem[]; more: boolean } {
  const older = world.items.filter((item) => item.pos < pos && item.who !== 'gone');
  return { items: older.slice(-AT_START).map(bare), more: older.length > AT_START };
}

/** The wall clock of the machine stands for the person's. */
export function entry(input: IEntryInput | IEntryView, id: string): IEntryView {
  const at =
    input.date && input.time ? new Date(`${input.date}T${input.time}:00`).toISOString() : undefined;
  return {
    ...input,
    repeat: input.repeat ?? undefined,
    id,
    state: 'state' in input ? input.state : 'open',
    at,
    speaksAt: at,
    updatedAt: new Date().toISOString(),
  };
}
