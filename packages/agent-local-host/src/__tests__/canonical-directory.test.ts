// @runs-on win32 (and Linux): a directory has two spellings on Windows alone.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createNodeWorkspaceIdentityResolver } from '@robota-sdk/agent-framework/node';
import { afterEach, describe, expect, it } from 'vitest';

import { canonicalDirectory } from '../canonical-directory.js';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'canonical-directory-'));
  directories.push(directory);
  return directory;
}

/** The 8.3 short name of a directory, or undefined where its volume keeps none. */
function shortSpelling(directory: string): string | undefined {
  const short = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:SPELLED_PATH).ShortPath',
  ], { encoding: 'utf8', env: { ...process.env, SPELLED_PATH: directory } }).trim();
  return short.includes('~') ? short : undefined;
}

describe('the one spelling of a directory', () => {
  it('is the root its workspace identity names, however the directory was reached', () => {
    const base = temporaryDirectory();
    const project = join(base, 'project');
    mkdirSync(project);
    execFileSync('git', ['init', '--quiet'], { cwd: project });
    const link = join(base, 'link');
    // A junction is the directory link a Windows user may make without a privilege.
    symlinkSync(project, link, 'junction');
    const { worktreeRoot } = createNodeWorkspaceIdentityResolver().resolve(project);

    expect(canonicalDirectory(project)).toBe(worktreeRoot);
    expect(canonicalDirectory(link)).toBe(worktreeRoot);
  });

  it.runIf(process.platform === 'win32')('is the long name for a directory opened by its 8.3 short name', ({ skip }) => {
    const directory = join(temporaryDirectory(), 'a directory with a long name');
    mkdirSync(directory);
    const short = shortSpelling(directory);
    if (short === undefined) return skip('This volume keeps no 8.3 short names.');

    expect(canonicalDirectory(short)).toBe(canonicalDirectory(directory));
    expect(canonicalDirectory(short)).toMatch(/a directory with a long name$/u);
  });

  it('is refused for a path that does not exist', () => {
    expect(() => canonicalDirectory(join(temporaryDirectory(), 'missing'))).toThrow(/ENOENT/u);
  });
});
