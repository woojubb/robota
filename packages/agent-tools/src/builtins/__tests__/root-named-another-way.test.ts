/**
 * A file of the working directory is the same file when its path names that directory another way than
 * the tool was given it: through a link, or on Windows by an 8.3 short name.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createEditTool } from '../edit-tool.js';
import { createReadTool } from '../read-tool.js';
import { createWriteTool } from '../write-tool.js';

let base: string;
/** The working directory, in the spelling the file system has for it. */
let root: string;
let link: string;
/** As the platform spells its temporary directory: through a link on macOS, by a short name on Windows. */
let asGiven: string;

beforeEach(() => {
  const temporary = mkdtempSync(join(tmpdir(), 'root-spelling-'));
  base = realpathSync.native(temporary);
  root = join(base, 'root');
  asGiven = join(temporary, 'root');
  link = join(base, 'link');
  mkdirSync(join(root, 'inner'), { recursive: true });
  writeFileSync(join(root, 'inner', 'note.txt'), 'alpha');
  // A junction is the directory link a Windows user may make without a privilege.
  symlinkSync(root, link, 'junction');
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

async function invoke(
  tool: { execute: (args: never) => Promise<unknown> },
  args: object,
): Promise<{ success: boolean; output: string; error?: string }> {
  const result = (await tool.execute(args as never)) as { data: string };
  return JSON.parse(result.data) as { success: boolean; output: string; error?: string };
}

describe.each([
  ['a link to it', () => link],
  ['the temporary directory as given', () => asGiven],
])('a path that names the working directory by %s', (_label, spelled) => {
  it('reads, edits and writes the file', async () => {
    const named = spelled();
    const filePath = join(named, 'inner', 'note.txt');

    const read = await invoke(createReadTool({ cwd: root }), { filePath });
    expect(read.error).toBeUndefined();
    expect(read.output).toContain('alpha');

    const edited = await invoke(createEditTool({ cwd: root }), {
      filePath,
      oldString: 'alpha',
      newString: 'beta',
    });
    expect(edited.error).toBeUndefined();
    expect(readFileSync(join(root, 'inner', 'note.txt'), 'utf8')).toBe('beta');

    const written = await invoke(createWriteTool({ cwd: root }), {
      filePath: join(named, 'inner', 'new.txt'),
      content: 'gamma',
    });
    expect(written.error).toBeUndefined();
    expect(readFileSync(join(root, 'inner', 'new.txt'), 'utf8')).toBe('gamma');
  });

  it.each([
    ['to a directory of it', 'inner'],
    ['back to it', '.'],
  ])('still writes through no link below the working directory, %s', async (_where, leadsTo) => {
    symlinkSync(join(root, leadsTo), join(root, 'alias'), 'junction');

    const written = await invoke(createWriteTool({ cwd: root }), {
      filePath: join(spelled(), 'alias', 'through-a-link.txt'),
      content: 'through a link',
    });

    expect(written.success).toBe(false);
    expect(existsSync(join(root, leadsTo, 'through-a-link.txt'))).toBe(false);
  });

  it('still refuses a file beside the working directory', async () => {
    const named = spelled();
    writeFileSync(join(base, 'beside.txt'), 'outside');

    const written = await invoke(createWriteTool({ cwd: root }), {
      filePath: join(named, '..', 'beside.txt'),
      content: 'changed',
    });

    expect(written.error).toMatch(/outside the working directory/u);
    expect(readFileSync(join(base, 'beside.txt'), 'utf8')).toBe('outside');
  });
});
