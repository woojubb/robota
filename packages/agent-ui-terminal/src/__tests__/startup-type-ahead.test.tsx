/**
 * Keys typed while the app starts are not lost.
 *
 * Ink reads its stdin from the first commit and hands each key to whoever listens at that moment,
 * while the composer appears only once the start has settled. A key read before that reached nobody.
 * The renderer has the stdin proxy keep keys from the moment it owns stdin until the app signals that
 * its start has settled, and the proxy hands them over once the composer's listener is attached.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { render } from 'ink';
import React, { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FocusReportingStdin } from '../attention/focus-input-filter.js';
import { InputReadinessProvider, useSignalInputReady } from '../input-readiness-context.js';
import { useKeyInput } from '../key-input.js';

import { useAppLifecycleState } from '../hooks/useAppLifecycleState.js';

import type { Instance } from 'ink';
import type { ITuiAppChannelPort } from '../tui-app-channel-port.js';

class FakeStdin extends EventEmitter {
  isTTY = true;
  setRawMode = vi.fn();
  ref = vi.fn();
  unref = vi.fn();
}

/** Stands in for the composer: it attaches its key listener, then says the app can take keys. */
function Composer({ onKey }: { onKey: (key: string) => void }): null {
  useKeyInput((input) => onKey(input));
  const signalReady = useSignalInputReady();
  useEffect(() => {
    signalReady();
  }, [signalReady]);
  return null;
}

/** Keeps Ink reading stdin the whole time, as the app-level key bindings do, and mounts the composer late. */
function App({
  onKey,
  mountAfterMs,
}: {
  onKey: (key: string) => void;
  mountAfterMs: number;
}): React.ReactElement | null {
  useKeyInput(() => undefined);
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setMounted(true), mountAfterMs);
    return () => clearTimeout(timer);
  }, [mountAfterMs]);
  return mounted ? <Composer onKey={onKey} /> : null;
}

/** A channel whose start the test settles by hand. */
function startingChannel(): { channel: ITuiAppChannelPort; settle: () => void } {
  let settle: () => void = () => undefined;
  const started = new Promise<void>((resolve) => (settle = resolve));
  const channel = {
    terminalHandoffController: undefined,
    sessionName: undefined,
    start: () => started,
  } as unknown as ITuiAppChannelPort;
  return { channel, settle };
}

/** One session's view: the real lifecycle hook, and a composer once its start has settled. */
function SessionView({
  channel,
  leaving,
  onKey,
}: {
  channel: ITuiAppChannelPort;
  leaving: boolean;
  onKey: (key: string) => void;
}): React.ReactElement | null {
  useKeyInput(() => undefined);
  const { startPending } = useAppLifecycleState(channel);
  return startPending || leaving ? null : <ViewComposer onKey={onKey} />;
}

/** The composer of a session view: only a key listener, the lifecycle hook signals the start. */
function ViewComposer({ onKey }: { onKey: (key: string) => void }): null {
  useKeyInput((input) => onKey(input));
  return null;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('keys typed while the app starts', () => {
  let instance: Instance | undefined;

  afterEach(() => {
    instance?.unmount();
    instance?.cleanup();
    instance = undefined;
  });

  it('reach the composer that mounts after they were typed, in the order they were typed', async () => {
    const source = new FakeStdin();
    const proxy = new FocusReportingStdin(source, {
      negotiated: () => false,
      onFocusIn: () => undefined,
      onFocusOut: () => undefined,
      onKeystroke: () => undefined,
    });
    const startSettled = proxy.deferInput();
    const received: string[] = [];
    const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 24, isTTY: false });
    instance = render(
      <InputReadinessProvider input={proxy} onReady={startSettled}>
        <App onKey={(key) => received.push(key)} mountAfterMs={60} />
      </InputReadinessProvider>,
      {
        stdin: proxy.asInkStdin(),
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );

    await wait(20);
    source.emit('data', Buffer.from('/'));
    await wait(10);
    source.emit('data', Buffer.from('e'));
    await vi.waitFor(() => expect(received).toEqual(['/', 'e']), { timeout: 2_000 });

    source.emit('data', Buffer.from('x'));
    await vi.waitFor(() => expect(received).toEqual(['/', 'e', 'x']), { timeout: 2_000 });
  });

  it('are kept for the first start only: nothing typed during a session switch reaches the new view', async () => {
    const source = new FakeStdin();
    const proxy = new FocusReportingStdin(source, {
      negotiated: () => false,
      onFocusIn: () => undefined,
      onFocusOut: () => undefined,
      onKeystroke: () => undefined,
    });
    const startSettled = proxy.deferInput();
    const received: string[] = [];
    const first = startingChannel();
    const second = startingChannel();
    let show: (next: { session: number; leaving: boolean }) => void = () => undefined;
    function Sessions(): React.ReactElement {
      const [shown, setShown] = useState({ session: 1, leaving: false });
      show = setShown;
      return (
        <SessionView
          key={shown.session}
          channel={shown.session === 1 ? first.channel : second.channel}
          leaving={shown.leaving}
          onKey={(key) => received.push(key)}
        />
      );
    }
    const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 24, isTTY: false });
    instance = render(
      <InputReadinessProvider input={proxy} onReady={startSettled}>
        <Sessions />
      </InputReadinessProvider>,
      {
        stdin: proxy.asInkStdin(),
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );
    const type = (text: string): boolean => source.emit('data', Buffer.from(text));

    await wait(20);
    type('a');
    first.settle();
    await vi.waitFor(() => expect(received).toEqual(['a']), { timeout: 2_000 });

    // The old session is being stopped: its composer is gone and nothing holds keys.
    show({ session: 1, leaving: true });
    await wait(30);
    type('hel');
    await wait(30);
    // The new session's view is mounted and its start is pending.
    show({ session: 2, leaving: false });
    await wait(30);
    type('lo');
    await wait(30);
    type('\r');
    await wait(30);
    second.settle();
    await wait(100);
    expect(received).toEqual(['a']);

    type('z');
    await vi.waitFor(() => expect(received).toEqual(['a', 'z']), { timeout: 2_000 });
  });
});
