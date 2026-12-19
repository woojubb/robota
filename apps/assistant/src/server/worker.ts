/** The fetch handler: pages and `/api/*`, and the clock that looks after the objects' alarms. */
import { insecureResponse, withHsts } from '@robota-sdk/service-kit';

import type { IEnv } from './env';

export { Directory } from './directory';
export { Person } from './person/object';

async function handle(request: Request, env: IEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/'))
    return Response.json(
      { error: { code: 'unavailable', message: 'unavailable' } },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  return env.ASSETS.fetch(request);
}

export default {
  async fetch(request, env) {
    const insecure = insecureResponse(request);
    if (insecure) return insecure;
    return withHsts(await handle(request, env), new URL(request.url));
  },
} satisfies ExportedHandler<IEnv>;
