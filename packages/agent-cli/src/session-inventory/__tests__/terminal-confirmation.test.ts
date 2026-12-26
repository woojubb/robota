import { PassThrough } from 'node:stream';

import { expect, it } from 'vitest';

import { openSecureTerminal } from '../../secure/secure-terminal.js';
import { confirmAtTerminal } from '../terminal-confirmation.js';

/** Asks on a Windows console, which has no `/dev/tty`, and types `keys` once the question is there, or does that to the input. */
async function answer(
  keys: string | ((input: PassThrough) => void),
  { isTTY = true, question = 'Attach to the session.' } = {},
): Promise<{ yes: boolean | undefined; shown: string }> {
  const input = Object.assign(new PassThrough(), { isTTY, setRawMode: () => undefined });
  let shown = '';
  const output = Object.assign(new PassThrough(), { isTTY: true });
  output.on('data', (chunk: Buffer) => {
    const asked = shown.includes('Sure? ');
    shown += chunk.toString();
    if (asked || !shown.includes('Sure? ')) return;
    if (typeof keys === 'string') input.write(keys);
    // The read begins in the turn that writes the prompt, so it waits by now.
    else setImmediate(() => keys(input));
  });
  const yes = await confirmAtTerminal(question, 'Sure? ', () =>
    openSecureTerminal({ platform: 'win32', console: { input, output } }),
  );
  return { yes, shown };
}

it('takes a yes that is typed under the question on a Windows console', async () => {
  expect(await answer('yes\r')).toEqual({
    yes: true,
    shown: 'Attach to the session.\r\nSure? yes\r\n',
  });
});

it('shows the lines of a question without the control sequences in them', async () => {
  const question = 'Attach to \u001b[2Kthe session.\r\nIt \u009b8mstays.';
  expect((await answer('no\r', { question })).shown).toBe(
    'Attach to the session.\r\nIt stays.\r\nSure? no\r\n',
  );
});

it.each([
  ['another answer', 'no\r'],
  ['an empty line', '\r'],
])('takes %s as a no', async (_name, keys) => {
  expect((await answer(keys)).yes).toBe(false);
});

it.each([
  ['Ctrl-C', 'ye\u0003'],
  ['Ctrl-D', '\u0004'],
])('takes %s as no answer', async (_name, keys) => {
  expect((await answer(keys)).yes).toBeUndefined();
});

it.each([['end'], ['close'], ['error']])(
  'takes a terminal that goes away with %s before Enter as no answer',
  async (event) => {
    const leave = (input: PassThrough): void => {
      input.emit('data', 'yes');
      input.emit(event, new Error('the terminal is gone'));
      // Of no use to a question that has ended; one that still waits takes this line, and the case fails.
      input.emit('data', '\r');
    };
    expect((await answer(leave)).yes).toBeUndefined();
  },
);

it('takes no answer from a pipe, and asks nothing there', async () => {
  expect(await answer('yes\r', { isTTY: false })).toEqual({ yes: undefined, shown: '' });
});
