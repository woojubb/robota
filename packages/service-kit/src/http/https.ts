/** Everything is served over https only: plain http is sent there, and an https answer says to stay. */

export const HSTS = 'max-age=31536000';

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** Whether a request came in the clear to a host that is not this machine. */
export function isInsecure(url: URL): boolean {
  return url.protocol !== 'https:' && !isLoopbackHost(url.hostname);
}

/** The answer to a request made over http: a redirect for a read, a refusal for anything else. */
export function insecureResponse(request: Request): Response | undefined {
  const url = new URL(request.url);
  if (!isInsecure(url)) return undefined;
  if (request.method === 'GET' || request.method === 'HEAD') {
    url.protocol = 'https:';
    url.port = '';
    return new Response(null, {
      status: 301,
      headers: { location: url.toString(), 'cache-control': 'no-store' },
    });
  }
  return new Response('This service answers over https only.', {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Adds the header that makes a browser keep to https, to every answer given over it. */
export function withHsts(response: Response, url: URL): Response {
  if (url.protocol !== 'https:') return response;
  const headers = new Headers(response.headers);
  headers.set('strict-transport-security', HSTS);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
