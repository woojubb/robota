import { bodyLimit } from '../../kernel/body.js';
import { DomainError } from '../../kernel/errors.js';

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
