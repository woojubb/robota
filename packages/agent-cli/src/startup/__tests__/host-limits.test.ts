/**
 * A host gives its limits one by one: each one alone reaches the context of its process, whichever it
 * is, and stays in every context made from that one. One that no timer holds is refused by the name the
 * host gave it under.
 */
import { describe, expect, it } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { deriveCliRuntimeContext } from '../../product/runtime-context.js';
import { resolveCliRuntimeContext } from '../product-bootstrap.js';

import type { ICliHostLimits } from '../../product/runtime-context.js';

const LIMIT = 47_000;
/** What 0 is for each; typed so that a limit added to the host's is a case here as well. */
const ZERO: Record<keyof ICliHostLimits, 'no limit' | 'refused'> = {
  brokerTimeoutMs: 'no limit',
  subagentReadyTimeoutMs: 'refused',
  linkHandshakeTimeoutMs: 'refused',
  mcpStartupTimeoutMs: 'refused',
};

describe.each(Object.keys(ZERO) as (keyof ICliHostLimits)[])('%s', (name) => {
  const runtime = createTestProductRuntime();
  const limited = resolveCliRuntimeContext({ productRuntime: runtime, [name]: LIMIT });

  it('is kept when it is the only limit the host gives, beside those the context had', () => {
    expect(limited).toEqual({ ...runtime, [name]: LIMIT });
  });

  it('stays in the same context when it is not said again', () => {
    expect(resolveCliRuntimeContext({ productRuntime: limited })).toBe(limited);
    expect(resolveCliRuntimeContext({ productRuntime: limited, [name]: LIMIT })).toBe(limited);
  });

  it('is kept in a context derived from it', () => {
    expect(deriveCliRuntimeContext(limited, { conversationMode: 'secure' })[name]).toBe(LIMIT);
  });

  it.each([1, 2 ** 31 - 1])('may be %d', (limit) => {
    expect(resolveCliRuntimeContext({ productRuntime: runtime, [name]: limit })[name]).toBe(limit);
  });

  it.each([-1, 1.5, Number.NaN, Infinity, 2 ** 31])('is refused by its name at %d', (limit) => {
    expect(() => resolveCliRuntimeContext({ productRuntime: runtime, [name]: limit })).toThrow(
      `${name} must be a whole number of milliseconds from 1 to 2147483647`,
    );
  });

  it(`is ${ZERO[name]} at 0`, () => {
    const atZero = () => resolveCliRuntimeContext({ productRuntime: runtime, [name]: 0 });
    if (ZERO[name] === 'no limit') expect(atZero()[name]).toBe(0);
    else expect(atZero).toThrow(`${name} must be a whole number`);
  });
});
