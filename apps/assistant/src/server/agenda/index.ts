/** What is to come: entries, the moments they speak, and what the person answered. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IAgenda } from '../person/ports';

export function createAgenda(_core: ICore, _ports: IPorts, _host: IHost) {
  const port: IAgenda = {
    view: () => undefined,
    card: () => undefined,
    open: () => [],
    between: () => [],
    next: () => undefined,
    briefing: () => ({ on: false, at: '08:00' }),
    setBriefing: () => undefined,
    zoneChanged: () => undefined,
    toPrepare: () => [],
    prepareAt: () => undefined,
    preparing: () => undefined,
    prepared: () => undefined,
    applyMany: ({ ids }) => ({ done: [], left: ids }),
  };
  const feature: IFeature = { name: 'agenda' };
  return { port, feature };
}
