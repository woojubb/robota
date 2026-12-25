import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkPathWithinCwd } from '../builtins/path-guard.js';

describe('checkPathWithinCwd', () => {
  const cwd = '/project/root';

  // A guard with no configured boundary refuses. Treating that as "no objection" would let a
  // rootless `Read` return `/etc/hostname`.
  it('REFUSES when cwd is not set', () => {
    const error = checkPathWithinCwd('/etc/passwd', undefined);
    expect(error).toBeDefined();
    expect(error).toMatch(/no containment root/i);
  });

  it('returns undefined for path inside cwd', () => {
    expect(checkPathWithinCwd('/project/root/src/index.ts', cwd)).toBeUndefined();
  });

  it('returns undefined for deeply nested path inside cwd', () => {
    expect(checkPathWithinCwd('/project/root/a/b/c/d.ts', cwd)).toBeUndefined();
  });

  it('returns error JSON for path outside cwd', () => {
    const result = checkPathWithinCwd('/etc/passwd', cwd);
    expect(result).not.toBeUndefined();
    const parsed = JSON.parse(result!);
    expect(parsed.success).toBe(false);
    expect(parsed.error).toMatch(/outside the working directory/);
  });

  it('returns error JSON for path with traversal', () => {
    const result = checkPathWithinCwd('/project/other/file.ts', cwd);
    expect(result).not.toBeUndefined();
    const parsed = JSON.parse(result!);
    expect(parsed.success).toBe(false);
  });

  it('returns error JSON for home directory path', () => {
    const homeFile = join(tmpdir(), 'secret.txt');
    const result = checkPathWithinCwd(homeFile, cwd);
    expect(result).not.toBeUndefined();
  });

  it('returns undefined for cwd itself', () => {
    expect(checkPathWithinCwd('/project/root', cwd)).toBeUndefined();
  });

  it('blocks path that is a prefix match but not a child (path traversal via prefix)', () => {
    const result = checkPathWithinCwd('/project/root-other/file.ts', cwd);
    expect(result).not.toBeUndefined();
    const parsed = JSON.parse(result!);
    expect(parsed.success).toBe(false);
  });
});

/**
 * The guard is the ONLY sandbox boundary for `Read`/`Write`/`Edit` when no provider sandbox
 * is injected (see `ICodingPackOptions.cwd` in `agent-product`). It compared `path.resolve()` output,
 * which performs pure lexical normalization and does NOT resolve symlinks — so a symlink *inside* the
 * working directory pointing outside it satisfied `startsWith(cwd + sep)` while `readFile`/`writeFile`
 * followed the link to the real target. A symlink is ordinary committed git content, so merely cloning
 * an untrusted repository and pointing the agent at it was enough to arm this.
 *
 * These tests use the REAL filesystem: the previous suite only ever passed fictional path strings, which
 * is precisely why the hole survived — a lexical-only test can never observe a symlink.
 */
describe('checkPathWithinCwd — symlink containment', () => {
  let root: string;
  let workdir: string;
  let outside: string;
  let fileLinkRefused = false;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'path-guard-')));
    workdir = join(root, 'workdir');
    outside = join(root, 'outside');
    mkdirSync(workdir, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'top-secret');
    // an ordinary committed-symlink shape: a link inside the workdir escaping to a sibling tree
    // (on Windows a junction, which unlike a symbolic link any account may create)
    symlinkSync(outside, join(workdir, 'escape'), 'junction');
    try {
      symlinkSync(join(outside, 'secret.txt'), join(workdir, 'secret-link.txt'));
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM')
        throw error;
      fileLinkRefused = true;
    }
  });
  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('blocks reading through a symlinked DIRECTORY that escapes cwd', () => {
    const result = checkPathWithinCwd(join(workdir, 'escape', 'secret.txt'), workdir);
    expect(result).not.toBeUndefined();
    expect(JSON.parse(result!).success).toBe(false);
  });

  it('blocks a symlinked FILE whose target is outside cwd', ({ skip }) => {
    skip(
      fileLinkRefused,
      'Windows lets only a privileged account link a file, and no junction can',
    );
    const result = checkPathWithinCwd(join(workdir, 'secret-link.txt'), workdir);
    expect(result).not.toBeUndefined();
    expect(JSON.parse(result!).success).toBe(false);
  });

  it('blocks WRITING a new file through an escaping symlinked directory', () => {
    // write/edit tools pass paths that do not exist yet — the guard must still canonicalize the parent
    const result = checkPathWithinCwd(join(workdir, 'escape', 'planted.sh'), workdir);
    expect(result).not.toBeUndefined();
    expect(JSON.parse(result!).success).toBe(false);
  });

  it('still ALLOWS a real file inside cwd', () => {
    writeFileSync(join(workdir, 'ok.txt'), 'fine');
    expect(checkPathWithinCwd(join(workdir, 'ok.txt'), workdir)).toBeUndefined();
  });

  it('still ALLOWS a not-yet-created file inside cwd (write/edit path)', () => {
    expect(checkPathWithinCwd(join(workdir, 'nested', 'new.txt'), workdir)).toBeUndefined();
  });

  it('still ALLOWS cwd itself when cwd is reached through a symlink (e.g. /tmp on macOS)', () => {
    // `mkdtemp(tmpdir())` is itself behind a symlink on macOS (/tmp -> /private/tmp); canonicalizing
    // both sides must not turn that into a spurious denial.
    expect(checkPathWithinCwd(workdir, workdir)).toBeUndefined();
  });
});
