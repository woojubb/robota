/**
 * The shared outbound-network (egress) boundary.
 *
 * Every built-in, provider helper and node runtime that fetches a caller- or model-supplied URL goes
 * through {@link fetchWithEgressPolicy}. It owns, in one place:
 *
 * - DESTINATION safety: only `http:`/`https:`; literal and RESOLVED addresses are refused when they are
 *   loopback, private, link-local, multicast, unspecified or reserved — for IPv4, IPv6, and IPv4-mapped /
 *   IPv4-compatible / NAT64-embedded forms — plus the well-known cloud metadata hostnames. `URL`
 *   normalization is what collapses alternate encodings (`2130706433`, `0x7f.1`, `[::ffff:7f00:1]`)
 *   into one hostname on the LITERAL path; the RESOLVED path has no such normalizer, and an embedded
 *   IPv4 arrives from `dns.lookup` in the dotted spelling `inet_ntop` prints (`::ffff:127.0.0.1`), so
 *   the classifier accepts both spellings rather than trusting `URL` to have canonicalised anything.
 * - REDIRECTS: followed manually, every hop re-validated, and caller-supplied plus credential-bearing
 *   headers dropped on a cross-origin hop. A POST ({@link postWithEgressPolicy}) never follows one:
 *   its body can carry a credential — an authorization code, a client secret, a refresh token — and
 *   a redirect would hand it to a destination the caller never chose.
 * - RESOURCE policy: the caller's `AbortSignal` composed with an explicit deadline, and the response
 *   byte cap enforced WHILE STREAMING (and from `Content-Length` first), never after a whole-body
 *   allocation.
 * - ESCAPE HATCHES: `allowedHosts` (exact hostnames that may resolve privately) and
 *   `allowPrivateAddresses` (an explicit enterprise opt-out), both declared by the composition root.
 *
 * The default Node transport connects only to the validated address set through a request-owned
 * dispatcher. The original URL/Host/TLS name is preserved. A trusted injected fetch owns its own
 * socket policy; it is never an automatic fallback when the default pinned transport fails.
 *
 * Node-only (`node:dns`, `node:net`): exported from `@robota-sdk/agent-core/node`, never the browser barrel.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
// Bun replaces the bare specifier with a shim that ignores dispatcher; this subpath loads the pinned package.
import { Agent, fetch as pinnedFetch } from 'undici/index.js';

import { isPrivateAddress } from './ip-address.js';
import { requireTimerLimit } from './timer-limit.js';

export type TEgressLookup = (hostname: string) => Promise<readonly string[]>;

export interface IEgressPolicy {
  /** Exact lowercase hostnames that may be reached even when they resolve to a private address. */
  readonly allowedHosts?: readonly string[];
  /** Explicit enterprise opt-out from private/loopback/metadata blocking. Default `false`. */
  readonly allowPrivateAddresses?: boolean;
  /** Redirect hops followed before refusing. Default 5. */
  readonly maxRedirects?: number;
}

export interface IEgressFetchOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  /**
   * Deadline for the WHOLE exchange, redirects and body included: a whole number of milliseconds
   * from 1 to 2147483647. Default 30 000.
   */
  readonly timeoutMs?: number;
  /** Byte cap enforced on `Content-Length` and again while streaming. Default 5 000 000. */
  readonly maxResponseBytes?: number;
}

export interface IEgressDeps {
  /** Trusted owner/test carrier: this override owns connect-time policy and socket lifetime. */
  readonly fetch?: typeof globalThis.fetch;
  readonly lookup?: TEgressLookup;
}

export type TEgressRejectionReason =
  | 'unsupported_scheme'
  | 'private_destination'
  | 'metadata_host'
  | 'unresolvable'
  | 'redirect_limit'
  | 'redirect_without_location'
  | 'redirect_refused'
  | 'response_too_large';

export interface IEgressRejection {
  readonly reason: TEgressRejectionReason;
  readonly url: string;
  readonly message: string;
}

export type TEgressFetchResult =
  | {
      ok: true;
      status: number;
      statusText: string;
      headers: Headers;
      body: Uint8Array;
      finalUrl: string;
    }
  | { ok: false; rejection: IEgressRejection };

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESPONSE_BYTES = 5_000_000;
const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** The address classifier, re-exported so the egress boundary stays one import for callers. */
export { isPrivateAddress };

/** Hostnames that are metadata services or loopback by convention, whatever they resolve to. */
export const BLOCKED_HOSTNAMES: ReadonlySet<string> = new Set([
  'localhost',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
]);

const defaultLookup: TEgressLookup = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

