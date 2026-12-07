import { DomainError } from './errors.js';

/** The size of text once written as UTF-8, which is how bodies and stored records are measured. */
export function utf8Length(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/** A JSON body read whole, refused past `maxBytes` rather than truncated; an empty body is `{}`. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) {
    throw new DomainError('payload_too_large', 'Request body too large');
  }
  const bytes = await req.arrayBuffer();
  if (bytes.byteLength > maxBytes)
    throw new DomainError('payload_too_large', 'Request body too large');
  const text = new TextDecoder().decode(bytes);
  if (text.length === 0) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError('invalid_request', 'Body must be JSON');
  }
}
