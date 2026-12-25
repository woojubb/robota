/**
 * The echo exemption FIRES through the real render path.
 *
 * The queue test arms the flag by hand, which proves the queue honours a stamp and nothing about
 * whether anything ever sets one. This drives a keystroke through Ink's own input path into the
 * composed tree — keybindings, the pacing context, the composer's key handler — with the proxy as
 * Ink's stdout, and asserts BOTH halves: the keystroke's commit leaves unparked, and the next
 * commit that is not a keystroke (a prop change from outside the composer, and Enter — whose commit
 * appends the prompt line) is parked. A proxy that stamped everything would pass the first half and
 * fail the second, which is why they sit in one test.
 */

import { Box, render, Text } from 'ink';
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeTtyStdin, FakeTtyStdout } from './helpers/fake-tty.js';
import CjkTextInput from '../CjkTextInput.js';
import { IME_SUBMIT_DEFER_MS } from '../flows/defer-submit.js';
import { KeybindingsProvider } from '../keybindings/keybindings-context.js';
import { parseKeybindingsDocument } from '../keybindings/keybinding-registry.js';
import { ScreenReaderPacingProvider } from '../screen-reader-pacing-context.js';
import { createParkedStdout } from '../screen-reader-stdout.js';

import type { IKeybindingsSource } from '../keybindings/node-keybindings-source.js';
import type { IScreenReaderPacingPort } from '../screen-reader-pacing-context.js';
import type { IParkedStdout } from '../screen-reader-stdout.js';

const PARK_MS = 400;

function source(): IKeybindingsSource {
  const parsed = parseKeybindingsDocument(
    JSON.stringify({ version: 1, bindings: {} }),
    '/tmp/keybindings.json',
  );
  if (!parsed.ok) throw new Error(parsed.diagnostic.message);
  return {
    filePath: '/tmp/keybindings.json',
    start: async () => undefined,
    isStarted: () => true,
    ensureFile: async () => '/tmp/keybindings.json',
    getSnapshot: () => parsed.snapshot,
    subscribe: () => () => undefined,
    dispose: () => undefined,
  };
}

function Harness({
  banner,
  onSubmit,
}: {
  banner: string;
  onSubmit: (value: string) => void;
}): React.ReactElement {
  const [value, setValue] = useState('');
  return (
    <Box flexDirection="column">
      <Text>{banner}</Text>
      <Box>
        <Text>{'> '}</Text>
        <CjkTextInput
          value={value}
          onChange={setValue}
          onSubmit={(submitted) => {
            // Like the real composer: submitting clears the line, so the commit repaints.
            setValue('');
            onSubmit(submitted);
          }}
          keybindingContext="chat-input"
        />
      </Box>
    </Box>
  );
}

/** In screen-reader mode Ink linearises each Text node; compare visible characters only. */
const visible = (text: string): string =>
  // eslint-disable-next-line no-control-regex -- stripping the escapes IS the point here
  text.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, '').replace(/\s+/g, ' ');

/** Settles when the queue has closed what `write` is handed next into a commit, parked or released. */
function nextCommit(parked: IParkedStdout): Promise<void> {
  const write = parked.write.bind(parked);
  return new Promise((resolve) => {
    vi.spyOn(parked, 'write').mockImplementationOnce((...args) => {
      const more = write(...args);
      process.nextTick(resolve);
      return more;
    });
  });
}

let unmount: (() => void) | undefined;

beforeEach(() => {
  // Only the park and the composer's submit run on the test's clock; React and the commits run on
  // nextTick and setImmediate, which stay real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});

afterEach(() => {
  unmount?.();
  unmount = undefined;
  vi.useRealTimers();
});

describe('a keystroke through the composed tree is released unparked; a non-composer commit is parked', () => {
  it('echo leaves at once, a banner change and Enter each wait out the interval', async () => {
    const stdout = new FakeTtyStdout();
    const stdin = new FakeTtyStdin();
    const parked = createParkedStdout({ stdout: stdout.asInkStdout(), preparkMs: PARK_MS });
    const port: IScreenReaderPacingPort = {
      armEchoRelease: () => parked.armEchoRelease(),
      write: (text) => {
        parked.write(text);
      },
    };
    const submitted: string[] = [];
    const tree = (banner: string): React.ReactElement => (
      <KeybindingsProvider source={source()}>
        <ScreenReaderPacingProvider port={port}>
          <Harness banner={banner} onSubmit={(value) => submitted.push(value)} />
        </ScreenReaderPacingProvider>
      </KeybindingsProvider>
    );
    const instance = render(tree('banner 1'), {
      stdout: parked.asInkStdout(),
      stdin: stdin.asInkStdin(),
      isScreenReaderEnabled: true,
      // Ink treats a CI environment as non-interactive and defers every frame to unmount; the
      // park only exists for interactive terminals, so say so explicitly (as the real-cursor
      // suite does) rather than let the runner's CI variable decide what is under test.
      interactive: true,
      exitOnCtrlC: false,
      patchConsole: false,
    });
    unmount = instance.unmount;

    // The first commit of a session is never parked.
    await stdout.until(() => visible(stdout.stream()).includes('banner 1'));
    await stdin.listening;
    expect(vi.getTimerCount()).toBe(0);

    // A keystroke inside the interval: its echo is on the terminal without the clock moving.
    const beforeKey = stdout.writes.length;
    const echoed = nextCommit(parked);
    stdin.send('hey');
    await echoed;
    expect(visible(stdout.stream(beforeKey))).toContain('hey');
    expect(vi.getTimerCount()).toBe(0);
    // The key's exemption ends with the event-loop turn it was typed in.
    await new Promise((resolve) => setImmediate(resolve));

    // A commit that is not a keystroke waits until the interval since that echo has passed.
    const beforeBanner = stdout.writes.length;
    const bannered = nextCommit(parked);
    instance.rerender(tree('banner 2'));
    await bannered;
    vi.advanceTimersByTime(PARK_MS - 1);
    expect(stdout.stream(beforeBanner)).toBe('');
    vi.advanceTimersByTime(1);
    expect(visible(stdout.stream(beforeBanner))).toContain('banner 2');

    // Enter runs through the same key handler and must NOT arm: the submit clears the line, and that
    // commit is parked like any other, for what is left of the interval.
    const beforeEnter = stdout.writes.length;
    const cleared = nextCommit(parked);
    stdin.send('\r');
    vi.advanceTimersByTime(IME_SUBMIT_DEFER_MS);
    expect(submitted).toEqual(['hey']);
    await cleared;
    vi.advanceTimersByTime(PARK_MS - IME_SUBMIT_DEFER_MS - 1);
    expect(stdout.stream(beforeEnter)).toBe('');
    vi.advanceTimersByTime(1);
    expect(visible(stdout.stream(beforeEnter))).toContain('banner 2');
  });
});
