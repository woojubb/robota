import { once } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  HiddenPromptCancelledError,
  HiddenPromptTerminalRequiredError,
  promptHiddenLine,
} from '../hidden-prompt.js';

type TInput = PassThrough & { isTTY?: boolean; setRawMode?: (raw: boolean) => void };

function pipedInput(text: string): TInput {
  const input: TInput = new PassThrough();
  input.end(text);
  return input;
}

function terminalInput(input: TInput = new PassThrough()): { input: TInput; rawModes: boolean[] } {
  const rawModes: boolean[] = [];
  input.isTTY = true;
  input.setRawMode = (raw) => {
    rawModes.push(raw);
  };
  return { input, rawModes };
}

function capturedOutput(): { output: PassThrough; text: () => string } {
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk.toString()));
  return { output, text: () => chunks.join('') };
}

describe('promptHiddenLine', () => {
  it('reads the first line of a piped input by default, so a script can feed a client secret', async () => {
    const { output } = capturedOutput();
    await expect(
      promptHiddenLine('Client secret: ', { input: pipedInput('s3cret\nignored\n'), output }),
    ).resolves.toBe('s3cret');
  });

  describe('requireTty', () => {
    it('refuses a piped input before writing the prompt or reading a byte', async () => {
      const input = pipedInput('hunter2hunter2\n');
      const resume = vi.spyOn(input, 'resume');
      const { output, text } = capturedOutput();

      await expect(
        promptHiddenLine('Passphrase: ', { input, output }, { requireTty: true }),
      ).rejects.toBeInstanceOf(HiddenPromptTerminalRequiredError);

      expect(text()).toBe('');
      expect(resume).not.toHaveBeenCalled();
      expect(input.listenerCount('data')).toBe(0);
      expect(input.read()?.toString()).toBe('hunter2hunter2\n');
    });

    it('reads from a terminal in raw mode without echoing what is typed', async () => {
      const { input, rawModes } = terminalInput();
      const { output, text } = capturedOutput();
      const reading = promptHiddenLine('Passphrase: ', { input, output }, { requireTty: true });

      input.write('wrong');
      input.write('\u007f\u007f\u007f\u007f\u007f');
      input.write('right passphrase\r');

      await expect(reading).resolves.toBe('right passphrase');
      expect(rawModes).toEqual([true, false]);
      expect(text()).toBe('Passphrase: \r\n');
    });

    it('rejects a ctrl-C as a cancellation', async () => {
      const { input } = terminalInput();
      const { output } = capturedOutput();
      const reading = promptHiddenLine('Passphrase: ', { input, output }, { requireTty: true });
      input.write('abc\u0003');
      await expect(reading).rejects.toBeInstanceOf(HiddenPromptCancelledError);
      await expect(reading).rejects.toThrow('Cancelled.');
    });
  });

  describe.each([
    ['the terminal it requires', { requireTty: true }],
    ['a terminal it does not require', {}],
  ])('at %s, where only Enter ends a line', (_name, options) => {
    it('takes the line that Enter ended', async () => {
      const { input, rawModes } = terminalInput();
      const { output } = capturedOutput();
      const reading = promptHiddenLine('Secret: ', { input, output }, options);
      input.emit('data', 's3cret\r');
      await expect(reading).resolves.toBe('s3cret');
      expect(rawModes).toEqual([true, false]);
      expect(['data', 'end', 'close', 'error'].map((event) => input.listenerCount(event))).toEqual(
        ['data', 'end', 'close', 'error'].map((event) => new PassThrough().listenerCount(event)),
      );
    });

    it('rejects a ctrl-D after half a line as a cancellation', async () => {
      const { input } = terminalInput();
      const { output } = capturedOutput();
      const reading = promptHiddenLine('Secret: ', { input, output }, options);
      input.emit('data', 'half\u0004');
      await expect(reading).rejects.toBeInstanceOf(HiddenPromptCancelledError);
    });

    it.each([['end'], ['close'], ['error']])(
      'rejects as a cancellation when the terminal emits %s, and leaves no reader behind',
      async (event) => {
        const { input, rawModes } = terminalInput();
        const { output } = capturedOutput();
        const reading = promptHiddenLine('Secret: ', { input, output }, options);
        const outcome = reading.catch((error: unknown) => error);
        input.emit('data', 'half a secret');
        input.emit(event, new Error('the terminal is gone'));
        // Of no use to a read that has ended; one that still waits takes this line, and the case fails.
        input.emit('data', '\r');
        expect(await outcome).toBeInstanceOf(HiddenPromptCancelledError);
        expect(rawModes).toEqual([true, false]);
        expect(input.listenerCount('data')).toBe(0);
        // A lost terminal can report its error after its end; without a listener this would throw.
        input.emit('error', new Error('the terminal is gone'));
      },
    );

    it.each([
      // Not destroyed after its end, so that the end alone is what says that it has gone.
      ['ended', 'end', { autoDestroy: false }, (input: TInput) => input.resume().end()],
      ['was closed', 'close', {}, (input: TInput) => input.destroy()],
    ])(
      'refuses a terminal that %s before the question',
      async (_how, event, streamOptions, leave) => {
        const { input } = terminalInput(new PassThrough(streamOptions));
        const { output } = capturedOutput();
        const gone = once(input, event);
        leave(input);
        await gone;
        const reading = promptHiddenLine('Secret: ', { input, output }, options);
        const outcome = reading.catch((error: unknown) => error);
        input.emit('data', 'late\r');
        expect(await outcome).toBeInstanceOf(HiddenPromptCancelledError);
      },
    );
  });

  describe('from a pipe', () => {
    it('takes what was piped in without a line break once the pipe ends', async () => {
      const { output } = capturedOutput();
      await expect(
        promptHiddenLine('Client secret: ', { input: pipedInput('s3cret'), output }),
      ).resolves.toBe('s3cret');
    });

    it.each([['close'], ['error']])(
      'rejects as a cancellation when the pipe emits %s before its end',
      async (event) => {
        const input: TInput = new PassThrough();
        const { output } = capturedOutput();
        const reading = promptHiddenLine('Client secret: ', { input, output });
        const outcome = reading.catch((error: unknown) => error);
        input.emit('data', 'half a secret');
        input.emit(event, new Error('the pipe broke'));
        input.emit('data', '\n');
        expect(await outcome).toBeInstanceOf(HiddenPromptCancelledError);
        expect(input.listenerCount('data')).toBe(0);
      },
    );

    it('refuses a second question once the pipe has ended', async () => {
      const input: TInput = new PassThrough({ autoDestroy: false });
      const { output } = capturedOutput();
      input.end('s3cret');
      await expect(promptHiddenLine('Client secret: ', { input, output })).resolves.toBe('s3cret');
      const outcome = promptHiddenLine('Redirect URL: ', { input, output }).catch(
        (error: unknown) => error,
      );
      input.emit('data', 'late\n');
      expect(await outcome).toBeInstanceOf(HiddenPromptCancelledError);
    });
  });

  it('rejects an aborted signal as a cancellation', async () => {
    const { input } = terminalInput();
    const { output } = capturedOutput();
    const controller = new AbortController();
    const reading = promptHiddenLine('x: ', { input, output }, { signal: controller.signal });
    controller.abort();
    await expect(reading).rejects.toBeInstanceOf(HiddenPromptCancelledError);
  });
});
