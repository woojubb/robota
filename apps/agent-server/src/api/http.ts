import type { IncomingMessage, ServerResponse } from 'node:http';

import type { TErrorCode } from '../contracts/index.js';
import { PlatformError } from '../platform/errors.js';

const STATUS: Record<TErrorCode, number> = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  run_conflict: 409,
  quota_exceeded: 429,
  project_suspended: 403,
  model_not_allowed: 400,
  provider_unavailable: 503,
  payload_too_large: 413,
  internal: 500,
};

export const MAX_BODY_BYTES = 128 * 1024;

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

export function sendError(res: ServerResponse, code: TErrorCode, message: string): void {
  sendJson(res, STATUS[code], { error: { code, message } });
}

export function sendFailure(res: ServerResponse, error: unknown): void {
  if (error instanceof PlatformError) return sendError(res, error.code, error.message);
  // Anything else is ours: log the cause, show the caller nothing about it.
  console.error('request failed', error instanceof Error ? error.message : 'unknown error');
  sendError(res, 'internal', 'The server could not complete the request');
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES)
      throw new PlatformError('payload_too_large', 'Request body too large');
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PlatformError('invalid_request', 'Body must be JSON');
  }
}

export function bearer(req: IncomingMessage): string | undefined {
  return /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
}
