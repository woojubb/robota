/** The short names a run has for memories and entries, kept with its turn so that they go on meaning the same. */
import type { IRefs } from '../person/feature';

type TKind = 'm' | 'e';
export interface IKeptRefs extends IRefs {
  keep(): string;
}

/** As the model writes one, with or without the brackets it was told to put around a memory. */
const REF = /^\s*\[?([me])([1-9]\d{0,3})\]?\s*$/u;

export function createRefs(kept = '{}'): IKeptRefs {
  const before = JSON.parse(kept) as Partial<Record<TKind, string[]>>;
  const ids: Record<TKind, string[]> = { m: [...(before.m ?? [])], e: [...(before.e ?? [])] };
  return {
    id(kind, ref) {
      const [, of, number] = (typeof ref === 'string' && REF.exec(ref)) || [];
      return of === kind ? ids[kind][Number(number) - 1] : undefined;
    },
    ref(kind, id) {
      const at = ids[kind].indexOf(id);
      return `${kind}${at >= 0 ? at + 1 : ids[kind].push(id)}`;
    },
    keep: () => JSON.stringify(ids),
  };
}
