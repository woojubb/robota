/** The short names a run has for memories and entries, kept with its turn so that they go on meaning the same. */
import type { IRefs } from '../person/feature';

type TKind = 'm' | 'e';
/** What a run has changed or put on a card so far, by short name. It is kept with the names of the run. */
const changedBy = new WeakMap<IRefs, Set<string>>();
export const changedIn = (refs: IRefs): Set<string> => changedBy.get(refs) ?? new Set();

export interface IKeptRefs extends IRefs {
  keep(): string;
}

/** As the model writes one, with or without the brackets it was told to put around a memory. */
const REF = /^\s*\[?([me])([1-9]\d{0,3})\]?\s*$/u;

export function createRefs(kept = '{}'): IKeptRefs {
  const before = JSON.parse(kept) as Partial<Record<TKind | 'changed', string[]>>;
  const ids: Record<TKind, string[]> = { m: [...(before.m ?? [])], e: [...(before.e ?? [])] };
  const changed = new Set(before.changed ?? []);
  const refs: IKeptRefs = {
    id(kind, ref) {
      const [, of, number] = (typeof ref === 'string' && REF.exec(ref)) || [];
      return of === kind ? ids[kind][Number(number) - 1] : undefined;
    },
    ref(kind, id) {
      const at = ids[kind].indexOf(id);
      return `${kind}${at >= 0 ? at + 1 : ids[kind].push(id)}`;
    },
    keep: () => JSON.stringify({ ...ids, ...(changed.size > 0 ? { changed: [...changed] } : {}) }),
  };
  changedBy.set(refs, changed);
  return refs;
}