/** Validate ONE destination URL against the policy. `undefined` means it may be reached. */
export async function rejectDestination(
  url: URL,
  policy: IEgressPolicy = {},
  lookup: TEgressLookup = defaultLookup,
): Promise<IEgressRejection | undefined> {
  const href = url.href;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      reason: 'unsupported_scheme',
      url: href,
      message: `Only http(s) URLs may be fetched.`,
    };
  }
  if (policy.allowPrivateAddresses === true) return undefined;
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (policy.allowedHosts?.includes(hostname)) return undefined;
  if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.localhost')) {
    return {
      reason: 'metadata_host',
      url: href,
      message: `Destination "${hostname}" is a loopback or cloud-metadata host and is not reachable from tools.`,
    };
  }
  const addresses = isIP(hostname) ? [hostname] : await resolve(hostname, lookup);
  if (addresses === undefined || addresses.length === 0) {
    return {
      reason: 'unresolvable',
      url: href,
      message: `Destination "${hostname}" did not resolve.`,
    };
  }
  const blocked = addresses.find(isPrivateAddress);
  if (blocked !== undefined) {
    return {
      reason: 'private_destination',
      url: href,
      message: `Destination "${hostname}" resolves to ${blocked}, a private, loopback or link-local address, and is not reachable from tools.`,
    };
  }
  return undefined;
}

async function resolve(
  hostname: string,
  lookup: TEgressLookup,
): Promise<readonly string[] | undefined> {
  try {
    return await lookup(hostname);
  } catch {
    // allow-fallback: an unresolvable host is a POLICY outcome ("unresolvable"), reported to the
    // caller as a rejection with its reason — not a hidden success.
    return undefined;
  }
}

export interface IEgressExchange {
  readonly response: Response;
  close(): Promise<void>;
}

/** The bounded resolver can finish later, but an aborted exchange never dispatches its result. */
async function lookupUnderSignal(
  hostname: string,
  lookup: TEgressLookup,
  signal: AbortSignal,
): Promise<readonly string[]> {
  signal.throwIfAborted();
  let aborted: (() => void) | undefined;
  try {
    return await Promise.race([
      lookup(hostname),
      new Promise<never>((_, reject) => {
        aborted = () => reject(signal.reason);
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
      }),
    ]);
  } finally {
    if (aborted) signal.removeEventListener('abort', aborted);
  }
}

/**
 * Open one manually redirected exchange without buffering its response. A streaming owner supplies
 * the lifetime/deadline signal and must close the exchange on completion, cancellation and failure.
 * No ambient dispatcher, second DNS resolution, URL rewrite or transport downgrade is selected.
 */
export async function openEgressExchange(
  url: URL,
  init: RequestInit,
  policy: IEgressPolicy,
  deps: IEgressDeps,
  signal: AbortSignal,
): Promise<IEgressExchange | IEgressRejection> {
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  let addresses: readonly string[] | undefined;
  const lookup: TEgressLookup = async (host) => {
    const resolved = await lookupUnderSignal(host, deps.lookup ?? defaultLookup, signal);
    if (resolved.length === 0 || resolved.some((address) => isIP(address) === 0))
      throw new Error('Invalid DNS answer');
    addresses = Object.freeze([...resolved]);
    return addresses;
  };
  const rejection = await rejectDestination(url, policy, lookup);
  signal.throwIfAborted();
  if (rejection) return rejection;
  if (deps.fetch) {
    const response = await deps.fetch(url.href, { ...init, signal, redirect: 'manual' });
    return {
      response,
      close: async () => {
        if (response.body && !response.body.locked)
          await response.body.cancel().catch(() => undefined);
      },
    };
  }
  // Explicit private/host allowlisting skips destination blocking, never the connection's one resolution.
  addresses ??= isIP(hostname) ? [hostname] : await resolve(hostname, lookup);
  signal.throwIfAborted();
  if (!addresses || addresses.length === 0)
    return {
      reason: 'unresolvable',
      url: url.href,
      message: 'Destination did not resolve to valid IP addresses.',
    };
  const pinned = addresses.map((address) => ({ address, family: isIP(address) }));
  const dispatcher = new Agent({
    connections: 1,
    pipelining: 0,
    connect: {
      lookup: (host, options, callback) => {
        if (host.toLowerCase() !== hostname || signal.aborted) {
          callback(new Error('Connection authority unavailable'), '', 4);
          return;
        }
        const family = typeof options === 'number' ? options : options.family;
        const candidates = pinned.filter((record) => !family || record.family === family);
        if (candidates.length === 0) {
          callback(new Error('No validated address family'), '', 4);
          return;
        }
        if (typeof options === 'object' && options.all) callback(null, candidates);
        else callback(null, candidates[0]!.address, candidates[0]!.family);
      },
    },
  });
  if (typeof dispatcher.dispatch !== 'function' || typeof dispatcher.destroy !== 'function')
    throw new Error('Pinned HTTP transport is unavailable in this runtime');
  try {
    const response = await pinnedFetch(url.href, {
      ...init,
      signal,
      redirect: 'manual',
      dispatcher,
    } as Parameters<typeof pinnedFetch>[1]);
    // undici implements the standard Response/Headers/body contract used below; DOM/Node type names differ.
    return {
      response: response as unknown as Response,
      close: async () => {
        await dispatcher.destroy();
      },
    };
  } catch (error) {
    await dispatcher.destroy();
    throw error;
  }
}

