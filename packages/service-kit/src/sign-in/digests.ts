/** Codes, ids and tokens of signing in, and their digests: the secrets are made here and only digests leave. */

const encoder = new TextEncoder();

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '');
}

/** An unguessable identifier (128 bits) made of URL-safe characters. */
export function randomId(bytes = 16): string {
  return base64Url(randomBytes(bytes));
}

/** Six digits, each equally likely: values that would skew the remainder are drawn again. */
export function randomCode(): string {
  const range = 1_000_000;
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % range);
  for (;;) {
    const value = new DataView(randomBytes(4).buffer).getUint32(0);
    if (value < limit) return String(value % range).padStart(6, '0');
  }
}

async function macOf(secret: string, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

async function hmac(secret: string, message: string): Promise<string> {
  const mac = await macOf(secret, message);
  return [...mac].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * What proves that the service itself said `text`, short enough for a link. `purpose` keeps what was signed
 * for one thing from being taken for another.
 */
export async function signature(secret: string, purpose: string, text: string): Promise<string> {
  return base64Url(await macOf(secret, `${purpose}\n${text}`));
}

/** The digest of a code, bound to the address it was sent to. */
export function hashCode(secret: string, email: string, code: string): Promise<string> {
  return hmac(secret, `code\n${email}\n${code}`);
}

/** What an address is counted under where the address itself is not kept: a keyed digest. */
export function addressDigest(secret: string, email: string): Promise<string> {
  return hmac(secret, `address\n${email}`);
}

/** What a request for a code is kept as: the code belongs to it, and it is only ever shown to the page. */
export function requestDigest(secret: string, request: string): Promise<string> {
  return hmac(secret, `request\n${request}`);
}

/** What a network is kept as next to a code: a keyed digest, never the network itself. */
export function networkDigest(secret: string, network: string): Promise<string> {
  return hmac(secret, `network\n${network}`);
}

export function hashToken(secret: string, token: string): Promise<string> {
  return hmac(secret, `session\n${token}`);
}

export function newSessionToken(): string {
  return base64Url(randomBytes(32));
}

/** Equal without revealing where the first difference is. */
export async function safeEqual(secret: string, a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([hmac(secret, `eq\n${a}`), hmac(secret, `eq\n${b}`)]);
  let difference = 0;
  for (let index = 0; index < left.length; index += 1)
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}
