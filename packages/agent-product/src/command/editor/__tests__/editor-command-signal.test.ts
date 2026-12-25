/**
 * The `/editor` buffer is the message being composed. A terminal that hangs up while the editor is
 * open ends the process without reaching the command's own cleanup, and the buffer must still go.
 */
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { runEditorProcess } from './editor-process.js';

let base: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'editor-signal-')));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe.skipIf(process.platform === 'win32')('/editor when the terminal hangs up', () => {
  it('removes the open buffer and the process still dies by the hangup', async ({ signal }) => {
    const hostParent = join(base, 'state', 'editor');
    const script = [
      "import { join } from 'node:path';",
      'const host = {',
      '  canHandoffTerminal: () => true,',
      '  getCwd: () => process.cwd(),',
      // Like a real editor child, something keeps the event loop alive while the buffer is open.
      '  runWithTerminal: async () => {',
      '    setInterval(() => {}, 1000);',
      "    process.kill(process.pid, 'SIGHUP');",
      '    await new Promise(() => {});',
      '  },',
      '};',
      "await executeEditorCommand(host, 'an unsent draft', join(process.argv[1], 'product-editor-'));",
    ].join('\n');

    const child = await runEditorProcess(signal, script, hostParent);

    expect(child.signal, child.stderr).toBe('SIGHUP');
    expect(existsSync(hostParent)).toBe(true);
    expect(readdirSync(hostParent)).toEqual([]);
  });
});
