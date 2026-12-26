/**
 * Reading one secret line without echoing it: from the terminal, or the first line of stdin where
 * that is a pipe (so a secret can be piped in rather than typed into a command line or a file).
 *
 * What a person types at a terminal is read by {@link SecretLineReader}, the reader of the controlling
 * terminal too. This file holds the choice between the two inputs and the reading of a pipe, whose
 * characters are taken as they are: what is a key at a terminal is part of the secret there.
 *
 * At a terminal only Enter makes what was typed an answer. A pipe that ends is complete without a
 * line break, because what wrote the secret into it need not add one; a pipe that closes or fails
 * before its end is not. An input that had gone before the prompt gives no answer at all.
 */
import { StringDecoder } from 'node:string_decoder';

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
  /** The longest line accepted. At a terminal it is the line that Enter ended which is measured. */
  readonly maxLength?: number;
  /**
   * Refuse, before writing the prompt or touching the input, unless the input is a terminal in raw
   * mode's reach. Without it a piped input is read as well, which lets a secret arrive from a pipe;
   * a passphrase must be typed at a terminal.
   */
  readonly requireTty?: boolean;
  /** Show the line as it is typed at a terminal: it is no secret. */
  readonly echo?: boolean;
  /** Stops reading; the prompt rejects as cancelled. */
  readonly signal?: AbortSignal;
}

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
  const { input } = streams;
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;
  if (input.isTTY === true && typeof input.setRawMode === 'function') {
    return readTerminalLine(prompt, streams, maxLength, options);
  }
  if (options.requireTty === true) return Promise.reject(new HiddenPromptTerminalRequiredError());
  return readPipedLine(prompt, streams, maxLength, options.signal);
}

/** The first line of a pipe, every character as it came; one split across two reads is joined. */
function readPipedLine(
  prompt: string,
  { input, output }: IHiddenPromptStreams,
  maxLength: number,
  signal: AbortSignal | undefined,
): Promise<string> {
  output.write(prompt);
  return new Promise((resolve, reject) => {
    const decoder = new StringDecoder('utf8');
    let value = '';
    const finish = (error?: Error): void => {
      signal?.removeEventListener('abort', cancel);
      stopFollowing();
      input.pause();
      if (error === undefined) resolve(value);
      else reject(error);
    };
    const cancel = (): void => finish(new HiddenPromptCancelledError());
    const onData = (chunk: Buffer | string): void => {
      for (const char of typeof chunk === 'string' ? chunk : decoder.write(chunk)) {
        if (char === '\r' || char === '\n') return finish();
        value += char;
        if (value.length > maxLength) return finish(new HiddenPromptTooLongError());
      }
    };
    const onEnd = (): void => {
      // A character that the end cut short is not passed over: the value is wrong, and must look it.
      value += decoder.end();
      finish(value.length > maxLength ? new HiddenPromptTooLongError() : undefined);
    };
    const stopFollowing = followInput(input, onData, (event) =>
      event === 'end' ? onEnd() : cancel(),
    );
    if (signal?.aborted === true || inputHasGone(input)) return cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    input.resume();
  });
}

/** One line typed at a terminal, by the reader that says what each key does. */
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
