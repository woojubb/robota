/**
 * The checks a request body goes through before a route acts on it. Each refuses in the person's words
 * with the status a malformed request has.
 */
import { RefusedError } from './refused.js';

/** A request the agent will not carry out because of how it is worded. */
export const badRequest = (reason: string): RefusedError => new RefusedError(reason);

export function record(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw badRequest('expected a JSON object');
  return body as Record<string, unknown>;
}

/** A non-empty string field; with `optional`, an absent one is undefined and not a refusal. */
export function text<TOptional extends boolean = false>(
  body: Record<string, unknown>,
  key: string,
  optional?: TOptional,
): TOptional extends true ? string | undefined : string {
  const value = body[key];
  if (value === undefined && optional === true) return undefined as never;
  if (typeof value !== 'string' || value.trim() === '')
    throw badRequest(`${key} must be a non-empty string`);
  return value as never;
}

/** A text field that may be left empty; when it is sent, it has to be a string. */
export function optionalText(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (value === undefined) return '';
  if (typeof value !== 'string') throw badRequest(`${key} must be a string`);
  return value;
}
