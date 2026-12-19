/** What waits for the person before it happens, and that it happens once. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IActions } from '../person/ports';

export function createActions(core: ICore, _ports: IPorts, _host: IHost) {
  const port: IActions = {
    view: () => undefined,
    proposeLetter: () => core.newId(),
    proposeMany: () => core.newId(),
    waiting: () => 0,
  };
  const feature: IFeature = { name: 'actions' };
  return { port, feature };
}
