import { DomainError } from './errors.js';

/** A JSON body read whole, refused past `maxBytes` rather than truncated; an empty body is `{}`. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) {
    throw new DomainError('payload_too_large', 'Request body too large');
  }
  const text = await req.text();
  if (text.length > maxBytes) throw new DomainError('payload_too_large', 'Request body too large');
  if (text.length === 0) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError('invalid_request', 'Body must be JSON');
  }
}
