import { Box, render, Text, useInput } from 'ink';
import React from 'react';
import { describe, expect, it, onTestFinished } from 'vitest';

import { FakeTtyStdin, FakeTtyStdout } from '../../__tests__/helpers/fake-tty.js';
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

  it('is at once done when the App is suspended already, and waits again after it resumed', async () => {
    const { stdin, hooks } = await mountedApp();
    await hooks.suspend();
    await hooks.suspend();

    const attached = new Promise<void>((resolve) => {
      stdin.on('newListener', (event) => event === 'readable' && resolve());
    });
    hooks.resume();
    await attached;
    expect(await hooks.suspend().then(() => stdin.held)).toEqual({ reader: false, raw: false });
  });

  it('settles when the App goes away meanwhile', async () => {
    const { stdin, instance, hooks } = await mountedApp();
    const suspended = hooks.suspend();
    instance.unmount();
    await suspended;
    expect(stdin.held.reader).toBe(false);
  });
});
