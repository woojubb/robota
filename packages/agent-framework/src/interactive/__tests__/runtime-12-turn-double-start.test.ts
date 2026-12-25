import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  scriptedSession,
  type ScriptedSessionHarness,
} from '../../testing/scripted-session-harness.js';

import type { ITurnHandle } from '@robota-sdk/agent-interface/session';

/**
 * Turn double-start race.
 *
 * `submit()` gates on `execCtrl.executing`, but the flag used to be set only AFTER the awaited
 * `checkAndRefreshContextIfStale` (which always awaits a context-file refresh), leaving a window where two
 * concurrent entries both observed "idle" and both started a turn. The fix claims `executing` SYNCHRONOUSLY at
 * `executePrompt` entry — before that await — so a second concurrent submit coalesces.
 *
 * To isolate exactly that window, this test MOCKS `checkAndRefreshContextIfStale` to block, fires two truly
 * concurrent submits while the first is parked at that await, and asserts the second coalesced. On the pre-fix
 * code the flag is not yet set at that point, so both submits pass the gate and double-start (pending stays 0).
 */
const { refreshGate, captureGate, refreshCtl } = vi.hoisted(() => {
  /** An await of the product the test can hold: each pass waits from `hold` until `release`. */
  function gate() {
    let entered: (() => void) | undefined;
    let held: Promise<void> | undefined;
    let open: (() => void) | undefined;
    return {
      /** Settles once a pass is parked here. */
      hold(): Promise<void> {
        held = new Promise<void>((resolve) => {
          open = resolve;
        });
        return new Promise<void>((resolve) => {
          entered = resolve;
        });
      },
      async pass(): Promise<void> {
        entered?.();
        await held;
      },
      release(): void {
        held = undefined;
        open?.();
      },
    };
  }
  return { refreshGate: gate(), captureGate: gate(), refreshCtl: { rejectNext: false } };
});

vi.mock('../interactive-session-context-refresh.js', () => ({
  checkAndRefreshContextIfStale: (): Promise<void> => {
    if (refreshCtl.rejectNext) {
      refreshCtl.rejectNext = false;
      return Promise.reject(new Error('context refresh failed'));
    }
    return refreshGate.pass();
  },
}));

vi.mock('../interactive-session-post-turn-memory.js', () => ({
  capturePostTurnMemory: (): Promise<void> => captureGate.pass(),
}));

/** Submits beside a running turn; settles once the session has queued the prompt or started it. */
function accepted(
  session: ScriptedSessionHarness['session'],
  prompt: string,
): Promise<ITurnHandle> {
  return new Promise((resolve, reject) => {
    session.submit(prompt, undefined, undefined, { onAccepted: resolve }).catch(reject);
  });
}

describe('no turn double-start', () => {
  let harness: ScriptedSessionHarness | undefined;

  afterEach(async () => {
    refreshCtl.rejectNext = false;
    refreshGate.release();
    captureGate.release();
    await harness?.dispose();
    harness = undefined;
  });

  it('a second concurrent submit coalesces instead of double-starting (race window isolated)', async () => {
    harness = scriptedSession({ turns: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] });
    const session = harness.session;

    // Warmup (refresh not yet blocking) so the session is initialized — ensureInitialized is then instant.
    await session.submit('warmup');

    // Now hold the context refresh so a turn parks at the exact check→refresh→set window.
    const parked = refreshGate.hold();

    // First submit parks at the (blocked) checkAndRefreshContextIfStale.
    const first = session.submit('one');
    await Promise.race([parked, first]);
    expect(session.isExecuting(), 'a turn parked at the refresh owns execution').toBe(true);

    // Second concurrent submit: on the FIXED code `executing` is already set (claimed synchronously at
    // executePrompt entry, before the refresh await), so this coalesces → pending 1. On the pre-fix code the
    // flag is not set until AFTER the refresh, so this would pass the gate and double-start → pending 0.
    await accepted(session, 'two');
    expect(session.getPendingCount()).toBe(1);

    // Unblock and let everything drain before teardown.
    refreshGate.release();
    session.abort();
    await first.catch(() => undefined);
    expect(session.isExecuting()).toBe(false);
    expect(session.getPendingCount()).toBe(0);
  });

  it('does not invent prompt timing when context refresh fails before execution', async () => {
    harness = scriptedSession({ turns: [{ text: 'unused' }] });
    refreshCtl.rejectNext = true;
    await harness.session.submit('test').catch(() => undefined);
    const observations = harness.session
      .getFullHistory()
      .filter((entry) => entry.type === 'usage-observation');
    expect(observations).toHaveLength(1);
    expect(observations[0]!.data).toMatchObject({ outcome: 'failure' });
    expect(observations[0]!.data).not.toHaveProperty('promptExecutionStartedAt');
    expect(observations[0]!.data).not.toHaveProperty('promptExecutionTraceId');
  });

  it('keeps execution ownership while awaited post-turn capture is in flight', async () => {
    harness = scriptedSession({ turns: [{ text: 'a' }, { text: 'b' }] });
    const session = harness.session;
    const parked = captureGate.hold();

    const first = session.submit('one');
    await Promise.race([parked, first]);
    expect(session.isExecuting(), 'a turn parked in the capture owns execution').toBe(true);

    const second = await accepted(session, 'two');
    expect(session.getPendingCount(), 'post-turn capture released execution ownership').toBe(1);

    captureGate.release();
    await first;
    expect((await second.completed).response).toBe('b');
  });
});