/** What ends an exchange: its deadline, or the caller's own signal. */
function exchangeSignal(options: IEgressFetchOptions): AbortSignal {
  const deadline = AbortSignal.timeout(
    requireTimerLimit('timeoutMs', options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
  );
  return options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
}

/**
 * Fetch `url` under the egress policy. Policy outcomes are RETURNED (`ok: false`); transport errors
 * (DNS failure at connect, refused connection, TLS, abort) are THROWN, as `fetch` throws them, so the
 * caller's own error classification keeps working. A `timeoutMs` no timer holds is thrown as a
 * `ConfigurationError`, before anything is looked up.
 */
export async function fetchWithEgressPolicy(
  url: string,
  options: IEgressFetchOptions = {},
  policy: IEgressPolicy = {},
  deps: IEgressDeps = {},
): Promise<TEgressFetchResult> {
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const maxRedirects = policy.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const signal = exchangeSignal(options);

  let current = new URL(url);
  let headers: Record<string, string> = { ...(options.headers ?? {}) };
  for (let hop = 0; ; hop += 1) {
    const exchange = await openEgressExchange(
      current,
      { headers, signal, redirect: 'manual' },
      policy,
      deps,
      signal,
    );
    if (!('response' in exchange)) return { ok: false, rejection: exchange };
    try {
      const response = exchange.response;
      if (!REDIRECT_STATUSES.has(response.status)) {
        return await readUnderCap(response, current.href, maxBytes, signal);
      }

      const location = response.headers.get('location');
      if (location === null) {
        return {
          ok: false,
          rejection: {
            reason: 'redirect_without_location',
            url: current.href,
            message: `HTTP ${response.status} without a Location header.`,
          },
        };
      }
      if (hop >= maxRedirects) {
        return {
          ok: false,
          rejection: {
            reason: 'redirect_limit',
            url: current.href,
            message: `More than ${maxRedirects} redirects.`,
          },
        };
      }
      const next = new URL(location, current);
      if (next.origin !== current.origin) headers = stripSensitiveHeaders(headers);
      current = next;
    } finally {
      await exchange.close();
    }
  }
}

export interface IEgressPostOptions extends IEgressFetchOptions {
  /** Sent as-is; a `URLSearchParams` or JSON string, never a stream, so it is never re-sent. */
  readonly body: string | URLSearchParams;
}

/**
 * POST `url` under the egress policy. The destination is validated as for a GET, but a redirect is
 * REFUSED (`redirect_refused`), never followed: the body is the caller's to send to this URL alone.
 */
export async function postWithEgressPolicy(
  url: string,
  options: IEgressPostOptions,
  policy: IEgressPolicy = {},
  deps: IEgressDeps = {},
): Promise<TEgressFetchResult> {
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  const signal = exchangeSignal(options);
  const target = new URL(url);
  const exchange = await openEgressExchange(
    target,
    {
      method: 'POST',
      headers: { ...(options.headers ?? {}) },
      body: options.body,
      signal,
      redirect: 'manual',
    },
    policy,
    deps,
    signal,
  );
  if (!('response' in exchange)) return { ok: false, rejection: exchange };
  try {
    const response = exchange.response;
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        rejection: {
          reason: 'redirect_refused',
          url: target.href,
          message: `HTTP ${response.status}: a POST is never redirected.`,
        },
      };
    }
    return await readUnderCap(response, target.href, maxBytes, signal);
  } finally {
    await exchange.close();
  }
}

/** On a cross-origin hop nothing the caller supplied travels on — only the identifying User-Agent. */
function stripSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === 'user-agent') kept[name] = value;
  }
  return kept;
}

async function readUnderCap(
  response: Response,
  finalUrl: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<TEgressFetchResult> {
  const tooLarge = (seen: number): TEgressFetchResult => ({
    ok: false,
    rejection: {
      reason: 'response_too_large',
      url: finalUrl,
      message: `Response exceeds ${maxBytes} bytes (${seen} seen).`,
    },
  });
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel();
    return tooLarge(declared);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  if (!response.body && typeof response.arrayBuffer === 'function') {
    // A carrier with no readable stream (a body-less Response, or a non-streaming fetch
    // implementation) can only be read whole; the cap is then checked on what it handed over.
    const whole = new Uint8Array(await response.arrayBuffer());
    if (whole.byteLength > maxBytes) return tooLarge(whole.byteLength);
    chunks.push(whole);
    total = whole.byteLength;
  } else if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return tooLarge(total);
      }
      chunks.push(value);
    }
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return {
    ok: true,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    body,
    finalUrl,
  };
}
