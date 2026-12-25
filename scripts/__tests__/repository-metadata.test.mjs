import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

let root;
let skill;
let webSource;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'repository-metadata-'));
  skill = join(root, '.agents/skills/audit-project/SKILL.md');
  const agent = join(root, '.claude/agents/pr-review-reviewer.md');
  webSource = join(root, 'apps/agent-web/src/example.ts');
  mkdirSync(join(root, '.agents/skills/audit-project'), { recursive: true });
  mkdirSync(join(root, '.claude/agents'), { recursive: true });
  mkdirSync(join(root, 'apps/agent-web/src'), { recursive: true });
  mkdirSync(join(root, 'apps/docs/src'), { recursive: true });
  writeFileSync(webSource, '// new BundlePluginLoader() is a comment\n');
  writeFileSync(join(root, 'apps/docs/src/example.ts'), 'export const ok = true;\n');
  copyFileSync(new URL('../../.agents/skills/audit-project/SKILL.md', import.meta.url), skill);
  copyFileSync(new URL('../../.claude/agents/pr-review-reviewer.md', import.meta.url), agent);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// One interpreter per case, on workspace source: the checker's imports would otherwise need a build.
const check = () =>
  spawnSync(
    process.execPath,
    [
      '--conditions=source',
      '--import',
      'tsx',
      fileURLToPath(new URL('../harness/check-repository-metadata.mjs', import.meta.url)),
      root,
    ],
    { cwd: new URL('../../', import.meta.url), encoding: 'utf8' },
  );

it('accepts checked-in skill and agent profiles from the static gate', () => {
  expect(check()).toMatchObject({ status: 0, stdout: 'Checked 2 repository metadata files\n' });
});

it('rejects invalid frontmatter', () => {
  writeFileSync(skill, '---\nname: [invalid\n---\n');
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Invalid repository metadata');
});

it('rejects a bare bundle plugin loader in app source', () => {
  writeFileSync(webSource, 'new BundlePluginLoader();\n');
  const result = check();
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Bare bundle plugin loader');
});
