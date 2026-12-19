/**
 * A key typed at a frame goes to the listeners that frame shows.
 *
 * Ink hands each key to the listeners attached when it reads it, and attaches and detaches a
 * component's listeners in passive effects. When no key caused the commit, React runs those on a later
 * turn of the event loop than the one that wrote the frame, so a key read in between went to the
 * listeners of the frame before: nobody, when the composer was coming back, and the surface that had
 * just left, when a prompt took its place. Each case here types on the tick after the write of the frame,
 * ahead of anything a person, or a program that waits for the frame, can send.
 */
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

import { Box, render, Text } from 'ink';
import React, { useEffect, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FocusReportingStdin } from '../attention/focus-input-filter.js';
import ConfirmPrompt from '../ConfirmPrompt.js';
import InputArea from '../InputArea.js';
import { InputReadinessProvider, useSignalInputReady } from '../input-readiness-context.js';
import { useKeyInput } from '../key-input.js';

import type { Instance } from 'ink';

const PROMPT = 'Type a message or /help';
const INTERRUPTING = 'Interrupting...';
const QUESTION = 'Exit the session?';
/** Typing and Enter arrive as separate reads, as they do from a person. */
const ENTER_AFTER_MS = 100;

class FakeStdin extends EventEmitter {
  isTTY = true;
  setRawMode = vi.fn();
  ref = vi.fn();
  unref = vi.fn();
}

/** The terminal: keeps the last frame and runs `onFrame` inside the write that delivers it. */
class Screen extends PassThrough {
  columns = 80;
  rows = 24;
  isTTY = false;
  last = '';
  onFrame: (frame: string) => void = () => undefined;

  constructor() {
    super();
    this.resume();
  }

  override write(chunk: unknown, ...rest: unknown[]): boolean {
    this.last = stripVTControlCharacters(String(chunk));
    this.onFrame(this.last);
    return (super.write as (...args: unknown[]) => boolean)(chunk, ...rest);
  }
}

interface IView {
  readonly aborting?: boolean;
  readonly queued?: string;
  readonly disabled?: boolean;
  readonly asking?: boolean;
  readonly probing?: boolean;
}

