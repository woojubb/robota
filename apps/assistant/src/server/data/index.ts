/** Everything of a person at once: the first page, the download, and leaving. */
import type { IRoutes, IStart, TRouteName } from '../../shared/contract';
import type { ICore } from '../person/core';
import { refuse, type IFeature, type IRouteInput } from '../person/feature';
import type { IHost, IPorts } from '../person/ports';
import { temporarySearch } from './temporary-search';
import { messagesLeft } from '../turns/amounts';

export function createData(
  core: ICore,
  ports: IPorts,
  host: IHost,
  features: () => readonly IFeature[],
) {
  /** The lists of the first page are what their own routes answer, so the two can never differ. */
  async function listed<K extends TRouteName>(
    name: K,
    input: IRouteInput<K>,
  ): Promise<IRoutes[K]['answer']> {
    for (const { routes } of features()) {
      const handler = routes?.[name];
      if (handler) return handler(input);
    }
    return refuse('unavailable');
  }

  async function start(session: string): Promise<IStart> {
    core.change(() => ports.profile.visited());
    // Read before the lists: what changes while they are read comes again with the first wait for changes.
    const { rev, ...lists } = core.revs();
    const asked = { params: [], body: {}, session };
    const [{ items, more }, { entries }, { memories }] = await Promise.all([
      listed('GET /thread', { ...asked, query: {} }),
      listed('GET /agenda', { ...asked, query: {} }),
      listed('GET /memories', { ...asked, query: {} }),
    ]);
    const turn = ports.turns.view();
    const next = ports.agenda.next();
    return {
      rev,
      items,
      more,
      ...(turn ? { turn } : {}),
      ...ports.previews.view(),
      ...(next ? { next } : {}),
      lists,
      messagesLeft: messagesLeft(core),
      person: host.person(),
      profile: ports.profile.get(),
      entries,
      memories,
      pushKey: host.pushKey,
      ...(host.temporarySearch ? { temporarySearch: true } : {}),
    };
  }

  const feature = {
    name: 'data',
    routes: {
      'GET /start': ({ session }) => start(session),
      'POST /temporary-search': temporarySearch(core, host),
      'GET /export': () => ({
        exportedAt: new Date(core.now()).toISOString(),
        ...Object.assign({}, ...features().map((part) => part.export?.() ?? {})),
      }),
    },
  } satisfies IFeature;
  return {
    feature,
    /** Nothing new is sent, what is under way has ended, and the platform holds no run of the person. */
    async leave(): Promise<boolean> {
      if (!(await ports.turns.close())) return false;
      const { stopping, more } = await host.platform.deleteEndUserRuns(host.endUser());
      return stopping === 0 && !more;
    },
  };
}
