/** Everything of a person at once: the first page, the download, and leaving. */
import type { ICore } from '../person/core';
import type { IFeature } from '../person/feature';
import type { IHost, IPorts } from '../person/ports';

export function createData(
  _core: ICore,
  ports: IPorts,
  _host: IHost,
  features: () => readonly IFeature[],
) {
  const feature: IFeature = {
    name: 'data',
    routes: {
      'GET /export': () =>
        Object.assign({}, ...features().map((part) => part.export?.() ?? {})) as unknown,
    },
  };
  return {
    feature,
    async leave(): Promise<boolean> {
      await ports.turns.close();
      return true;
    },
  };
}
