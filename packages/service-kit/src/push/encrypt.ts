/** The body of a push message that only the browser it is for can open: RFC 8291 on the encoding of RFC 8188. */
import { base64Url } from '../sign-in/digests.js';

export interface IBrowserKeys {
  /** The browser's public key, an uncompressed point of P-256. */
  p256dh: Uint8Array;
  /** The secret the browser made with it. */
  auth: Uint8Array;
}

/** A key pair of P-256: the number, and the uncompressed point. */
export interface IPair {
  private: Uint8Array;
  public: Uint8Array;
}

/** What is drawn anew for every message. */
export interface IDrawn {
  salt: Uint8Array;
  sender: IPair;
}

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const RECORD_SIZE = 4_096;
const SALT_BYTES = 16;
const POINT_BYTES = 65;
const TAG_BYTES = 16;
/** Closes the last record. */
const LAST = 2;

/** What fits: a push service takes a body of one record's size. */
export const LONGEST_MESSAGE_BYTES =
  RECORD_SIZE - (SALT_BYTES + 4 + 1 + POINT_BYTES) - TAG_BYTES - 1;

const encoder = new TextEncoder();

/** `undefined` when it is not URL-safe base64 of so many bytes. */
export function fromBase64Url(text: unknown, length: number): Uint8Array | undefined {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/u.test(text)) return undefined;
  try {
    const binary = atob(text.replace(/-/gu, '+').replace(/_/gu, '/'));
    return binary.length === length
      ? Uint8Array.from(binary, (char) => char.charCodeAt(0))
      : undefined;
  } catch {
    return undefined;
  }
}

function joined(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/** A private key of P-256 as WebCrypto takes it: only with the public point beside it. */
export function privateJwk(pair: IPair): JsonWebKey {
  return {
    kty: 'EC',
    crv: 'P-256',
    d: base64Url(pair.private),
    x: base64Url(pair.public.subarray(1, 33)),
    y: base64Url(pair.public.subarray(33)),
  };
}

async function derived(
  salt: Uint8Array,
  secret: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', joined(secret), 'HKDF', false, ['deriveBits']);
  const how = { name: 'HKDF', hash: 'SHA-256', salt: joined(salt), info: joined(info) };
  return new Uint8Array(await crypto.subtle.deriveBits(how, key, length * 8));
}

async function agreed(drawn: IPair, browser: Uint8Array): Promise<Uint8Array> {
  const mine = await crypto.subtle.importKey('jwk', privateJwk(drawn), CURVE, false, [
    'deriveBits',
  ]);
  const theirs = await crypto.subtle.importKey('raw', joined(browser), CURVE, false, []);
  const how = { name: 'ECDH', public: theirs };
  return new Uint8Array(await crypto.subtle.deriveBits(how, mine, 256));
}

export async function drawPair(): Promise<IPair> {
  const pair = (await crypto.subtle.generateKey(CURVE, true, ['deriveBits'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  const point = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
  const secret = fromBase64Url(jwk.d, 32);
  if (!secret) throw new Error('no private key came out');
  return { private: secret, public: new Uint8Array(point) };
}

export async function draw(): Promise<IDrawn> {
  return {
    salt: crypto.getRandomValues(new Uint8Array(SALT_BYTES)),
    sender: await drawPair(),
  };
}

export async function encryptPush(
  words: Uint8Array,
  browser: IBrowserKeys,
  { salt, sender }: IDrawn,
): Promise<Uint8Array<ArrayBuffer>> {
  const secret = await derived(
    browser.auth,
    await agreed(sender, browser.p256dh),
    joined(encoder.encode('WebPush: info\0'), browser.p256dh, sender.public),
    32,
  );
  const [content, nonce] = await Promise.all([
    derived(salt, secret, encoder.encode('Content-Encoding: aes128gcm\0'), 16),
    derived(salt, secret, encoder.encode('Content-Encoding: nonce\0'), 12),
  ]);
  const key = await crypto.subtle.importKey('raw', content, 'AES-GCM', false, ['encrypt']);
  const closed = joined(words, Uint8Array.of(LAST));
  const record = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, closed);
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_SIZE);
  return joined(
    salt,
    size,
    Uint8Array.of(sender.public.length),
    sender.public,
    new Uint8Array(record),
  );
}
