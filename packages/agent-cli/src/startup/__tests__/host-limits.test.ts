/**
 * A host gives its limits one by one: each one alone reaches the context of its process, whichever it
 * is, and stays in every context made from that one.
 */
import { describe, expect, it } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { deriveCliRuntimeContext } from '../../product/runtime-context.js';
import { resolveCliRuntimeContext } from '../product-bootstrap.js';

import type { ICliHostLimits } from '../../product/runtime-context.js';

const LIMIT = 47_000;
/** Typed so that a limit added to the host's is a case here as well. */
const LIMITS: Record<keyof ICliHostLimits, true> = {
  brokerTimeoutMs: true,
  subagentReadyTimeoutMs: true,
  linkHandshakeTimeoutMs: true,
};

describe.each(Object.keys(LIMITS) as (keyof ICliHostLimits)[])('%s', (name) => {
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
});
