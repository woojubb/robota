/**
 * What stays on this browser: words that were not sent yet, the draft in the box, and which reminders
 * were reported as seen. It belongs to one person; whoever comes next does not find it.
 */
import type { ISayInput } from '../../shared/contract';

export interface IKept {
  words: readonly ISayInput[];
  draft: string;
  /** Positions, the latest last. */
  shown: readonly number[];
  /** The browser's time zone the person did not want to change to. */
  zoneLeft?: string;
}
export interface IKeeper {
  read(): IKept;
  change(how: (kept: IKept) => IKept): void;
  /** Leaves nothing of the person here. */
  clear(): void;
}

const KEY = 'assistant';
const NOTHING: IKept = { words: [], draft: '', shown: [] };

const isWords = (value: unknown): value is ISayInput =>
  typeof value === 'object' &&
  value !== null &&
  ['id', 'text', 'at'].every(
    (name) => typeof (value as Record<string, unknown>)[name] === 'string',
  );

function read(person: string): IKept | undefined {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Record<string, unknown> | null;
    if (kept?.['person'] !== person) return undefined;
    const { words, draft, shown, zoneLeft } = kept;
    return {
      words: Array.isArray(words) ? words.filter(isWords) : [],
      draft: typeof draft === 'string' ? draft : '',
      shown: Array.isArray(shown) ? shown.filter((pos) => typeof pos === 'number') : [],
      ...(typeof zoneLeft === 'string' ? { zoneLeft } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Every change starts from what is there now: another tab of the same person writes here too. */
export function openKept(person: string): IKeeper {
  let last = read(person) ?? NOTHING;
  /** The browser refused to keep it, so it lives as long as the page. */
  let refused = false;
  const now = () => (refused ? last : (last = read(person) ?? NOTHING));
  const write = (kept: IKept) => {
    last = kept;
    try {
      localStorage.setItem(KEY, JSON.stringify({ person, ...kept }));
    } catch {
      refused = true;
    }
  };
  write(last);
  return {
    read: now,
    change: (how) => write(how(now())),
    clear() {
      last = NOTHING;
      try {
        localStorage.removeItem(KEY);
      } catch {
        // Nothing was kept either.
      }
    },
  };
}
