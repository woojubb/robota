/** The conversation: one thread without an end, in the order things were said. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IThread } from '../person/ports';

export function createThread(core: ICore, _ports: IPorts, _host: IHost) {
  const port: IThread = {
    add: () => core.change((change) => change.rev),
    amend: () => undefined,
    item: () => undefined,
    remove: () => 0,
    hush: () => undefined,
    ofTurns: () => [],
    refresh: () => undefined,
    waiting: () => [],
    take: () => undefined,
    history: () => [],
    find: () => [],
  };
  const feature: IFeature = { name: 'thread' };
  return { port, feature };
}
