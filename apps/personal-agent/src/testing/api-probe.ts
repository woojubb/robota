/**
 * Records what the personal API answers as data a reviewer can read and a change can diff: the status and the
 * shape of the body (key paths and value types, never values, so ids, times and ports cannot make a recording
 * flaky). A test collects its probes in one object and compares it with a JSON file under `golden/` beside
 * the tests; any change of an answer then shows up as a change of that file instead of passing unnoticed.
 *
 * In a shape, a key ending in `?` is missing from some of the objects it was merged from, and a `|null` member
 * marks a value that is null in some of them.
 */
import { realpathSync } from 'node:fs';

import { expect } from 'vitest';

import { loginClient } from './harness.js';

import type { IApiReply, IHarness } from './harness.js';

export type TShape = string | readonly TShape[] | { readonly [key: string]: TShape };

export interface IProbeResult {
  readonly status: number;
  readonly shape: TShape;
  /** The message of an error answer, with volatile parts replaced. */
  readonly error?: string;
}

export interface IProbeOptions {
  /** Exact strings that name the state directory (replaced by `<state>` in error messages). */
  readonly scrub?: readonly string[];
  /** Exact strings that are minted ids or other values that differ between runs (replaced by `<id>`). */
  readonly mask?: readonly string[];
}

const VOLATILE: readonly (readonly [RegExp, string])[] = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, '<uuid>'],
  [/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/gu, '<time>'],
  [/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/gu, '<host>'],
];

/** An error message with what differs between runs replaced by a name; longer strings go first. */
export function scrub(text: string, options: IProbeOptions = {}): string {
  const exact = [
    ...(options.scrub ?? []).map((value) => [value, '<state>'] as const),
    ...(options.mask ?? []).map((value) => [value, '<id>'] as const),
  ].sort(([a], [b]) => b.length - a.length);
  let result = text;
  for (const [value, name] of exact) if (value !== '') result = result.split(value).join(name);
  for (const [pattern, name] of VOLATILE) result = result.replace(pattern, name);
  return result;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const optionalKey = (key: string): string => key.replace(/\?$/u, '');

/** Two shapes of the same place, as one. */
export function mergeShapes(a: TShape, b: TShape): TShape {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (a === 'null')
    return typeof b === 'string' ? `null|${b}`.split('|').sort().join('|') : { '|null': b };
  if (b === 'null') return mergeShapes(b, a);
  if (isObject(a) && '|null' in a)
    return { '|null': mergeShapes(a['|null']!, isObject(b) && '|null' in b ? b['|null']! : b) };
  if (isObject(b) && '|null' in b) return mergeShapes(b, a);
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length === 0) return b;
    if (b.length === 0) return a;
    return [mergeShapes(a[0]!, b[0]!)];
  }
  if (isObject(a) && isObject(b)) {
    const names = new Set([...Object.keys(a), ...Object.keys(b)].map(optionalKey));
    const merged: Record<string, TShape> = {};
    for (const name of [...names].sort()) {
      const left = name in a ? a[name] : a[`${name}?`];
      const right = name in b ? b[name] : b[`${name}?`];
      const present = left !== undefined && right !== undefined;
      const optional = !present || `${name}?` in a || `${name}?` in b;
      merged[optional ? `${name}?` : name] = present ? mergeShapes(left, right) : (left ?? right)!;
    }
    return merged;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    return [...new Set([...a.split('|'), ...b.split('|')])].sort().join('|');
  }
  return 'mixed';
}

/** The key paths and value types of a JSON value. An empty list or object stays empty. */
export function shapeOf(value: unknown): TShape {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return value.length === 0 ? [] : [value.map((item) => shapeOf(item)).reduce(mergeShapes)];
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, child]): [string, TShape] => [key, shapeOf(child)]),
    );
  }
  return typeof value;
}

export function describeReply(reply: IApiReply, options: IProbeOptions = {}): IProbeResult {
  const body = reply.body;
  const message = isObject(body) && typeof body['error'] === 'string' ? body['error'] : undefined;
  return {
    status: reply.status,
    shape: shapeOf(body),
    ...(reply.status >= 400 && message !== undefined && { error: scrub(message, options) }),
  };
}

export type TApiClient = Awaited<ReturnType<typeof loginClient>>;

/** The state directory under every name it can show up with (a temp directory is often a symlink). */
export function stateNames(stateDir: string): string[] {
  return [...new Set([stateDir, realpathSync(stateDir)])];
}

/** Signs in to a harness and records every call under a label, in the order the calls are made. */
export async function startProbe(started: IHarness, options: IProbeOptions = {}) {
  const client = await loginClient(started);
  return createProbe(client, {
    ...options,
    scrub: [...stateNames(started.stateDir), ...(options.scrub ?? [])],
  });
}

export function createProbe(client: TApiClient, options: IProbeOptions = {}) {
  const results: Record<string, IProbeResult> = {};
  return {
    client,
    results,
    /** Sends a request, records its answer under `label`, and returns the raw answer for the next step. */
    async call(
      label: string,
      method: string,
      path: string,
      body?: unknown,
      request?: { cookie?: boolean; write?: boolean },
    ): Promise<IApiReply> {
      if (Object.hasOwn(results, label)) throw new Error(`Probe label used twice: ${label}`);
      const reply = await client.send(method, path, body, request);
      results[label] = describeReply(reply, options);
      return reply;
    },
  };
}

/** Compares the recorded probes with the JSON file of this name in `golden/` beside the tests. */
export async function expectGolden(results: Record<string, unknown>, name: string): Promise<void> {
  await expect(`${JSON.stringify(results, null, 2)}\n`).toMatchFileSnapshot(
    `./golden/${name}.json`,
  );
}
