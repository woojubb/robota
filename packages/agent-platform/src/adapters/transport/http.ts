import type { IErrorBody, TErrorCode } from '../../contracts/index.js';
import { DomainError, type IErrorDetail } from '../../kernel/errors.js';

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

export function failure(code: TErrorCode, message: string, detail: IErrorDetail = {}): Response {
  const body: IErrorBody = { error: { code, message, ...detail } };
  return json(STATUS[code], body);
}

export function failureFrom(error: unknown, report?: (error: unknown) => void): Response {
  if (error instanceof DomainError) return failure(error.code, error.message, error.detail);
  // Anything else is ours: report the cause, show the caller nothing about it.
  report?.(error);
  return failure('internal', 'The server could not complete the request');
}
