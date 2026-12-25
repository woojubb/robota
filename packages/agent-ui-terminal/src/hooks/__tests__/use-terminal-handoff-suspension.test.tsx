import { Box, render, Text, useInput } from 'ink';
import React from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { FakeTtyStdin, FakeTtyStdout } from '../../__tests__/helpers/fake-tty.js';
import { settle } from '../../__tests__/helpers/ink-input.js';
import { TerminalHandoffController } from '../../terminal-handoff-controller.js';
import { useTerminalHandoffSuspension } from '../useTerminalHandoffSuspension.js';

import type { ITuiSuspendHooks } from '../../terminal-handoff-controller.js';

/** What the terminal is set to: Ink's reader attached, and raw mode as Ink last left it. */
class RecordingStdin extends FakeTtyStdin {
  raw = false;
  override setRawMode(raw?: boolean): void {
    this.raw = raw === true;
  }
  get held(): { reader: boolean; raw: boolean } {
    return { reader: this.listenerCount('readable') > 0, raw: this.raw };
  }
}

function InputCapture(): React.ReactElement {
  useInput(() => undefined);
  return <Text>READY</Text>;
}

/** An App whose input hooks live below the suspend gate, like the real one. */
async function mountedApp() {
  let hooks: ITuiSuspendHooks | undefined;
  const controller = {
    registerSuspendHooks: (registered: ITuiSuspendHooks) => {
      hooks = registered;
      return () => undefined;
    },
  };
  function App(): React.ReactElement {
    return useTerminalHandoffSuspension(controller) ? <Box /> : <InputCapture />;
  }
  const stdin = new RecordingStdin();
  const instance = render(<App />, {
    stdin: stdin.asInkStdin(),
    stdout: new FakeTtyStdout().asInkStdout(),
    interactive: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  onTestFinished(() => instance.unmount());
  await stdin.listening;
  return { stdin, instance, hooks: hooks! };
}

describe('the suspension of the App for a terminal handoff', () => {
  it('resolves once the input hooks have let go of the terminal, and not before', async () => {
    const { stdin, hooks } = await mountedApp();
    expect(stdin.held).toEqual({ reader: true, raw: true });

    const atResolution = hooks.suspend().then(() => stdin.held);
    expect(stdin.held).toEqual({ reader: true, raw: true });
    expect(await atResolution).toEqual({ reader: false, raw: false });
  });

  it('suspends again after the App resumed', async () => {
    const { stdin, hooks } = await mountedApp();
    await hooks.suspend();
    await settle(() => hooks.resume());
    expect(stdin.held).toEqual({ reader: true, raw: true });
    expect(await hooks.suspend().then(() => stdin.held)).toEqual({ reader: false, raw: false });
  });

  it.each([
    ['at once', () => undefined],
    ['a microtask later', () => Promise.resolve()],
  ])('is not undone by a resume before it, when asked again %s', async (_when, moment) => {
    const { stdin, hooks } = await mountedApp();
    await hooks.suspend();
    let again: Promise<void> | undefined;
    await settle(async () => {
      hooks.resume();
      await moment();
      again = hooks.suspend();
    });
    await again;
    expect(stdin.held).toEqual({ reader: false, raw: false });
  });

  it('answers a second request while it is suspended', async () => {
    const { stdin, hooks } = await mountedApp();
    await Promise.all([hooks.suspend(), hooks.suspend()]);
    await hooks.suspend();
    expect(stdin.held).toEqual({ reader: false, raw: false });
  });

  it('settles when the App goes away meanwhile', async () => {
    const { stdin, instance, hooks } = await mountedApp();
    const suspended = hooks.suspend();
    instance.unmount();
    await suspended;
    expect(stdin.held.reader).toBe(false);
  });
});

describe('a handoff while a frame is held back by the frame rate', () => {
  it('writes that frame before the child runs, and nothing while it runs', async () => {
    // Ink holds a frame that follows another too closely on a timer; here it fires only when told to.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    onTestFinished(() => void vi.useRealTimers());
    for (const stream of [process.stdin, process.stdout]) {
      const own = Object.getOwnPropertyDescriptor(stream, 'isTTY');
      Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
      onTestFinished(() => {
        if (own) Object.defineProperty(stream, 'isTTY', own);
        else Reflect.deleteProperty(stream, 'isTTY');
      });
    }
    const controller = new TerminalHandoffController();
    function App({ lines }: { lines: number }): React.ReactElement {
      if (useTerminalHandoffSuspension(controller)) return <Box />;
      return (
        <Box flexDirection="column">
          <InputCapture />
          {Array.from({ length: lines }, (_, line) => (
            <Text key={line}>line {line}</Text>
          ))}
        </Box>
      );
    }
    const stdout = new FakeTtyStdout();
    const stdin = new RecordingStdin();
    const instance = render(<App lines={1} />, {
      stdin: stdin.asInkStdin(),
      stdout: stdout.asInkStdout(),
      interactive: true,
      exitOnCtrlC: false,
      patchConsole: false,
    });
    onTestFinished(() => instance.unmount());
    controller.setInkInstance(instance);
    await stdin.listening;

    instance.rerender(<App lines={5} />);
    expect(stdout.stream()).not.toContain('line 4');
    const duringChild = await controller.runWithTerminal(async () => {
      const before = stdout.writes.length;
      await vi.advanceTimersByTimeAsync(1_000);
      return stdout.writes.slice(before);
    });
    expect(duringChild).toEqual([]);
  });
});
