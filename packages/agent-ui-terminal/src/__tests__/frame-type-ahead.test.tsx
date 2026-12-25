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
import { IME_SUBMIT_DEFER_MS } from '../flows/defer-submit.js';
import InputArea from '../InputArea.js';
import { InputReadinessProvider, useSignalInputReady } from '../input-readiness-context.js';
import { useKeyInput } from '../key-input.js';
import { driveClock } from './helpers/ink-input.js';

import type { IInputDeferral } from '../input-readiness-context.js';
import type { Instance } from 'ink';

const PROMPT = 'Type a message or /help';
const INTERRUPTING = 'Interrupting...';
const QUESTION = 'Exit the session?';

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
  onWrite: () => void = () => undefined;

  constructor() {
    super();
    this.resume();
  }

  override write(chunk: unknown, ...rest: unknown[]): boolean {
    this.last = stripVTControlCharacters(String(chunk));
    this.onFrame(this.last);
    this.onWrite();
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

/** Passes the composer's submit delay twice, so an Enter handled a second time has submitted too. */
const passSubmitDelay = () => vi.advanceTimersByTimeAsync(2 * IME_SUBMIT_DEFER_MS);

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
    /** Every key Ink delivered, to whichever surface: the app's own binding always listens. */
    const delivered: string[] = [];
    const probed: string[] = [];
    let holding = 0;
    const waiting: (() => void)[] = [];
    /** Asks every waiting `until` again. */
    const changed = (): void => {
      for (const check of waiting.splice(0)) check();
    };
    /** Resolves once `condition` holds. It is asked again at every frame, key and end of a wait. */
    const until = (condition: () => boolean) =>
      new Promise<void>((resolve) => {
        const check = (): void => {
          if (condition()) resolve();
          else waiting.push(check);
        };
        check();
      });
    screen.onWrite = changed;
    /** The proxy, counting who still has it hold keys for a listener that is not attached yet. */
    const input: IInputDeferral = {
      deferInput: () => {
        const release = proxy.deferInput();
        let held = true;
        holding += 1;
        return () => {
          release();
          if (held) holding -= 1;
          held = false;
          changed();
        };
      },
    };
    let setView: (view: IView) => void = () => undefined;
    function App(): React.ReactElement {
      const [view, set] = useState<IView>({});
      setView = set;
      // The start has settled, as it has by the time a prompt is on screen.
      const signalReady = useSignalInputReady();
      useEffect(() => signalReady(), [signalReady]);
      useKeyInput((typed, key) => {
        delivered.push(key.escape ? 'Escape' : key.return ? 'Enter' : typed);
        changed();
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
      <InputReadinessProvider input={input} onReady={input.deferInput()}>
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
        setImmediate(() => setView(view));
      });
    return {
      screen,
      onSubmit,
      onAnswer,
      probed,
      type,
      show,
      shows: (text: string) => until(() => screen.last.includes(text)),
      delivers: (key: string) => until(() => delivered.includes(key)),
      /** Nothing is held any more: Ink has attached the listeners of the frame on screen. */
      listens: () => until(() => holding === 0),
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
      driveClock();
      const app = mount();
      await app.shows(PROMPT);
      await app.show(away, standIn);
      await app.show({}, PROMPT, () => app.type('follow up'));
      await app.shows('> follow up');
      app.type('\r');
      await app.delivers('Enter');
      await passSubmitDelay();
      expect(app.onSubmit).toHaveBeenCalledExactlyOnceWith('follow up');
    },
  );

  it('that shows a question answers the question, not the composer it replaced', async () => {
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ asking: true }, QUESTION, () => app.type('\r'));
    await app.delivers('Enter');
    expect(app.onAnswer).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('that no longer shows the composer does not reach its draft', async () => {
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ disabled: true }, 'Waiting for response', () => app.type('x'));
    await app.delivers('x');
    await app.show({}, 'Enter Submit');
    expect(app.screen.last).toContain(PROMPT);
    // The composer takes keys in order, so an `x` kept for it would stand before this one.
    app.type('!');
    await app.shows('!');
    expect(app.screen.last).toMatch(/> !$/mu);
  });

  it('stays a paste when it was pasted, and keeps its place among the keys around it', async () => {
    driveClock();
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ aborting: true }, INTERRUPTING);
    await app.show({}, PROMPT, () => {
      app.type('fix ');
      app.type('\x1b[200~line one\nline two\x1b[201~');
      app.type(' now');
    });
    await app.shows('fix [Pasted text #1 +2 lines] now');
    app.type('\r');
    await app.delivers('Enter');
    await passSubmitDelay();
    expect(app.onSubmit).toHaveBeenCalledExactlyOnceWith('fix line one\nline two now');
  });

  it('is not held back while a notice stands in for the composer', async () => {
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ aborting: true }, INTERRUPTING);
    // Nothing ends the interrupt here, so a key that waited for the composer would never arrive.
    app.type('\x1b');
    await app.delivers('Escape');
  });

  it('keeps an interrupting composer visible and submits what is typed while the turn stops', async () => {
    driveClock();
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ aborting: true }, INTERRUPTING);
    app.type('follow up');
    await app.shows('> follow up');
    app.type('\r');
    await app.delivers('Enter');
    await passSubmitDelay();
    expect(app.onSubmit).toHaveBeenCalledExactlyOnceWith('follow up');
    await app.show({}, 'Idle');
    await passSubmitDelay();
    expect(app.onSubmit).toHaveBeenCalledTimes(1);
  });

  it('that is replaced before its keys are handed over reaches that frame or the next, once, never an earlier one', async () => {
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ aborting: true }, INTERRUPTING);
    // The composer is back for one frame, and a second change no key caused replaces it at once.
    await app.show({}, PROMPT, () => {
      app.type('late');
      app.replace({ probing: true });
    });
    await app.shows('Probe');
    await app.delivers('late');
    await app.show({}, 'Enter Submit');
    // Keys arrive in order, so once this one is in the composer nothing before it is on its way.
    app.type('!');
    await app.shows('!');
    const inComposer = app.screen.last.includes('> late!');
    const inNextFrame = app.probed.join('') === 'late' && app.screen.last.includes('> !');
    expect([inComposer, inNextFrame].filter(Boolean)).toHaveLength(1);
  });

  it('typed a moment after the frame behaves the same', async () => {
    const app = mount();
    await app.shows(PROMPT);
    await app.show({ aborting: true }, INTERRUPTING);
    await app.show({}, PROMPT);
    await app.listens();
    app.type('x');
    await app.shows('> x');
  });
});
