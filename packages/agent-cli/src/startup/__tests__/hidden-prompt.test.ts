import { once } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  HiddenPromptCancelledError,
  HiddenPromptTerminalRequiredError,
  HiddenPromptTooLongError,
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

    it.each([
      ['drops an arrow key', ['sec\u001b[Dret\r'], 'secret'],
      ['drops an arrow key whose sequence comes in two reads', ['sec\u001b', '[Dret\r'], 'secret'],
      [
        'drops the marks a terminal puts around a paste',
        ['\u001b[200~secret\u001b[201~\r'],
        'secret',
      ],
      ['drops an arrow key after a press of Escape', ['sec\u001b\u001b[Dret\r'], 'secret'],
      ['drops an arrow key after Alt and a bracket', ['sec\u001b[\u001b[Dret\r'], 'secret'],
      ['drops a function key as the Linux console sends it', ['sec\u001b[[Aret\r'], 'secret'],
      ['drops a key pressed with Alt', ['sec\u001bbret\r'], 'secret'],
      ['drops a tab and another control character', ['sec\t\u0001ret\r'], 'secret'],
      ['starts the line again at ctrl-U', ['abc\u0015secret\r'], 'secret'],
      ['takes back a whole character at backspace', ['secret\u{1f511}\u007f\r'], 'secret'],
    ])('%s', async (_what, chunks, line) => {
      const { input } = terminalInput();
      const { output, text } = capturedOutput();
      const reading = promptHiddenLine('Secret: ', { input, output }, options);
      for (const chunk of chunks) input.emit('data', chunk);
      await expect(reading).resolves.toBe(line);
      expect(text()).toBe('Secret: \r\n');
    });

    it('joins a character whose bytes come in two reads', async () => {
      const { input } = terminalInput();
      const { output } = capturedOutput();
      const reading = promptHiddenLine('Secret: ', { input, output }, options);
      const bytes = Buffer.from('\u20ac\r');
      input.emit('data', bytes.subarray(0, 1));
      input.emit('data', bytes.subarray(1));
      await expect(reading).resolves.toBe('\u20ac');
    });

    it('measures the line that Enter ended, so one that was too long can be shortened first', async () => {
      const { input } = terminalInput();
      const { output } = capturedOutput();
      const limited = { ...options, maxLength: 4 };
      const shortened = promptHiddenLine('Secret: ', { input, output }, limited);
      input.emit('data', 'abcde\u007f\r');
      await expect(shortened).resolves.toBe('abcd');

      const tooLong = promptHiddenLine('Secret: ', { input, output }, limited);
      input.emit('data', 'abcde\r');
      await expect(tooLong).rejects.toBeInstanceOf(HiddenPromptTooLongError);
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

    it('joins a character whose bytes come in two reads', async () => {
      const input: TInput = new PassThrough();
      const { output } = capturedOutput();
      const reading = promptHiddenLine('Client secret: ', { input, output });
      const bytes = Buffer.from('\u20ac\n');
      input.emit('data', bytes.subarray(0, 1));
      input.emit('data', bytes.subarray(1));
      await expect(reading).resolves.toBe('\u20ac');
    });

    it('does not pass over a character that the end of the pipe cut short', async () => {
      const input: TInput = new PassThrough();
      const { output } = capturedOutput();
      const reading = promptHiddenLine('Client secret: ', { input, output });
      input.emit('data', Buffer.from('s3cret\u20ac').subarray(0, -1));
      input.emit('end');
      await expect(reading).resolves.toBe('s3cret\ufffd');
    });

    it('takes what would be a key at a terminal as it is', async () => {
      const { output } = capturedOutput();
      const secret = 'a\u001b[Db\u0015c\u0003d\u0004e\u007ff\bg\th';
      await expect(
        promptHiddenLine('Client secret: ', { input: pipedInput(`${secret}\n`), output }),
      ).resolves.toBe(secret);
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
