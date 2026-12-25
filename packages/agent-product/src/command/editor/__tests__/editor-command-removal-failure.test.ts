/**
 * The `/editor` buffer is removed once the composed message has been read. A removal that fails then
 * must not cost the message: it is returned, and the folder goes with the process, through the
 * removal that was registered for its exit when the buffer was made.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const editorModule = pathToFileURL(
  fileURLToPath(new URL('../editor-command.ts', import.meta.url)),
).href;

let base: string;
let hostParent: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'editor-removal-')));
  hostParent = join(base, 'state', 'editor');
});

afterEach(() => {
  // A run that failed may have left its folder closed to writing; it is opened so it can go.
  for (const name of existsSync(hostParent) ? readdirSync(hostParent) : []) {
    chmodSync(join(hostParent, name), 0o700);
  }
  rmSync(base, { recursive: true, force: true });
});

// A folder is closed to writing through its mode, which Windows does not have and an administrator
// is not held to.
const modesBind = process.platform !== 'win32' && process.getuid?.() !== 0;

describe.skipIf(!modesBind)('/editor when its buffer folder cannot be removed', () => {
  it('returns the composed message, and the folder goes when the process ends', () => {
    // An editor that saves and leaves its folder closed to writing: nothing in it can be removed.
    const editor = join(base, 'closing-editor.cjs');
    writeFileSync(
      editor,
      [
        "const fs = require('node:fs');",
        "const path = require('node:path');",
        "fs.writeFileSync(process.argv[2], 'composed message');",
        'fs.chmodSync(path.dirname(process.argv[2]), 0o500);',
      ].join('\n'),
    );
    const script = [
      "import { chmodSync, readdirSync } from 'node:fs';",
      "import { join } from 'node:path';",
      `import { executeEditorCommand } from ${JSON.stringify(editorModule)};`,
      'const host = {',
      '  canHandoffTerminal: () => true,',
      '  getCwd: () => process.cwd(),',
      '  runWithTerminal: async (run) => run(),',
      '};',
      'const parent = process.argv[1];',
      "const result = await executeEditorCommand(host, 'a draft', join(parent, 'product-editor-'));",
      'const left = readdirSync(parent);',
      // What stood in the way is gone before the process ends, so the removal at its exit can work.
      'for (const name of left) chmodSync(join(parent, name), 0o700);',
      'process.stdout.write(JSON.stringify({ result, left: left.length }));',
    ].join('\n');

    const child = spawnSync(
      process.execPath,
      ['--import', tsx, '--conditions=source', '--input-type=module', '-e', script, hostParent],
      {
        encoding: 'utf8',
        timeout: 30_000,
        env: { ...process.env, VISUAL: '', EDITOR: `${process.execPath} ${editor}` },
      },
    );

    expect(child.status, child.stderr).toBe(0);
    expect(JSON.parse(child.stdout)).toEqual({
      result: { message: 'composed message', success: true, data: { content: 'composed message' } },
      left: 1,
    });
    expect(readdirSync(hostParent)).toEqual([]);
  }, 30_000);
});
