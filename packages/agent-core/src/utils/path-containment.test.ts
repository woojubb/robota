import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isPathInside, resolveTrustedExecutionRoot } from './path-containment.js';

let fixtureRoot: string;
let executionRoot: string;

beforeAll(() => {
  fixtureRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'trusted-root-')));
  executionRoot = join(fixtureRoot, 'project');
  mkdirSync(executionRoot);
  writeFileSync(join(fixtureRoot, 'not-a-directory'), 'x');
  // A junction needs no privilege on Windows; elsewhere the type is ignored.
  symlinkSync(executionRoot, join(fixtureRoot, 'project-link'), 'junction');
});

afterAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true });
});

describe('resolveTrustedExecutionRoot', () => {
  it('returns the canonical real path for an existing absolute directory', () => {
    expect(resolveTrustedExecutionRoot(join(fixtureRoot, 'project-link'))).toBe(
      realpathSync.native(executionRoot),
    );
  });

  it('refuses invalid roots with diagnostics that name the violated invariant', () => {
    const cases: ReadonlyArray<readonly [unknown, string]> = [
      [undefined, 'string'],
      ['', 'non-empty'],
      ['relative/project', 'absolute'],
      [join(fixtureRoot, 'missing'), 'existing'],
      [join(fixtureRoot, 'not-a-directory'), 'directory'],
    ];

    for (const [input, expected] of cases) {
      expect(() => resolveTrustedExecutionRoot(input)).toThrow(expected);
    }
  });
});

it('recognizes a file under a filesystem root as inside that root', () => {
  expect(isPathInside(parse(fixtureRoot).root, join(fixtureRoot, 'not-a-directory'))).toBe(true);
});

describe.runIf(process.platform === 'win32')('a directory with an 8.3 short name', () => {
  /** The short name Windows gives a directory, or undefined where its volume keeps none. */
  function shortSpelling(directory: string): string | undefined {
    const short = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:SPELLED_PATH).ShortPath',
      ],
      { encoding: 'utf8', env: { ...process.env, SPELLED_PATH: directory } },
    ).trim();
    return short.includes('~') ? short : undefined;
  }

  it('is the same root in either spelling, for a file that exists and for one to be written', ({
    skip,
  }) => {
    const root = join(fixtureRoot, 'a project with a long name');
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'file.txt'), 'x');
    const short = shortSpelling(root);
    if (short === undefined) return skip('This volume keeps no 8.3 short names.');

    for (const [inside, spelled] of [
      [root, short],
      [short, root],
    ] as const) {
      expect(isPathInside(inside, join(spelled, 'file.txt'))).toBe(true);
      expect(isPathInside(inside, join(spelled, 'new', 'file.txt'))).toBe(true);
      expect(isPathInside(inside, join(spelled, '..', 'not-a-directory'))).toBe(false);
    }
    expect(resolveTrustedExecutionRoot(short)).toBe(root);
  });
});
