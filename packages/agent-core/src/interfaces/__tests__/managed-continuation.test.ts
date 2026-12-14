import { describe, expect, it } from 'vitest';

import { advanceManagedBinding } from '../managed-provider';
import type { IManagedConnectionBinding, TManagedContinuation } from '../managed-provider';

const binding: IManagedConnectionBinding = {
  version: 1,
  sessionId: 'session',
  connectionId: 'connection',
  revision: 2,
  actionFrontier: ['action-1'],
  frameIds: ['frame-1'],
};

describe('advanceManagedBinding', () => {
  it('adds one revision and appends the settled frames and actions', () => {
    expect(
      advanceManagedBinding(binding, { frameIds: ['frame-2'], actionIds: ['action-2'] }),
    ).toEqual({
      ...binding,
      revision: 3,
      actionFrontier: ['action-1', 'action-2'],
      frameIds: ['frame-1', 'frame-2'],
    });
    expect(binding.revision).toBe(2);
  });

  it.each([
    ['a frame identity the connection already used', { frameIds: ['frame-1'], actionIds: [] }],
    [
      'an action identity the connection already settled',
      { frameIds: [], actionIds: ['action-1'] },
    ],
    ['a frame repeated within the turn', { frameIds: ['frame-2', 'frame-2'], actionIds: [] }],
  ])('returns undefined for %s', (_label, settled) => {
    expect(advanceManagedBinding(binding, settled)).toBeUndefined();
  });
});

describe('a managed continuation value', () => {
  it('names how a later turn continues, and a live or restartable one must release', () => {
    const fresh: TManagedContinuation = { mode: 'fresh' };
    const live: TManagedContinuation = { mode: 'live', release: () => {} };
    // @ts-expect-error a live continuation without release does not type-check
    const unreleasable: TManagedContinuation = { mode: 'live' };
    // @ts-expect-error a restartable continuation without sealed does not type-check
    const unsealable: TManagedContinuation = {
      mode: 'restartable',
      release: () => {},
      position: () => undefined,
    };
    expect([fresh.mode, live.mode, unreleasable.mode, unsealable.mode]).toEqual([
      'fresh',
      'live',
      'live',
      'restartable',
    ]);
  });
});
