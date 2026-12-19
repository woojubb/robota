/** Answers what the person says: at most one run at a time for them, one for the assistant itself. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, ITurns } from '../person/ports';

export function createTurns(_core: ICore, _ports: IPorts, _host: IHost) {
  const port: ITurns = {
    kick: () => undefined,
    view: () => undefined,
    startOwn: () => false,
    close: () => Promise.resolve(),
  };
  const feature: IFeature = { name: 'turns' };
  return { port, feature };
}
