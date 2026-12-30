/** Only the executor can present a checked document. Never pass its credential or headers to Chromium. */
export const BROWSER_HOST = 'browser-render.internal';

export async function toBrowser(
  request: Request,
  tokens: readonly string[],
  managed?: (request: Request) => Promise<Response>,
  test?: (request: Request) => Promise<Response>,
): Promise<Response> {
  const render = request.url === `http://${BROWSER_HOST}/test/render` ? test
    : request.url === `http://${BROWSER_HOST}/render` ? managed : undefined;
  if (
    !render ||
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
  const result = await render(checked);
  if (result.status !== 200) {
    await result.body?.cancel();
    return new Response(null, { status: 502 });
  }
  return new Response(result.body, {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}
