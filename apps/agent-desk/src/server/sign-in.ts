/** Sign-in codes and session cookies: the secrets are made here and only digests leave. */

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

const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const SLUG_LENGTH = 10;
/** Ten characters without the look-alikes, each drawn without bias. */
export function randomSlug(): string {
  let slug = '';
  const limit = 256 - (256 % SLUG_ALPHABET.length);
  while (slug.length < SLUG_LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte < limit && slug.length < SLUG_LENGTH)
        slug += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
    }
  }
  return slug;
}
export const SLUG_PATTERN = /^[a-hj-km-np-z2-9]{10}$/u;

/** Six digits, each equally likely: values that would skew the remainder are drawn again. */
export function randomCode(): string {
  const range = 1_000_000;
  const limit = 0x1_0000_0000 - (0x1_0000_0000 % range);
  for (;;) {
    const value = new DataView(randomBytes(4).buffer).getUint32(0);
    if (value < limit) return String(value % range).padStart(6, '0');
  }
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
  return [...mac].map((byte) => byte.toString(16).padStart(2, '0')).join('');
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

export const SESSION_SECONDS = 30 * 86_400;

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** Plain, non-secure cookies only on http loopback, where a browser would drop a secure one. */
export function cookieName(url: URL): string {
  return url.protocol === 'http:' && isLoopbackHost(url.hostname)
    ? 'desk_session'
    : '__Host-desk_session';
}

export function sessionCookie(url: URL, token: string): string {
  const name = cookieName(url);
  const secure = name.startsWith('__Host-') ? '; Secure' : '';
  return `${name}=${token}; Max-Age=${SESSION_SECONDS}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function clearedCookie(url: URL): string {
  const name = cookieName(url);
  const secure = name.startsWith('__Host-') ? '; Secure' : '';
  return `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function readSessionToken(request: Request, url: URL): string | undefined {
  const name = cookieName(url);
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return /^[A-Za-z0-9_-]{20,100}$/u.test(value) ? value : undefined;
    }
  }
  return undefined;
}
