/**
 * The app tells the renderer when keys can be delivered: once the channel's start has settled,
 * whether it succeeded or failed, because after a failure the person still has to be able to leave.
 * It asks for no wait of its own, so only the start the renderer waited for holds keys.
 */
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { mount, settle } from '../../__tests__/helpers/ink-input.js';
import { InputReadinessProvider } from '../../input-readiness-context.js';
import { useAppLifecycleState } from '../useAppLifecycleState.js';

import type { ITuiAppChannelPort } from '../../tui-app-channel-port.js';

function channelStarting(start: () => Promise<void>): ITuiAppChannelPort {
  return {
    terminalHandoffController: undefined,
    sessionName: undefined,
    start,
  } as unknown as ITuiAppChannelPort;
}

let retry: () => void = () => undefined;

function Probe({ channel }: { channel: ITuiAppChannelPort }): null {
  retry = useAppLifecycleState(channel).retryStart;
  return null;
}

function mountProbe(
  channel: ITuiAppChannelPort,
  onReady: () => void,
  deferInput = vi.fn(() => vi.fn()),
) {
  return mount(
    <InputReadinessProvider input={{ deferInput }} onReady={onReady}>
      <Probe channel={channel} />
    </InputReadinessProvider>,
  );
}

describe('useAppLifecycleState input readiness', () => {
  it('signals when the start has succeeded, and not while it is pending', async () => {
    let finish: () => void = () => undefined;
    const onReady = vi.fn();
    const view = await mountProbe(
      channelStarting(() => new Promise<void>((resolve) => (finish = resolve))),
      onReady,
    );
    expect(onReady).not.toHaveBeenCalled();

    await settle(() => finish());
    expect(onReady).toHaveBeenCalled();
    view.unmount();
  });

  it('signals when the start has failed', async () => {
    const onReady = vi.fn();
    const view = await mountProbe(
      channelStarting(() => Promise.reject(new Error('no session'))),
      onReady,
    );
    expect(onReady).toHaveBeenCalled();
    view.unmount();
  });

  it('asks for no wait of its own, at the first start or at a retried one', async () => {
    const starts: Array<() => void> = [];
    const onReady = vi.fn();
    const deferInput = vi.fn(() => vi.fn());
    const view = await mountProbe(
      channelStarting(() => new Promise<void>((resolve) => starts.push(resolve))),
      onReady,
      deferInput,
    );
    expect(starts).toHaveLength(1);
    await settle(() => starts[0]?.());
    expect(onReady).toHaveBeenCalledTimes(1);

    await settle(() => retry());
    expect(starts).toHaveLength(2);
    expect(deferInput).not.toHaveBeenCalled();
    view.unmount();
  });
});
