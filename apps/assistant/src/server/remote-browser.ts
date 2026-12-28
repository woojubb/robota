import { remoteAddress, viewerUrl } from '../shared/remote-browser';

export interface IRemoteBrowser {
  acquire(hostname: string): Promise<string>;
  view(id: string, url: URL): Promise<string>;
  close(id: string): Promise<void>;
}

type TBinding = Pick<BrowserRun, 'acquire' | 'getLiveView' | 'closeSession' | 'getSession'> & {
  devtools: Pick<BrowserRun['devtools'], 'newTarget'>;
};

function unavailable(): never {
  throw new Error('Remote browser unavailable');
}

/** The only live browser belongs to the person. No model port, local cookies, recording or CDP proxy. */
export function remoteBrowser(binding: TBinding | undefined): IRemoteBrowser | undefined {
  if (!binding) return;
  return {
    async acquire(hostname) {
      try {
        if (remoteAddress('https://' + hostname + '/')?.hostname !== hostname) return unavailable();
        const { sessionId } = await binding.acquire({
          guardrails: { allowedDomains: [hostname] },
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
      try {
        if (!remoteAddress(url.href)) return unavailable();
        const page = await binding.devtools.newTarget(id, url.href);
        if (!page?.id || page.type !== 'page') return unavailable();
        const link = await binding.getLiveView(id, {
          targetId: page.id,
          mode: 'tab',
          expiresInMs: 60_000,
        });
        if (link.options?.mode !== 'tab' || link.options.guardrails) return unavailable();
        return viewerUrl(link.devtoolsFrontendUrl, id, page.id) ?? unavailable();
      } catch {
        return unavailable();
      }
    },
    async close(id) {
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
