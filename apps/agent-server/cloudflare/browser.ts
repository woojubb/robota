import { BROWSER_SCOPE, MANAGED_RENDER, TEST_RENDER } from '../src/browser-protocol.js';

type TRenderer = (request: Request, scope: string) => Promise<Response>;

/** Only the executor can present a checked document. Never pass its credential or headers to Chromium. */
export async function toBrowser(
  request: Request,
  tokens: readonly string[],
  managed?: TRenderer,
  test?: TRenderer,
): Promise<Response> {
  const render = request.url === TEST_RENDER ? test : request.url === MANAGED_RENDER ? managed : undefined;
  const scope = request.headers.get(BROWSER_SCOPE);
  if (
    !render ||
    !scope || !/^[0-9a-f]{64}$/u.test(scope) ||
    request.method !== 'POST' ||
    request.headers.get('content-type') !== 'application/json' ||
    !tokens.some((token) => token && request.headers.get('authorization') === `Bearer ${token}`)
  )
    return new Response(null, { status: 403 });
  if (request.signal.aborted) return new Response(null, { status: 408 });
  const checked = new Request('http://renderer.internal/render', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: request.body,
    signal: request.signal,
    redirect: 'manual',
    duplex: 'half',
  } as RequestInit);
  const result = await render(checked, scope);
  if (result.status !== 200) {
    await result.body?.cancel();
    return new Response(null, { status: 502 });
  }
  return new Response(result.body, {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
