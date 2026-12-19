/** What the person may still ask of this day. */
import { LIMITS } from '../../shared/contract';
import type { ICore } from '../person/core';

/** The model's amount of the day is gone. What was accepted before that is still answered. */
export const isUsedUp = (core: ICore): boolean => core.today('units') >= LIMITS.unitsPerDay;

export const messagesLeft = (core: ICore): number =>
  isUsedUp(core) ? 0 : Math.max(0, LIMITS.messagesPerDay - core.today('messages'));
