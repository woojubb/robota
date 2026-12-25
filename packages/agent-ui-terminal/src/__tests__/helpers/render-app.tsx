/**
 * Renders the whole App the way `render.tsx` does: Ink reads the stdin proxy, inside the provider
 * through which the app has it hold keys until the listeners of the frame on screen are attached.
 * A key typed at the write of a frame therefore reaches the surface that frame shows.
 *
 * It resolves, like every step of `ink-input`, once React is done: the app is on screen, the channel
 * has its subscribers and Ink the listeners. Type with `press`, and act on the app through `settle`.
 */
import { EventEmitter } from 'node:events';

import { render } from 'ink';
import React, { type ReactElement } from 'react';
import { onTestFinished } from 'vitest';

import { FocusReportingStdin } from '../../attention/focus-input-filter.js';
import { InputReadinessProvider } from '../../input-readiness-context.js';
import { settle } from './ink-input.js';

import type { Instance } from 'ink';

/** The terminal's end of stdin: what a person types is read from here. */
class Keyboard extends EventEmitter {
  readonly isTTY = true;

  readonly write = (keys: string): void => {
    this.emit('data', Buffer.from(keys));
  };
}

/** Keeps the last frame, and calls `onFrame` inside the write that delivers one. */
class Screen extends EventEmitter {
  readonly columns = 100;
  last = '';
  onFrame: (frame: string) => void = () => undefined;

  readonly write = (frame: string): boolean => {
    this.last = frame;
    this.onFrame(frame);
    return true;
  };
}

export interface IRenderedApp {
  readonly stdin: { readonly write: (keys: string) => void };
  readonly lastFrame: () => string;
  /** Runs `atFrame` right after the write of the next frame that contains `shown`. */
  readonly atFrame: (shown: string, atFrame: () => void) => void;
  readonly rerender: (app: ReactElement) => Promise<void>;
  readonly unmount: () => void;
}

export async function renderApp(app: ReactElement): Promise<IRenderedApp> {
  const keyboard = new Keyboard();
  const screen = new Screen();
  const input = new FocusReportingStdin(keyboard, {
    negotiated: () => false,
    onFocusIn: () => undefined,
    onFocusOut: () => undefined,
    onKeystroke: () => undefined,
  });
  const startSettled = input.deferInput({ preservePauses: true });
  const inProvider = (tree: ReactElement): ReactElement => (
    <InputReadinessProvider input={input} onReady={startSettled}>
      {tree}
    </InputReadinessProvider>
  );
  let instance: Instance | undefined;
  await settle(() => {
    instance = render(inProvider(app), {
      stdin: input.asInkStdin(),
      stdout: screen as unknown as NodeJS.WriteStream,
      debug: true,
      patchConsole: false,
      exitOnCtrlC: false,
    });
  });
  const unmount = (): void => {
    instance?.unmount();
    input.detach();
  };
  onTestFinished(unmount);
  return {
    stdin: keyboard,
    lastFrame: () => screen.last,
    atFrame: (shown, atFrame) => {
      screen.onFrame = (frame) => {
        if (!frame.includes(shown)) return;
        screen.onFrame = () => undefined;
        // The write is inside the commit, and React runs the effects of the frame after it.
        process.nextTick(atFrame);
      };
    },
    rerender: (tree) => settle(() => instance?.rerender(inProvider(tree))),
    unmount,
  };
}
