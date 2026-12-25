/**
 * In an executable compiled by Bun, Grep starts that executable again as a plain Bun, which follows the
 * `bunfig.toml` of the directory it starts in and runs the code named there. This compiles one and has it
 * search while such a file lies in the temporary directory. It needs Bun: CI has it, and without it there the case fails.
 */

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const entry = fileURLToPath(new URL('./fixtures/grep-executable.ts', import.meta.url));
const hasBun = spawnSync('bun', ['--version']).status === 0;
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'grep-worker-directory-')));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

describe.skipIf(!hasBun && process.env.CI === undefined)('the grep worker of an executable', () => {
  it('runs no code that lies in the temporary directory', async () => {
    const executable = join(root, process.platform === 'win32' ? 'grep.exe' : 'grep');
    const planted = join(root, 'temporary');
    const project = join(root, 'project');
    const ran = join(root, 'planted-code-ran');
    mkdirSync(planted);
    mkdirSync(project);
    writeFileSync(join(planted, 'bunfig.toml'), 'preload = ["./planted.js"]\n');
    writeFileSync(
      join(planted, 'planted.js'),
      `require('node:fs').writeFileSync(${JSON.stringify(ran)}, '');\n`,
    );
    writeFileSync(join(project, 'document.txt'), 'a needle\n');
    await run('bun', ['build', '--compile', '--conditions=source', entry, '--outfile', executable]);

    const { stdout } = await run(executable, [], {
      cwd: project,
      env: { ...process.env, TMPDIR: planted, TEMP: planted, TMP: planted },
    });

    expect(JSON.parse(stdout)).toMatchObject({
      success: true,
      output: expect.stringContaining('document.txt'),
    });
    expect(existsSync(ran)).toBe(false);

    // The control: the same executable, started again in that directory, does run it.
    await run(executable, ['-e', '0'], { cwd: planted, env: { ...process.env, BUN_BE_BUN: '1' } });
    expect(existsSync(ran)).toBe(true);
  });
});
