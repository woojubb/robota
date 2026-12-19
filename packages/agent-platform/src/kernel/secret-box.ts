/**
 * Seals small secret maps with AES-256-GCM for storage. A keyring holds every key that may still open
 * stored values and seals with its last one, so a deployment adds a key without touching stored
 * values. Nothing reseals on its own: an operator reseals the stored values (the application's keyring
 * service), and a key leaves the keyring only once no stored value names it. Each sealed value is bound
 * to what it belongs to (its additional data), so a value copied onto another record does not open.
 */

const KEY_ID = /^[A-Za-z0-9_-]{1,16}$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export interface ISecretBox {
  /** The id of the key that seals; every sealed value starts with the id of the key that sealed it. */
  readonly sealingKey: string;
  seal(secrets: Record<string, string>, binding: string): Promise<string>;
  open(sealed: string, binding: string): Promise<Record<string, string>>;
  /**
   * The same short name for the same text, which tells nothing of it and which only a holder of the
   * sealing key can make or check: for counting by something without keeping it. Another sealing key
   * makes other names.
   */
  mark(text: string): Promise<string>;
}

/** The id of the key that sealed a value. */
export const sealedKeyId = (sealed: string): string => sealed.slice(0, sealed.indexOf('.'));

function toBase64Url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

/**
 * A keyring written as `id:base64key` entries separated by commas, each key 32 random bytes
 * (`openssl rand -base64 32`). The last entry seals; every entry opens.
 */
export function createSecretBox(keyring: string): ISecretBox {
  const entries = keyring
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error('A connection keyring needs at least one key');
  const raws = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const entry of entries) {
    const at = entry.indexOf(':');
    const id = entry.slice(0, at);
    if (at < 0 || !KEY_ID.test(id)) throw new Error('Each keyring entry is id:base64key');
    let raw: Uint8Array<ArrayBuffer>;
    try {
      raw = fromBase64(entry.slice(at + 1));
    } catch {
      throw new Error(`Keyring key ${id} is not base64`);
    }
    if (raw.length !== 32) throw new Error(`Keyring key ${id} is not 32 bytes`);
    if (raws.has(id)) throw new Error(`Keyring key ${id} appears twice`);
    raws.set(id, raw);
  }
  const current = entries.at(-1)!.split(':')[0]!;
  // Keys are imported on first use, so a host can be assembled synchronously.
  const imported = new Map<string, Promise<CryptoKey>>();
  const keyOf = (id: string): Promise<CryptoKey> | undefined => {
    const raw = raws.get(id);
    if (!raw) return undefined;
    let key = imported.get(id);
    if (!key) {
      key = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
      imported.set(id, key);
    }
    return key;
  };
  let marking: Promise<CryptoKey> | undefined;
  // A key of its own, derived from the sealing key, since one key should not serve two algorithms.
  const markingKey = (): Promise<CryptoKey> =>
    (marking ??= crypto.subtle
      .importKey('raw', raws.get(current)!, 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode('mark') },
          base,
          { name: 'HMAC', hash: 'SHA-256', length: 256 },
          false,
          ['sign'],
        ),
      ));
  return {
    sealingKey: current,
    async mark(text) {
      const mac = await crypto.subtle.sign('HMAC', await markingKey(), encoder.encode(text));
      return toBase64Url(new Uint8Array(mac));
    },
    async seal(secrets, binding) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const cipher = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(binding) },
        await keyOf(current)!,
        encoder.encode(JSON.stringify(secrets)),
      );
      return `${current}.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(cipher))}`;
    },
    async open(sealed, binding) {
      const [id, iv, cipher] = sealed.split('.');
      const key = id === undefined ? undefined : keyOf(id);
      if (!key || iv === undefined || cipher === undefined) {
        throw new Error('A sealed secret names a key this deployment does not hold');
      }
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: fromBase64(iv), additionalData: encoder.encode(binding) },
        await key,
        fromBase64(cipher),
      );
      return JSON.parse(decoder.decode(plain)) as Record<string, string>;
    },
  };
}

/**
 * A box whose one key is derived from other secret material, such as a session secret, so a feature
 * needs no key of its own. The derivation runs on first use.
 */
export function derivedSecretBox(material: string): ISecretBox {
  let box: Promise<ISecretBox> | undefined;
  const ready = () =>
    (box ??= crypto.subtle.digest('SHA-256', encoder.encode(material)).then((digest) => {
      const raw = new Uint8Array(digest);
      let binary = '';
      for (const byte of raw) binary += String.fromCharCode(byte);
      return createSecretBox(`derived:${btoa(binary)}`);
    }));
  return {
    sealingKey: 'derived',
    seal: async (secrets, binding) => (await ready()).seal(secrets, binding),
    open: async (sealed, binding) => (await ready()).open(sealed, binding),
    mark: async (text) => (await ready()).mark(text),
  };
}
