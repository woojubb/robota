import { DomainError } from './errors.js';

/** The size of text once written as UTF-8, which is how bodies and stored records are measured. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** A single JSON member adds its quoted key, a colon and two braces to the value on the wire. */
export function bodyLimit(maxBytes: number, envelope?: string): number {
  return envelope === undefined
    ? maxBytes
    : maxBytes + utf8Length(`{${JSON.stringify(envelope)}:}`);
}

/** Charge a compact envelope separately only when that field is present. */
export async function readJson(
  req: Request,
  maxBytes: number,
  envelope?: string,
): Promise<unknown> {
  const limit = bodyLimit(maxBytes, envelope);
  if (Number(req.headers.get('content-length') ?? 0) > limit) {
    throw new DomainError('payload_too_large', 'Request body too large');
  }
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > limit)
    throw new DomainError('payload_too_large', 'Request body too large');
  const text = new TextDecoder().decode(bytes);
  if (text.length === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new DomainError('invalid_request', 'Body must be JSON');
  }
  // The wire representation bounds the nested value. Re-encoding parsed numbers can expand them.
  if (bytes.byteLength > maxBytes && (!envelope || !value || !Object.hasOwn(value, envelope)))
    throw new DomainError('payload_too_large', 'Request body too large');
  return value;
}
