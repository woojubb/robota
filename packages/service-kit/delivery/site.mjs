// Asking a live site over http, also one whose name is only a moment old.
import { resolve4, resolveNs, Resolver } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';

const REQUEST_TIMEOUT_MS = 30_000;
const DNS_TIMEOUT_MS = 5_000;
/** Statuses whose answer has no body. */
const EMPTY = [204, 205, 304];

/** The addresses of the servers that answer for the zone a name is in. */
async function serversOf(host) {
  for (let zone = host; zone.includes('.'); zone = zone.slice(zone.indexOf('.') + 1)) {
    const names = await resolveNs(zone).catch(() => []);
    const found = await Promise.all(names.map((name) => resolve4(name).catch(() => [])));
    if (found.flat().length > 0) return found.flat();
  }
  throw new Error(`nobody answers for ${host}`);
}

/** In the shape of `dns.lookup`, but asking the zone's own servers, which remember nothing from before. */
export function lookUpAtZone(host, options, done) {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
  serversOf(host)
    .then((servers) => {
      resolver.setServers(servers);
      return resolver.resolve4(host);
    })
    .then((found) =>
      options.all
        ? done(
            null,
            found.map((address) => ({ address, family: 4 })),
          )
        : done(null, found[0], 4),
    )
    .catch(done);
}

function requestWith(lookup, url, { method = 'GET', headers = {}, body, signal }) {
  const { request } = new URL(url).protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const sent = request(url, { method, headers, signal, lookup }, (answer) => {
      const chunks = [];
      answer.on('data', (chunk) => chunks.push(chunk));
      answer.on('error', reject);
      answer.on('end', () => {
        const received = new Headers();
        for (let at = 0; at < answer.rawHeaders.length; at += 2)
          received.append(answer.rawHeaders[at], answer.rawHeaders[at + 1]);
        resolve(
          new Response(EMPTY.includes(answer.statusCode) ? null : Buffer.concat(chunks), {
            status: answer.statusCode,
            headers: received,
          }),
        );
      });
    });
    sent.on('error', reject);
    sent.end(body);
  });
}

/**
 * `fetch`, for a name that may have been made just now. One that was looked up too early stays unknown to
 * this computer for up to half an hour, so then the servers of its zone are asked. Redirects are not
 * followed on that way.
 */
export async function fetchSite(url, init = {}, lookup = lookUpAtZone) {
  const asked = { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init };
  try {
    return await fetch(url, asked);
  } catch (error) {
    if (error?.cause?.code !== 'ENOTFOUND') throw error;
    return requestWith(lookup, url, asked);
  }
}

/** Asks the live site, which may answer an error for a moment while its data object adopts a delivery. */
export async function askSite(site, path, init, lookup) {
  try {
    const response = await fetchSite(site + path, init, lookup);
    return { status: response.status, body: await response.json() };
  } catch {
    // No answer, or one that is not the service's own: the same as an error for a moment.
    return { status: 503, body: {} };
  }
}
