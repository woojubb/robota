/** A push message as the request that takes it to a browser's push service: Web Push on WebCrypto alone. */
import { base64Url } from '../sign-in/digests.js';
import {
  draw,
  drawPair,
  encryptPush,
  fromBase64Url,
  LONGEST_MESSAGE_BYTES,
  privateJwk,
  type IPair,
} from './encrypt.js';

/** A browser that takes notifications, as the Push API describes it. */
export interface IPushDevice {
  readonly endpoint: string;
  readonly keys: { readonly p256dh: string; readonly auth: string };
}

/** The pair browsers subscribe with, in URL-safe base64: the point of 65 bytes, the number of 32. */
export interface IPushKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

export interface IPushHow {
  /** How long a push service keeps the message for a browser that is not there. */
  readonly keptSeconds: number;
  readonly urgency: 'normal' | 'high';
  /** A later message with the same topic takes the place of one that still waits. */
  readonly topic?: string;
}

export interface IPushRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array<ArrayBuffer>;
}

const SIGNED_SECONDS = 12 * 3_600;
const encoder = new TextEncoder();

/** A subscription belongs to the pair it was made with, so a service makes one pair and keeps it. */
export async function createPushKeys(): Promise<IPushKeys> {
  const pair = await drawPair();
  return { publicKey: base64Url(pair.public), privateKey: base64Url(pair.private) };
}

export function browserKeysOf({ keys }: IPushDevice) {
  const p256dh = fromBase64Url(keys.p256dh, 65);
  const auth = fromBase64Url(keys.auth, 16);
  return p256dh?.[0] === 4 && auth ? { p256dh, auth } : undefined;
}

function pairOf({ publicKey, privateKey }: IPushKeys): IPair | undefined {
  const point = fromBase64Url(publicKey, 65);
  const secret = fromBase64Url(privateKey, 32);
  return point && secret ? { public: point, private: secret } : undefined;
}

/** Says to the push service who sends (RFC 8292): a token for that service alone, signed with the pair. */
async function signature(claims: object, pair: IPair): Promise<string> {
  const part = (value: unknown) => base64Url(encoder.encode(JSON.stringify(value)));
  const token = `${part({ typ: 'JWT', alg: 'ES256' })}.${part(claims)}`;
  const key = await crypto.subtle.importKey(
    'jwk',
    privateJwk(pair),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const how = { name: 'ECDSA', hash: 'SHA-256' };
  const signed = await crypto.subtle.sign(how, key, encoder.encode(token));
  return `vapid t=${token}.${base64Url(new Uint8Array(signed))}, k=${base64Url(pair.public)}`;
}

/**
 * Sends nothing: whether anything may go to that address is judged by whoever sends it. `message` reaches
 * the service worker as JSON. Throws for what is no key or no address, and for a message longer than push
 * services take.
 */
export async function buildPushRequest(
  input: IPushHow & {
    readonly device: IPushDevice;
    readonly message: object;
    readonly keys: IPushKeys;
    /** Who a push service may turn to: an https or mailto address. */
    readonly subject: string;
    readonly now?: number;
  },
): Promise<IPushRequest> {
  const { endpoint } = input.device;
  const browser = browserKeysOf(input.device);
  const pair = pairOf(input.keys);
  const words = encoder.encode(JSON.stringify(input.message));
  if (!URL.canParse(endpoint)) throw new Error('The push address is not an address');
  if (!browser || !pair) throw new Error('A push key is not a key');
  if (words.length > LONGEST_MESSAGE_BYTES) throw new Error('The push message is too long');
  const expires = Math.floor((input.now ?? Date.now()) / 1_000) + SIGNED_SECONDS;
  const claims = { aud: new URL(endpoint).origin, exp: expires, sub: input.subject };
  return {
    url: endpoint,
    headers: {
      authorization: await signature(claims, pair),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(input.keptSeconds),
      urgency: input.urgency,
      ...(input.topic === undefined ? {} : { topic: input.topic }),
    },
    body: await encryptPush(words, browser, await draw()),
  };
}
