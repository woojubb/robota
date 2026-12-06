/** Password hashing on web-standard crypto (PBKDF2 over SHA-256), so it runs on any runtime without a library. */
const encoder = new TextEncoder();

/** The most a common edge runtime allows per derivation; stored per hash so it can rise later. */
export const PASSWORD_ITERATIONS = 100_000;

export interface IPasswordHash {
  hash: string;
  salt: string;
  iterations: number;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function derive(password: string, salt: string, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: encoder.encode(salt), iterations },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}

export async function hashPassword(
  password: string,
  iterations = PASSWORD_ITERATIONS,
): Promise<IPasswordHash> {
  const salt = hex(crypto.getRandomValues(new Uint8Array(16)));
  return { hash: await derive(password, salt, iterations), salt, iterations };
}

/** Constant-time over the derived bits; a missing hash still costs one derivation. */
export async function verifyPassword(
  password: string,
  stored: IPasswordHash | undefined,
): Promise<boolean> {
  const target = stored ?? { hash: '', salt: 'no-account', iterations: PASSWORD_ITERATIONS };
  const derived = await derive(password, target.salt, target.iterations);
  let difference = derived.length ^ target.hash.length;
  for (let i = 0; i < derived.length; i += 1) {
    difference |= derived.charCodeAt(i) ^ (target.hash.charCodeAt(i) || 0);
  }
  return stored !== undefined && difference === 0;
}
