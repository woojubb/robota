/** How much one can still send: said before one runs into it. */
import { LIMITS, type IItem } from '../../shared/contract';
import type { IUnsent } from '../app/outbox';

const onTheirWay = (unsent: readonly IUnsent[]): number =>
  unsent.filter(({ state }) => state !== 'held').length;

/** Messages one can still send today: the server's count, less what is on its way there. */
export function leftToday(counted: number | undefined, unsent: readonly IUnsent[]): number {
  return Math.max(0, (counted ?? Infinity) - onTheirWay(unsent));
}

/** No answer took these words yet, and no more of them may wait. */
export function waitingFull(items: readonly IItem[], unsent: readonly IUnsent[]): boolean {
  const waiting = items.filter(({ who, turn }) => who === 'person' && !turn).length;
  return waiting + onTheirWay(unsent) >= LIMITS.waitingMessages;
}
