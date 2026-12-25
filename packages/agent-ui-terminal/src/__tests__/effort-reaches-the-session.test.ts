import { describe, expect, it } from 'vitest';

import { buildTuiSessionOptions } from '../tui-session-options.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { ITuiInteractionChannelOptions } from '../TuiInteractionChannel.js';

const testHost = createTestFrameworkHost();

/**
 * A preset's `effort` reaches the session at startup.
 *
 * `TPresetEffort` is defined as `NonNullable<ICreateSessionOptions['effort']>` precisely so a
 * preset can thread onto that seam. A hop that does not carry the field leaves the core on its own
 * `'high'` default, and nothing says so.
 *
 * The same preset selected mid-session with `/preset` applies it through `applyModelOptions`, so
 * without this hop one session could hold two different answers for the same preset depending on
 * when it was chosen. That is the observable this pins, at the projection hop the TUI actually
 * uses.
 */
function channelOptions(
  overrides: Partial<ITuiInteractionChannelOptions> = {},
): ITuiInteractionChannelOptions {
  return {
    host: testHost,
    cwd: '/tmp',
    provider: {},
    ...overrides,
  } as ITuiInteractionChannelOptions;
}

describe('the TUI projection carries effort', () => {
  it('forwards a resolved effort onto the session options', () => {
    // Asserted over the entries rather than through a cast: the declared return type is the
    // standard|injected union and only the standard arm can carry a construction-time option, and a
    // double cast to reach the key would compile whether or not the target type declares it.
    const built = buildTuiSessionOptions(channelOptions({ effort: 'medium' }));
    expect(Object.entries(built)).toContainEqual(['effort', 'medium']);
  });

  it('omits the key entirely when no effort was resolved', () => {
    // Not `undefined` — absent. The framework→provider seam owns the default, and a present-but-
    // undefined key would claim a decision nobody made.
    expect('effort' in buildTuiSessionOptions(channelOptions())).toBe(false);
  });
});
