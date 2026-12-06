import type { TErrorCode } from '../../contracts/index.js';
import { DomainError } from '../../kernel/errors.js';

const STATUS: Record<TErrorCode, number> = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  run_conflict: 409,
  quota_exceeded: 429,
  project_suspended: 403,
  capability_unavailable: 503,
  unsupported_command: 400,
  payload_too_large: 413,
  internal: 500,
};

export const MAX_BODY_BYTES = 128 * 1024;

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export function failure(code: TErrorCode, message: string): Response {
  return json(STATUS[code], { error: { code, message } });
}

export function failureFrom(error: unknown, report?: (error: unknown) => void): Response {
  if (error instanceof DomainError) return failure(error.code, error.message);
  // Anything else is ours: report the cause, show the caller nothing about it.
  report?.(error);
  return failure('internal', 'The server could not complete the request');
}

export async function readJson(req: Request, maxBytes = MAX_BODY_BYTES): Promise<unknown> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) {
    throw new DomainError('payload_too_large', 'Request body too large');
  }
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES)
    throw new DomainError('payload_too_large', 'Request body too large');
  if (text.length === 0) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError('invalid_request', 'Body must be JSON');
  }
}
