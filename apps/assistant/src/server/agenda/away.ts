/** From when on somebody who does not come gets no more briefings. Nothing else stops. */
import { LIMITS } from '../../shared/contract';
import type { IPorts } from '../person/ports';

const DAY_MS = 86_400_000;

export function awayFrom(ports: IPorts): number {
  return ports.profile.lastVisit() + LIMITS.awayDays * DAY_MS;
}
