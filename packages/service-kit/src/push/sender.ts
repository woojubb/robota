/** Sends notifications to browsers through the push service each of them chose: Web Push on WebCrypto alone. */
import { base64Url } from '../sign-in/digests.js';
import { draw, encryptPush, fromBase64Url, LONGEST_MESSAGE_BYTES, privateJwk } from './encrypt.js';

/** A browser that takes notifications, as the Push API describes it. */
export interface IPushDevice {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Reaches the service worker as JSON. */
export interface IPushWords {
  title: string;
  body: string;
  /** What it is about: a later message with the same number takes the place of this one. */
  pos: number;
}

/**
 * `taken`: the push service has it, which does not say that anybody saw it. `gone`: the browser gave the
 * subscription up. `later`: it may be tried again. `refused`: trying again changes nothing.
 */
export type TPushSaid = 'taken' | 'gone' | 'later' | 'refused';

export interface IPushSender {
  send(device: IPushDevice, message: IPushWords): Promise<TPushSaid>;
}

/** How long a push service keeps a message for a browser that is not there. */
const KEPT_SECONDS = 3_600;
const SIGNED_SECONDS = 12 * 3_600;
const ANSWER_MS = 5_000;
const LONGEST_ENDPOINT = 1_000;
/** Names that lead nowhere public. */
const PRIVATE_ENDINGS = new Set(
  'localhost local localdomain internal intranet private corp home lan arpa test invalid onion'.split(
    ' ',
  ),
);
const encoder = new TextEncoder();

/** The address when it is https at a public host name, on the usual port and without anything secret in it. */
function publicAddress(endpoint: unknown): URL | undefined {
  if (typeof endpoint !== 'string' || endpoint.length > LONGEST_ENDPOINT) return undefined;
  if (!URL.canParse(endpoint)) return undefined;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return undefined;
  const ending = /^(?:[a-z0-9_-]+\.)+([a-z][a-z0-9-]*)$/u.exec(url.hostname)?.[1];
  return ending && !PRIVATE_ENDINGS.has(ending) ? url : undefined;
}

function keysOf(device: IPushDevice) {
  const p256dh = fromBase64Url(device.keys.p256dh, 65);
  const auth = fromBase64Url(device.keys.auth, 16);
  return p256dh?.[0] === 4 && auth ? { p256dh, auth } : undefined;
}

/** Whether notifications can be sent there: what a service checks before it keeps a subscription. */
export function isPushDevice(device: IPushDevice): boolean {
  return publicAddress(device.endpoint) !== undefined && keysOf(device) !== undefined;
}

function meaningOf(status: number): TPushSaid {
  if (status >= 200 && status < 300) return 'taken';
  if (status === 404 || status === 410) return 'gone';
  return status === 429 || status >= 500 ? 'later' : 'refused';
}

export function createPushSender(options: {
  /** URL-safe base64 of the key pair browsers subscribe with: the point of 65 bytes, the number of 32. */
  publicKey: string;
  privateKey: string;
  /** Who a push service may turn to: an https or mailto address. */
  subject: string;
  fetch?: typeof fetch;
  now?: () => number;
}): IPushSender {
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? (() => Date.now());
  const point = fromBase64Url(options.publicKey, 65);
  const secret = fromBase64Url(options.privateKey, 32);

  /** Says to the push service who sends (RFC 8292): a token for that service alone, signed with the key pair. */
  async function signature(url: URL, pair: { point: Uint8Array; secret: Uint8Array }) {
    const part = (value: unknown) => base64Url(encoder.encode(JSON.stringify(value)));
    const expires = Math.floor(now() / 1_000) + SIGNED_SECONDS;
    const claims = { aud: url.origin, exp: expires, sub: options.subject };
    const token = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
    const key = await crypto.subtle.importKey(
      'jwk',
      privateJwk(pair.secret, pair.point),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    const how = { name: 'ECDSA', hash: 'SHA-256' };
    const signed = await crypto.subtle.sign(how, key, encoder.encode(token));
    return `vapid t=${token}.${base64Url(new Uint8Array(signed))}, k=${options.publicKey}`;
  }

  async function post(url: URL, init: RequestInit): Promise<TPushSaid> {
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silence = new Promise<TPushSaid>((resolve) => {
      timer = setTimeout(() => {
        resolve('later');
        stop.abort();
      }, ANSWER_MS);
    });
    const said = doFetch(url, { ...init, signal: stop.signal }).then(
      (response) => {
        // What it says is of no use, and an unread body would hold the connection.
        void response.body?.cancel().catch(() => undefined);
        return meaningOf(response.status);
      },
      (): TPushSaid => 'later',
    );
    try {
      return await Promise.race([said, silence]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  return {
    async send(device, message) {
      const url = publicAddress(device.endpoint);
      const keys = keysOf(device);
      const words = encoder.encode(
        JSON.stringify({ title: message.title, body: message.body, pos: message.pos }),
      );
      if (!url || !keys || !point || !secret || words.length > LONGEST_MESSAGE_BYTES)
        return 'refused';
      let request: RequestInit;
      try {
        request = {
          method: 'POST',
          redirect: 'manual',
          headers: {
            authorization: await signature(url, { point, secret }),
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: String(KEPT_SECONDS),
            topic: `pos-${message.pos}`,
            urgency: 'high',
          },
          body: await encryptPush(words, keys, await draw()),
        };
      } catch {
        // Keys that are no keys: neither the browser's nor ours get better by trying again.
        return 'refused';
      }
      return post(url, request);
    },
  };
}
