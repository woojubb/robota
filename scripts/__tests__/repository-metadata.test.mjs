import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('validates checked-in skill and agent profiles from the static gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'repository-metadata-'));
  const skill = join(root, '.agents/skills/audit-project/SKILL.md');
  const agent = join(root, '.claude/agents/pr-review-reviewer.md');
  try {
    mkdirSync(join(root, '.agents/skills/audit-project'), { recursive: true });
    mkdirSync(join(root, '.claude/agents'), { recursive: true });
    copyFileSync(new URL('../../.agents/skills/audit-project/SKILL.md', import.meta.url), skill);
    copyFileSync(new URL('../../.claude/agents/pr-review-reviewer.md', import.meta.url), agent);
    const check = () =>
      spawnSync(
        process.execPath,
        [
          '--conditions=source',
          '--import',
          'tsx',
          new URL('../harness/check-repository-metadata.mjs', import.meta.url).pathname,
          root,
        ],
        { cwd: new URL('../../', import.meta.url), encoding: 'utf8' },
      );
    expect(check()).toMatchObject({ status: 0, stdout: 'Checked 2 repository metadata files\n' });
    writeFileSync(skill, '---\nname: [invalid\n---\n');
    const invalid = check();
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Invalid repository metadata');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
