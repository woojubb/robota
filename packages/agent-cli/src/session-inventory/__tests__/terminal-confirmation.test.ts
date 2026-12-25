import { PassThrough } from 'node:stream';

import { expect, it } from 'vitest';

import { openSecureTerminal } from '../../secure/secure-terminal.js';
import { confirmAtTerminal } from '../terminal-confirmation.js';

/** Asks on a Windows console, which has no `/dev/tty`, and types `keys` once the question is there. */
async function answer(keys: string, isTTY = true): Promise<{ yes: boolean; shown: string }> {
  const input = Object.assign(new PassThrough(), { isTTY, setRawMode: () => undefined });
  let shown = '';
  const output = Object.assign(new PassThrough(), { isTTY: true });
  output.on('data', (chunk: Buffer) => {
    const asked = shown.includes('Sure? ');
    shown += chunk.toString();
    if (!asked && shown.includes('Sure? ')) input.write(keys);
  });
  const yes = await confirmAtTerminal('Attach to the session.', 'Sure? ', () =>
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

it.each([
  ['another answer', 'no\r'],
  ['an empty line', '\r'],
  ['Ctrl-C', 'ye\u0003'],
])('takes %s as a no', async (_name, keys) => {
  expect((await answer(keys)).yes).toBe(false);
});

it('takes no answer from a pipe, and asks nothing there', async () => {
  expect(await answer('yes\r', false)).toEqual({ yes: false, shown: '' });
});
