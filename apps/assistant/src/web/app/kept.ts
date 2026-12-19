/**
 * What stays on this browser: words that were not sent yet, the draft in the box, and which reminders
 * were reported as seen. Each person has a place of their own: two can be signed in here in turn.
 */
import type { ISayInput } from '../../shared/contract';

export interface IKept {
  words: readonly ISayInput[];
  draft: string;
  /** Positions, the latest last. */
  shown: readonly number[];
  /** The browser's time zone the person did not want to change to. */
  zoneLeft?: string;
  /** The offer of notifications was put off. */
  pushLater?: true;
}
export interface IKeeper {
  read(): IKept;
  change(how: (kept: IKept) => IKept): void;
  /** Leaves nothing of the person here. */
  clear(): void;
}

const keyOf = (person: string) => `assistant:${person}`;
const NOTHING: IKept = { words: [], draft: '', shown: [] };

const isWords = (value: unknown): value is ISayInput =>
  typeof value === 'object' &&
  value !== null &&
  ['id', 'text', 'at'].every(
    (name) => typeof (value as Record<string, unknown>)[name] === 'string',
  );

function read(person: string): IKept | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(keyOf(person)) ?? 'null') as Record<
      string,
      unknown
    > | null;
    if (!kept) return undefined;
    const { words, draft, shown, zoneLeft, pushLater } = kept;
    return {
      words: Array.isArray(words) ? words.filter(isWords) : [],
      draft: typeof draft === 'string' ? draft : '',
      shown: Array.isArray(shown) ? shown.filter((pos) => typeof pos === 'number') : [],
      ...(typeof zoneLeft === 'string' ? { zoneLeft } : {}),
      ...(pushLater === true ? { pushLater } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Every change starts from what is there now: another tab of the same person writes here too. */
export function openKept(person: string): IKeeper {
  let last = read(person) ?? NOTHING;
  /** It lives only as long as the page: the browser refused to keep it, or the person signed out. */
  let onlyHere = false;
  const now = () => (onlyHere ? last : (last = read(person) ?? NOTHING));
  return {
    read: now,
    change(how) {
      last = how(now());
      if (onlyHere) return;
      try {
        localStorage.setItem(keyOf(person), JSON.stringify(last));
      } catch {
        onlyHere = true;
      }
    },
    clear() {
      last = NOTHING;
      onlyHere = true;
      try {
        localStorage.removeItem(keyOf(person));
      } catch {
        // Nothing was kept either.
      }
    },
  };
}
