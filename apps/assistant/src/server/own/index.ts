/** What the assistant prepares by itself: the briefing, and looks that were asked for. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IOwn } from '../person/ports';

export function createOwn(_core: ICore, _ports: IPorts, _host: IHost) {
  const port: IOwn = { ended: () => undefined };
  const feature: IFeature = { name: 'own' };
  return { port, feature };
}
