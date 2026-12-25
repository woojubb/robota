/**
 * The enforcement boundary READS the policy; it does not hard-code the event.
 *
 * Which events enforce is stated once, in `agent-core`'s `HOOK_ENFORCEMENT_POLICY`, and
 * `isEnforcing` reads it. The table says that `PreToolUse` enforces, so a boundary whose gate ran
 * unconditionally would behave the same: only a test that changes the policy's answer can tell the
 * two apart.
 *
 * That is not the table→code gap (a posture flip going unnoticed once
 * a second enforcing row exists). This test covers code→table: the boundary ceasing to read the table at all,
 * with the table unchanged.
 *
 * Driven by mocking the policy rather than by matching source text, so it asserts the behaviour
 * rather than the spelling of the call.
 */

import { describe, it, expect, vi } from 'vitest';

import type { IHookTypeExecutor, THooksConfig } from '@robota-sdk/agent-core';

const isEnforcingMock = vi.hoisted(() => vi.fn(() => true));

vi.mock('@robota-sdk/agent-core', async () => {
  const actual =
    await vi.importActual<typeof import('@robota-sdk/agent-core')>('@robota-sdk/agent-core');
  return { ...actual, isEnforcing: isEnforcingMock };
});

const { runPreToolHook } = await import('../tool-hook-helpers.js');

/** A `PreToolUse` hook whose executor always reports an error outcome. */
const failing: IHookTypeExecutor = {
  type: 'command',
  execute: async () => ({
    outcome: 'error' as const,
    source: 'command' as const,
    kind: 'spawn-failure' as const,
    reason: 'stub failure text',
  }),
};

const hooks: THooksConfig = {
  PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'noop' }] }],
} as unknown as THooksConfig;

const input = { toolName: 'Bash', toolInput: {} } as never;

describe('the PreToolUse boundary consults HOOK_ENFORCEMENT_POLICY', () => {
  it('denies while the policy reports the event enforcing', () => {
    isEnforcingMock.mockReturnValue(true);

    return expect(runPreToolHook(hooks, input, [failing])).resolves.not.toBeNull();
  });

  it('does NOT deny when the policy reports the event advisory', async () => {
    // The contrast that makes the case above mean something. Identical inputs; only the table's
    // answer differs. A boundary that hard-coded the event would deny here too.
    isEnforcingMock.mockReturnValue(false);

    await expect(runPreToolHook(hooks, input, [failing])).resolves.toBeNull();
  });

  it('asks the policy about PreToolUse specifically', () => {
    isEnforcingMock.mockClear();
    isEnforcingMock.mockReturnValue(true);

    return runPreToolHook(hooks, input, [failing]).then(() => {
      expect(isEnforcingMock).toHaveBeenCalledWith('PreToolUse');
    });
  });
});
