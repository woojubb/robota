/** Reaches the person when they are not looking: a notification, and a mail when none was seen. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts, IDelivery } from '../person/ports';

export function createDelivery(_core: ICore, _ports: IPorts, _host: IHost) {
  const port: IDelivery = {
    announce: () => undefined,
    looking: () => undefined,
    isLooking: () => false,
    devices: () => 0,
    sessionEnded: () => undefined,
  };
  const feature: IFeature = { name: 'delivery' };
  return { port, feature };
}
