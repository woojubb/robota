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

/** What happened, in order, and the moment each thing did: a test waits for an entry, not for time. */
class Log {
  readonly entries: string[] = [];
  private readonly waiting = new Map<string, () => void>();

  readonly add = (entry: string): void => {
    this.entries.push(entry);
    this.waiting.get(entry)?.();
  };

  has(entry: string): Promise<void> {
    if (this.entries.includes(entry)) return Promise.resolve();
    return new Promise((resolve) => this.waiting.set(entry, resolve));
  }
}

/** Says when the key listener of the component that calls it, declared before, is attached and gone. */
function useListenerLog(name: string, log: Log): void {
  useEffect(() => {
    log.add(`${name} listens`);
    return () => log.add(`${name} is gone`);
  }, [name, log]);
}

/** Stands in for the composer: it attaches its key listener, then says the app can take keys. */
function Composer({ log }: { log: Log }): null {
  useKeyInput((input) => log.add(`composer got ${input}`));
  const signalReady = useSignalInputReady();
  useEffect(() => {
    signalReady();
  }, [signalReady]);
  return null;
}

let mountComposer: () => void = () => undefined;

/** Keeps Ink reading stdin the whole time, as the app-level key bindings do; the test mounts the composer. */
function App({ log }: { log: Log }): React.ReactElement | null {
  useKeyInput((input) => log.add(`app got ${input}`));
  useListenerLog('app', log);
  const [mounted, setMounted] = useState(false);
  mountComposer = () => setMounted(true);
  return mounted ? <Composer log={log} /> : null;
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
  session,
  leaving,
  log,
}: {
  channel: ITuiAppChannelPort;
  session: number;
  leaving: boolean;
  log: Log;
}): React.ReactElement | null {
  useKeyInput((input, key) => log.add(`view ${session} got ${key.return ? 'Enter' : input}`));
  useListenerLog(`view ${session}`, log);
  const { startPending } = useAppLifecycleState(channel);
  return startPending || leaving ? null : <ViewComposer session={session} log={log} />;
}

/** The composer of a session view: only a key listener, the lifecycle hook signals the start. */
function ViewComposer({ session, log }: { session: number; log: Log }): null {
  useKeyInput((input, key) => log.add(`composer got ${key.return ? 'Enter' : input}`));
  useListenerLog(`composer ${session}`, log);
  return null;
}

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
    const log = new Log();
    const stdout = Object.assign(new PassThrough(), { columns: 80, rows: 24, isTTY: false });
    instance = render(
      <InputReadinessProvider input={proxy} onReady={startSettled}>
        <App log={log} />
      </InputReadinessProvider>,
      {
        stdin: proxy.asInkStdin(),
        stdout: stdout as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );

    await log.has('app listens');
    source.emit('data', Buffer.from('/'));
    source.emit('data', Buffer.from('e'));
    mountComposer();
    await log.has('composer got e');

    source.emit('data', Buffer.from('x'));
    await log.has('composer got x');
    expect(log.entries.filter((entry) => entry.startsWith('composer'))).toEqual([
      'composer got /',
      'composer got e',
      'composer got x',
    ]);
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
    const log = new Log();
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
          session={shown.session}
          leaving={shown.leaving}
          log={log}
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

    type('a');
    first.settle();
    await log.has('composer got a');

    // The old session is being stopped: its composer is gone and nothing holds keys.
    show({ session: 1, leaving: true });
    await log.has('composer 1 is gone');
    type('hel');
    await log.has('view 1 got hel');
    // The new session's view is mounted and its start is pending.
    show({ session: 2, leaving: false });
    await log.has('view 2 listens');
    type('lo');
    await log.has('view 2 got lo');
    type('\r');
    await log.has('view 2 got Enter');
    second.settle();
    await log.has('composer 2 listens');

    // Keys reach the composer in the order they were typed, so one that was kept comes before this.
    type('z');
    await log.has('composer got z');
    expect(log.entries.filter((entry) => entry.startsWith('composer got'))).toEqual([
      'composer got a',
      'composer got z',
    ]);
  });
});
