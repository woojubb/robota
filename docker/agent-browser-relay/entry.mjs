/** Optional tunnel entry for a private HTTP service. The relay separately verifies the bearer. */
export default {
  async fetch(request, env) {
    const deny = (status) =>
      new Response(null, { status, headers: { 'cache-control': 'no-store' } });
    const url = new URL(request.url);
    const auth = request.headers.get('authorization') ?? '';
    if (
      request.method !== 'POST' ||
      url.protocol !== 'https:' ||
      url.pathname !== '/render' ||
      url.search ||
      !/^Bearer [a-zA-Z0-9_-]{43}$/u.test(auth) ||
      request.headers.get('content-type') !== 'application/json'
    ) return deny(403);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(auth));
    const identity = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
    if (identity !== env.RELAY_DIGEST) return deny(403);
    if (Number(request.headers.get('content-length')) > 12 * 1024 * 1024) return deny(413);
    try {
      const response = await env.RELAY.fetch('http://relay:8080/render', {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json' },
        body: request.body,
        redirect: 'manual',
        signal: request.signal,
      });
      if (response.status !== 200 || response.headers.get('content-type') !== 'application/json') {
        await response.body?.cancel();
        return deny(502);
      }
      return new Response(response.body, {
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    } catch {
      return deny(502);
    }
  },
};
