/**
 * The visitor service used to live on this hostname. Links to its agents, the script on other people's websites
 * and the pictures in previews of its pages were given out with it, and owners kept the addresses of the agents
 * they look after, so all of these lead to where it lives now.
 */
const GIVEN_OUT = /^\/(?:a\/|app\/agents\/|embed(?:\.js$|\/)|og-(?:en|ko)\.png$)/u;

export function visitorLink(url: URL, visitorDesk: string): Response | undefined {
  if (!GIVEN_OUT.test(url.pathname)) return undefined;
  const location = new URL(visitorDesk);
  location.pathname = url.pathname;
  location.search = url.search;
  return new Response(null, {
    status: 301,
    headers: { location: location.href, 'cache-control': 'public, max-age=86400' },
  });
}
