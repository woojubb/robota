/**
 * Reading one secret line without echoing it: raw mode on a terminal, the first line of stdin
 * otherwise (so a secret can be piped in rather than typed into a command line or a file).
 *
 * At a terminal only Enter makes what was typed an answer. A pipe that ends is complete without a
 * line break, because what wrote the secret into it need not add one; a pipe that closes or fails
 * before its end is not. An input that had gone before the prompt gives no answer at all.
 */
import {
  SecretInputCancelled,
  SecretLineReader,
  followInput,
  inputHasGone,
} from '../devices/secret-terminal.js';
import { streamsFor } from '../terminal-output/for-program.js';

const DEFAULT_MAX_LENGTH = 4096;

/**
 * The prompt was cancelled: Ctrl-C or Ctrl-D at the terminal, the signal aborted, or the input went
 * away before the line was complete.
 */
export class HiddenPromptCancelledError extends Error {
  constructor() {
    super('Cancelled.');
    this.name = 'HiddenPromptCancelledError';
  }
}

/** The prompt would have had to read the secret from something other than a terminal, and does not. */
export class HiddenPromptTerminalRequiredError extends Error {
  constructor() {
    super('This needs an interactive terminal.');
    this.name = 'HiddenPromptTerminalRequiredError';
  }
}

/** The line typed or piped was longer than the prompt accepts. */
export class HiddenPromptTooLongError extends Error {
  constructor() {
    super('The value is too long.');
    this.name = 'HiddenPromptTooLongError';
  }
}

export interface IHiddenPromptOptions {
  readonly maxLength?: number;
  /**
   * Refuse, before writing the prompt or touching the input, unless the input is a terminal in raw
   * mode's reach. Without it a piped input is read, which lets a secret arrive from a pipe; a
   * passphrase must be typed at a terminal. The line is then read the way the controlling-terminal
   * path reads it, so a keyring passphrase typed here derives the same key as on macOS or Linux.
   */
  readonly requireTty?: boolean;
  /** Show the line as it is typed at the terminal {@link requireTty} asks for: it is no secret. */
  readonly echo?: boolean;
  /** Stops reading; the prompt rejects as cancelled. */
  readonly signal?: AbortSignal;
}
const CTRL_C = '\u0003';
const CTRL_D = '\u0004';
const BACKSPACE = new Set(['\u007f', '\b']);

export interface IHiddenPromptStreams {
  readonly input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (raw: boolean) => void };
  readonly output: NodeJS.WritableStream;
}

export function promptHiddenLine(
  prompt: string,
  streams: IHiddenPromptStreams = {
    input: process.stdin,
    output: streamsFor('typed-line').stderr,
  },
  options: IHiddenPromptOptions = {},
): Promise<string> {
  const { input, output } = streams;
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;
  const raw = input.isTTY === true && typeof input.setRawMode === 'function';
  if (options.requireTty === true) {
    if (!raw) return Promise.reject(new HiddenPromptTerminalRequiredError());
    return readTerminalLine(prompt, streams, maxLength, options);
  }
  output.write(prompt);
  return new Promise((resolve, reject) => {
    let value = '';
    const onAbort = (): void => finish(new HiddenPromptCancelledError());
    const finish = (error?: Error): void => {
      options.signal?.removeEventListener('abort', onAbort);
      stopFollowing();
      if (raw) input.setRawMode?.(false);
      input.pause();
      if (raw) output.write('\n');
      if (error === undefined) resolve(value);
      else reject(error);
    };
    const onData = (chunk: Buffer | string): void => {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') return finish();
        if (raw && (char === CTRL_C || char === CTRL_D)) {
          return finish(new HiddenPromptCancelledError());
        }
        if (raw && BACKSPACE.has(char)) {
          value = value.slice(0, -1);
          continue;
        }
        value += char;
        if (value.length > maxLength) return finish(new HiddenPromptTooLongError());
      }
    };
    const stopFollowing = followInput(input, onData, (event) =>
      finish(event === 'end' && !raw ? undefined : new HiddenPromptCancelledError()),
    );
    if (options.signal?.aborted === true || inputHasGone(input)) {
      return finish(new HiddenPromptCancelledError());
    }
    options.signal?.addEventListener('abort', onAbort, { once: true });
    if (raw) input.setRawMode?.(true);
    input.resume();
  });
}

/**
 * One line through the secret terminal's own reader: escape sequences and control characters are
 * dropped, ctrl-C, ctrl-D and a terminal that goes away cancel, and a character split across two reads
 * is joined.
 */
async function readTerminalLine(
  prompt: string,
  { input, output }: IHiddenPromptStreams,
  maxLength: number,
  { echo = false, signal }: IHiddenPromptOptions,
): Promise<string> {
  const reader = new SecretLineReader({ write: (text) => output.write(text) });
  output.write(prompt);
  const stopFollowing = reader.follow(input);
  try {
    input.setRawMode?.(true);
    input.resume();
    const line = await reader.read(echo, signal);
    if (line.length > maxLength) throw new HiddenPromptTooLongError();
    return line;
  } catch (error) {
    throw error instanceof SecretInputCancelled ? new HiddenPromptCancelledError() : error;
  } finally {
    input.setRawMode?.(false);
    input.pause();
    stopFollowing();
  }
}