/** A surface that takes every key, so a test can see which frame's listeners a key reached. */
function Probe({ onKey }: { onKey: (input: string) => void }): React.ReactElement {
  useKeyInput((input) => onKey(input));
  return <Text>Probe</Text>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a key typed at a frame', () => {
  let instance: Instance | undefined;

  afterEach(() => {
    instance?.unmount();
    instance?.cleanup();
    instance = undefined;
  });

  /** The app as these surfaces see it: a binding that always listens, a prompt, and the composer. */
  function mount() {
    const source = new FakeStdin();
    const proxy = new FocusReportingStdin(source, {
      negotiated: () => false,
      onFocusIn: () => undefined,
      onFocusOut: () => undefined,
      onKeystroke: () => undefined,
    });
    const screen = new Screen();
    const onSubmit = vi.fn<(value: string) => void>();
    const onAnswer = vi.fn<(index: number) => void>();
    const escapes: string[] = [];
    const probed: string[] = [];
    let setView: (view: IView) => void = () => undefined;
    function App(): React.ReactElement {
      const [view, set] = useState<IView>({});
      setView = set;
      // The start has settled, as it has by the time a prompt is on screen.
      const signalReady = useSignalInputReady();
      useEffect(() => signalReady(), [signalReady]);
      useKeyInput((_input, key) => {
        if (key.escape) escapes.push('escape');
      });
      return (
        <Box flexDirection="column">
          {view.asking === true && <ConfirmPrompt message={QUESTION} onSelect={onAnswer} />}
          {view.probing === true && <Probe onKey={(input) => probed.push(input)} />}
          <InputArea
            onSubmit={onSubmit}
            isDisabled={view.disabled === true || view.asking === true || view.probing === true}
            isAborting={view.aborting === true}
            pendingPrompt={view.queued ?? null}
          />
          <Text>{view.aborting === true ? 'Thinking' : 'Idle'}</Text>
        </Box>
      );
    }
    instance = render(
      <InputReadinessProvider input={proxy} onReady={proxy.deferInput()}>
        <App />
      </InputReadinessProvider>,
      {
        stdin: proxy.asInkStdin(),
        stdout: screen as unknown as NodeJS.WriteStream,
        debug: true,
        patchConsole: false,
        exitOnCtrlC: false,
      },
    );
    const type = (text: string): boolean => source.emit('data', Buffer.from(text));
    /**
     * Shows `view` the way a session event does, outside any key handler, and runs `atFrame` right after
     * the write of the first frame that contains `shown`.
     */
    const show = (view: IView, shown: string, atFrame: () => void = () => undefined) =>
      new Promise<void>((resolve) => {
        screen.onFrame = (frame) => {
          if (!frame.includes(shown)) return;
          screen.onFrame = () => undefined;
          // The write is inside the commit. The next tick is the first moment after it, ahead of
          // anything the event loop can deliver, and still before React runs the passive effects.
          process.nextTick(() => {
            atFrame();
            resolve();
          });
        };
        setTimeout(() => setView(view), 0);
      });
    return {
      screen,
      onSubmit,
      onAnswer,
      escapes,
      probed,
      type,
      show,
      replace: (view: IView) => setView(view),
    };
  }

  it.each([
    ['an interrupt', { aborting: true }, INTERRUPTING],
    ['a queued prompt', { queued: 'queued prompt', disabled: true }, 'Queued:'],
    ['a disabled composer', { disabled: true }, 'Waiting for response'],
  ] as const)(
    'that shows the composer again after %s is typed into it and submitted once',
    async (_, away, standIn) => {
      const app = mount();
      await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
      await app.show(away, standIn);
      await app.show({}, PROMPT, () => app.type('follow up'));
      await vi.waitFor(() => expect(app.screen.last).toContain('> follow up'), { timeout: 2_000 });
      await wait(ENTER_AFTER_MS);
      app.type('\r');
      await vi.waitFor(() => expect(app.onSubmit).toHaveBeenCalledWith('follow up'), {
        timeout: 2_000,
      });
      expect(app.onSubmit).toHaveBeenCalledTimes(1);
    },
  );

  it('that shows a question answers the question, not the composer it replaced', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ asking: true }, QUESTION, () => app.type('\r'));
    await vi.waitFor(() => expect(app.onAnswer).toHaveBeenCalledWith(0), { timeout: 2_000 });
    expect(app.onAnswer).toHaveBeenCalledTimes(1);
  });

  it('that no longer shows the composer does not reach its draft', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ disabled: true }, 'Waiting for response', () => app.type('x'));
    await wait(ENTER_AFTER_MS);
    await app.show({}, 'Enter Submit');
    await wait(ENTER_AFTER_MS);
    expect(app.screen.last).toContain(PROMPT);
  });

  it('stays a paste when it was pasted, and keeps its place among the keys around it', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ aborting: true }, INTERRUPTING);
    await app.show({}, PROMPT, () => {
      app.type('fix ');
      app.type('\x1b[200~line one\nline two\x1b[201~');
      app.type(' now');
    });
    await vi.waitFor(
      () => expect(app.screen.last).toMatch(/fix \[Pasted text #1 \+2 lines\] now/u),
      { timeout: 2_000 },
    );
    app.type('\r');
    await vi.waitFor(() => expect(app.onSubmit).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    expect(app.onSubmit).toHaveBeenCalledWith('fix line one\nline two now');
  });

  it('is not held back while a notice stands in for the composer', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ aborting: true }, INTERRUPTING);
    await wait(ENTER_AFTER_MS);
    // Nothing ends the interrupt here, so a key that waited for the composer would never arrive.
    app.type('\x1b');
    await vi.waitFor(() => expect(app.escapes).toHaveLength(1), { timeout: 2_000 });
  });

  it('keeps an interrupting composer visible and submits what is typed while the turn stops', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ aborting: true }, INTERRUPTING);
    app.type('follow up');
    await vi.waitFor(() => expect(app.screen.last).toContain('> follow up'));
    app.type('\r');
    await vi.waitFor(() => expect(app.onSubmit).toHaveBeenCalledWith('follow up'));
    await app.show({}, 'Idle');
    expect(app.onSubmit).toHaveBeenCalledTimes(1);
  });

  it('that is replaced before its keys are handed over reaches that frame or the next, once, never an earlier one', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ aborting: true }, INTERRUPTING);
    // The composer is back for one frame, and a second change no key caused replaces it at once.
    await app.show({}, PROMPT, () => {
      app.type('late');
      app.replace({ probing: true });
    });
    await vi.waitFor(() => expect(app.screen.last).toContain('Probe'), { timeout: 2_000 });
    await wait(ENTER_AFTER_MS);
    await app.show({}, 'Enter Submit');
    await wait(ENTER_AFTER_MS);
    const inComposer = app.screen.last.includes('> late');
    const inNextFrame = app.probed.join('') === 'late';
    expect([inComposer, inNextFrame].filter(Boolean)).toHaveLength(1);
  });

  it('typed a moment after the frame behaves the same', async () => {
    const app = mount();
    await vi.waitFor(() => expect(app.screen.last).toContain(PROMPT));
    await app.show({ aborting: true }, INTERRUPTING);
    await app.show({}, PROMPT);
    await wait(ENTER_AFTER_MS);
    app.type('x');
    await vi.waitFor(() => expect(app.screen.last).toContain('> x'), { timeout: 2_000 });
  });
});
