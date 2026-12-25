import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGrepTool } from '../builtins/grep-tool.js';
import { NO_DEADLINE } from './grep-timers.js';

interface IGrepResult {
  success: boolean;
  output: string;
  error?: string;
}

/** Run the Grep tool on `root` and return the matched files as root-relative, sorted paths. */
async function matchedFiles(root: string, args: Record<string, unknown>): Promise<string[]> {
  const tool = createGrepTool({ cwd: root, timers: NO_DEADLINE });
  const wrapper = await tool.execute({ pattern: 'needle', path: root, ...args } as Parameters<
    typeof tool.execute
  >[0]);
  const data = (wrapper as { data: unknown }).data;
  const result = (typeof data === 'string' ? JSON.parse(data) : data) as IGrepResult;
  expect(result.success).toBe(true);
  if (result.output === '(no matches)') return [];
  return result.output
    .split('\n')
    .map((line) => relative(root, line).replaceAll('\\', '/'))
    .sort();
}

describe('Grep glob forms', () => {
  let root: string;

  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'grep-glob-forms-')));
    const files: Record<string, string> = {
      'a.ts': 'needle\n',
      'b.tsx': 'needle\n',
      'c.md': 'needle\n',
      'src/d.ts': 'needle\n',
      'src/e.tsx': 'needle\n',
      'src/deep/f.ts': 'needle\n',
      'packages/one/src/g.ts': 'needle\n',
      'packages/two/src/h.ts': 'needle\n',
      'packages/two/src/nested/i.ts': 'needle\n',
      '__tests__/j.ts': 'needle\n',
      'src/__tests__/k.ts': 'needle\n',
      'src/__tests__/k.md': 'needle\n',
      '.github/workflows/l.yml': 'needle\n',
      '.github/m.ts': 'needle\n',
    };
    for (const [file, content] of Object.entries(files)) {
      const full = join(root, file);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content);
    }
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('a glob without a folder part matches the file name in any folder', async () => {
    expect(await matchedFiles(root, { glob: '*.ts' })).toEqual([
      '.github/m.ts',
      '__tests__/j.ts',
      'a.ts',
      'packages/one/src/g.ts',
      'packages/two/src/h.ts',
      'packages/two/src/nested/i.ts',
      'src/__tests__/k.ts',
      'src/d.ts',
      'src/deep/f.ts',
    ]);
  });

  it('brace alternatives select each listed extension', async () => {
    expect(await matchedFiles(root, { glob: '*.{ts,tsx}' })).toEqual(
      expect.arrayContaining(['a.ts', 'b.tsx', 'src/e.tsx', 'src/d.ts']),
    );
    expect(await matchedFiles(root, { glob: '*.{ts,tsx}' })).not.toContain('c.md');
  });

  it('nested braces expand into every alternative', async () => {
    expect(await matchedFiles(root, { glob: '*.{md,{ts,tsx}}' })).toEqual(
      expect.arrayContaining(['a.ts', 'b.tsx', 'c.md']),
    );
  });

  it('braces without alternatives are part of a name', async () => {
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'grep-glob-braces-')));
    try {
      for (const name of ['{id}.ts', 'a{1}.ts', 'id.ts'])
        writeFileSync(join(other, name), 'needle\n');
      expect(await matchedFiles(other, { glob: '{id}.ts' })).toEqual(['{id}.ts']);
      expect(await matchedFiles(other, { glob: '{a{1},id}.ts' })).toEqual(['a{1}.ts', 'id.ts']);
      expect(await matchedFiles(other, { glob: '{id.ts' })).toEqual([]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('a glob without a folder part never selects by the name of a folder', async () => {
    expect(await matchedFiles(root, { glob: 'src**' })).toEqual([]);
    expect(await matchedFiles(root, { glob: '!src**' })).toContain('src/d.ts');
  });

  it('a group can end in folders, none included', async () => {
    expect(await matchedFiles(root, { glob: '{src/**,packages/**}/{d,f,g}.ts' })).toEqual([
      'packages/one/src/g.ts',
      'src/d.ts',
      'src/deep/f.ts',
    ]);
    expect(await matchedFiles(root, { glob: '{src,**}/a.ts' })).toEqual(['a.ts']);
    expect(await matchedFiles(root, { glob: '{src/*,packages/*}/{d,f,src/g}.ts' })).toEqual([
      'packages/one/src/g.ts',
      'src/deep/f.ts',
    ]);
  });

  it('groups inside the alternatives of a group add up, and do not multiply', async () => {
    const glob =
      '{apps/{web,api,docs},packages/{one,two,core},tools/{x,y,z},src/{deep,lib,__tests__}}/**/*.{ts,tsx}';
    expect(await matchedFiles(root, { glob })).toEqual([
      'packages/one/src/g.ts',
      'packages/two/src/h.ts',
      'packages/two/src/nested/i.ts',
      'src/__tests__/k.ts',
      'src/deep/f.ts',
    ]);
  });

  it('a group can hold globs with and without a folder part', async () => {
    expect(await matchedFiles(root, { glob: '{*.yml,src/*.tsx}' })).toEqual([
      '.github/workflows/l.yml',
      'src/e.tsx',
    ]);
  });

  // Each glob is sized so that trying its combinations one by one would outlast any test run.
  it('a glob that repeats groups or folders is judged without trying every combination', async () => {
    const deep = realpathSync(mkdtempSync(join(tmpdir(), 'grep-glob-deep-')));
    try {
      mkdirSync(join(deep, 'x/'.repeat(40)), { recursive: true });
      writeFileSync(join(deep, 'x/'.repeat(40), 'z.ts'), 'needle\n');
      await expect(matchedFiles(deep, { glob: `${'{a,b}'.repeat(40)}.ts` })).rejects.toThrow(
        /use fewer braces/,
      );
      expect(await matchedFiles(deep, { glob: `${'**/'.repeat(40)}none.ts` })).toEqual([]);
    } finally {
      rmSync(deep, { recursive: true, force: true });
    }
  });

  it('**/*.tsx selects the file directly in the searched folder and below it', async () => {
    expect(await matchedFiles(root, { glob: '**/*.tsx' })).toEqual(['b.tsx', 'src/e.tsx']);
  });

  it('a folder-anchored glob compares the path below the searched folder', async () => {
    expect(await matchedFiles(root, { glob: 'src/**/*.ts' })).toEqual([
      'src/__tests__/k.ts',
      'src/d.ts',
      'src/deep/f.ts',
    ]);
  });

  it('a single-segment wildcard in a folder part does not cross folders', async () => {
    expect(await matchedFiles(root, { glob: 'packages/*/src/*.ts' })).toEqual([
      'packages/one/src/g.ts',
      'packages/two/src/h.ts',
    ]);
  });

  it('**/__tests__/** selects the files inside any __tests__ folder', async () => {
    expect(await matchedFiles(root, { glob: '**/__tests__/**' })).toEqual([
      '__tests__/j.ts',
      'src/__tests__/k.md',
      'src/__tests__/k.ts',
    ]);
  });

  it('a leading ! selects the files the rest of the glob does not', async () => {
    const withoutTests = await matchedFiles(root, { glob: '!**/__tests__/**' });
    expect(withoutTests).toContain('a.ts');
    expect(withoutTests).toContain('src/d.ts');
    expect(withoutTests).not.toContain('__tests__/j.ts');
    expect(withoutTests).not.toContain('src/__tests__/k.ts');
  });

  it('!*.md excludes markdown files in any folder', async () => {
    const result = await matchedFiles(root, { glob: '!*.md' });
    expect(result).toContain('a.ts');
    expect(result).not.toContain('c.md');
    expect(result).not.toContain('src/__tests__/k.md');
  });

  it('a folder that starts with a dot is searched with a glob', async () => {
    expect(await matchedFiles(root, { glob: '**/*.ts' })).toContain('.github/m.ts');
    expect(await matchedFiles(root, { glob: '.github/**/*.yml' })).toEqual([
      '.github/workflows/l.yml',
    ]);
  });

  it('a folder that starts with a dot is searched without a glob', async () => {
    expect(await matchedFiles(root, {})).toContain('.github/workflows/l.yml');
  });
});
