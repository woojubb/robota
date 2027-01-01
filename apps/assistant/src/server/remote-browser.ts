import type { IBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';

import type { IReadingDetails } from '../shared/requested-site';
import { remotePage } from './remote-page';
import type { TMove, TObservation, TProgress } from './remote-navigation';
import { remoteAddress, viewerUrl, type TReadingSelection } from '../shared/remote-browser';

export interface IRemoteBrowser {
  acquire(page: URL, network: 'origin' | 'web'): Promise<string>;
  view(id: string, url: URL): Promise<string>;
  fillReadingDate?(
    id: string,
    date: string,
    current: () => Promise<boolean>,
    active: () => boolean,
    details?: IReadingDetails,
  ): Promise<TReadingSelection>;
  snapshot(id: string): Promise<IBrowserCapture>;
  observe?(id: string): Promise<TObservation>;
  advance?(
    id: string,
    capture: IBrowserCapture,
    move: TMove,
    current: () => Promise<boolean>,
    active: () => boolean,
  ): Promise<TProgress>;
  click(
    id: string,
    capture: IBrowserCapture,
    point: { x: number; y: number },
    current: () => Promise<boolean>,
    active: () => boolean,
  ): Promise<boolean>;
  close(id: string): Promise<void>;
}

type TBinding = Pick<
  BrowserRun,
  'connectSession' | 'acquire' | 'getLiveView' | 'closeSession' | 'getSession'
> & {
  devtools: Pick<BrowserRun['devtools'], 'newTarget'>;
};

function unavailable(): never {
  throw new Error('Remote browser unavailable');
}

/** Neither the model nor the page receives the browser binding or a general command endpoint. */
export function remoteBrowser(binding: TBinding | undefined): IRemoteBrowser | undefined {
  if (!binding) return;
  const opening = new Set<string>();
  const tabs = new Map<string, ReturnType<typeof remotePage>>();
  return {
    async acquire(page, network) {
      try {
        const url = remoteAddress(page.href) ?? unavailable();
        const { sessionId } = await binding.acquire({
          // An empty allowlist blocks even the initial request. Omit it for ordinary browsing.
          ...(network === 'web' ? {} : { guardrails: { allowedDomains: [url.hostname] } }),
          keepAlive: 30_000,
          recording: false,
        });
        if (typeof sessionId !== 'string' || !/^[a-z0-9_-]{1,192}$/iu.test(sessionId))
          return unavailable();
        return sessionId;
      } catch {
        return unavailable();
      }
    },
    async view(id, url) {
      if (opening.has(id) || tabs.has(id)) return unavailable();
      opening.add(id);
      try {
        const address = remoteAddress(url.href) ?? unavailable();
        const page = await binding.devtools.newTarget(id, address.href);
        if (!page?.id || page.type !== 'page') return unavailable();
        const link = await binding.getLiveView(id, {
          targetId: page.id,
          mode: 'tab',
          expiresInMs: 60_000,
        });
        if (link.options?.mode !== 'tab' || link.options.guardrails) return unavailable();
        const urlForPerson = viewerUrl(link.devtoolsFrontendUrl, id, page.id) ?? unavailable();
        if (!opening.has(id)) return unavailable();
        tabs.set(id, remotePage(binding, id, page.id, address));
        return urlForPerson;
      } catch {
        return unavailable();
      } finally {
        opening.delete(id);
      }
    },
    async fillReadingDate(id, date, current, active, details) {
      return tabs.get(id)?.fillReadingDate(date, current, active, details) ?? 'manual';
    },
    async snapshot(id) {
      return (tabs.get(id) ?? unavailable()).snapshot();
    },
    async observe(id) {
      return (tabs.get(id) ?? unavailable()).observe();
    },
    async advance(id, capture, move, current, active) {
      return (tabs.get(id) ?? unavailable()).advance(capture, move, current, active);
    },
    async click(id, capture, point, current, active) {
      return (tabs.get(id) ?? unavailable()).click(capture, point, current, active);
    },
    async close(id) {
      opening.delete(id);
      tabs.get(id)?.close();
      tabs.delete(id);
      try {
        const result = await binding.closeSession(id).catch(() => undefined);
        if (result?.status === 'closed') return;
        const session = await binding.getSession(id);
        if (session === null || (session.sessionId === id && session.endTime)) return;
      } catch {
        return unavailable();
      }
      return unavailable();
    },
  };
}
