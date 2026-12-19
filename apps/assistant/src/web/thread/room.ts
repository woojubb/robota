/** How much one can still send: said before one runs into it. */
import { LIMITS, type IItem } from '../../shared/contract';
import type { IUnsent } from '../app/outbox';
import { isToday } from './line';

/** Messages one can still send today, as far as the loaded conversation tells. */
export function leftToday(
  items: readonly IItem[],
  unsent: readonly IUnsent[],
  now: number,
): number {
  const said = items.filter(({ who, at }) => who === 'person' && isToday(at, now));
  const going = unsent.filter(({ state, at }) => state !== 'held' && isToday(at, now));
  return Math.max(0, LIMITS.messagesPerDay - said.length - going.length);
}

/** No answer took these words yet, and no more of them may wait. */
export function waitingFull(items: readonly IItem[], unsent: readonly IUnsent[]): boolean {
  const waiting = items.filter(({ who, turn }) => who === 'person' && !turn);
  const going = unsent.filter(({ state }) => state !== 'held');
  return waiting.length + going.length >= LIMITS.waitingMessages;
}
