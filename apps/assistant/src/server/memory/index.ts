/** What the assistant remembers of the person; all of it can be seen, corrected and deleted. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IMemory } from '../person/ports';

export function createMemory(_core: ICore, _ports: IPorts, _host: IHost) {
  const port: IMemory = {
    forRun: () => [],
    named: () => [],
    views: () => [],
    names: () => [],
    link: () => undefined,
    applyMany: ({ ids }) => ({ done: [], left: ids }),
  };
  const feature: IFeature = { name: 'memory' };
  return { port, feature };
}
