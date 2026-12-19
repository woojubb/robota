import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('validates checked-in skill and agent profiles from the static gate', () => {
  const root = mkdtempSync(join(tmpdir(), 'repository-metadata-'));
  const skill = join(root, '.agents/skills/audit-project/SKILL.md');
  const agent = join(root, '.claude/agents/pr-review-reviewer.md');
  const webSource = join(root, 'apps/agent-web/src/example.ts');
  const ignoredPackageSource = join(root, 'packages/agent-ui-terminal/src/probe.config.ts');
  const ignoredBlogSource = join(root, 'apps/blog/src/plugins/probe.ts');
  const compositionRoot = join(
    root,
    'packages/agent-framework/src/plugins/host-bundle-plugin-loader.ts',
  );
  try {
    mkdirSync(join(root, '.agents/skills/audit-project'), { recursive: true });
    mkdirSync(join(root, '.claude/agents'), { recursive: true });
    mkdirSync(join(root, 'apps/agent-web/src'), { recursive: true });
    mkdirSync(join(root, 'apps/docs/src'), { recursive: true });
    mkdirSync(join(root, 'packages/agent-ui-terminal/src'), { recursive: true });
    mkdirSync(join(root, 'packages/agent-framework/src/plugins'), { recursive: true });
    mkdirSync(join(root, 'apps/blog/src/plugins'), { recursive: true });
    writeFileSync(webSource, '// new BundlePluginLoader() is a comment\n');
    writeFileSync(ignoredPackageSource, '// effects: tui-requested TCommandEffect\n');
    writeFileSync(compositionRoot, 'new BundlePluginLoader();\n');
    writeFileSync(join(root, 'apps/docs/src/example.ts'), 'export const ok = true;\n');
    copyFileSync(new URL('../../.agents/skills/audit-project/SKILL.md', import.meta.url), skill);
    copyFileSync(new URL('../../.claude/agents/pr-review-reviewer.md', import.meta.url), agent);
    const script = new URL('../harness/check-repository-metadata.mjs', import.meta.url).pathname;
    const check = () =>
      spawnSync(process.execPath, ['--conditions=source', '--import=tsx', script, root], {
        cwd: new URL('../../', import.meta.url),
        encoding: 'utf8',
      });
    expect(check()).toMatchObject({ status: 0, stdout: 'Checked 2 repository metadata files\n' });
    writeFileSync(skill, '---\nname: [invalid\n---\n');
    const invalid = check();
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toContain('Invalid repository metadata');
    copyFileSync(new URL('../../.agents/skills/audit-project/SKILL.md', import.meta.url), skill);
    for (const source of [webSource, ignoredPackageSource, ignoredBlogSource]) {
      writeFileSync(source, 'new BundlePluginLoader();\n');
      const invalidSource = check();
      expect(invalidSource.status).toBe(1);
      expect(invalidSource.stderr).toContain('Bare bundle plugin loader');
      writeFileSync(source, 'export const ok = true;\n');
    }
    for (const source of [
      'export const x = { effects: 1 };',
      "export const x = { 'effects': 1 };",
      'const { effects: old } = source;',
      'class X { effects: string[] = []; }',
      'class X { constructor(public effects: number) {} }',
      'type TCommandEffect = unknown;',
      'const x = /settings-tui-requested/;',
      'const x = `settings-${1}-tui-requested`;',
    ]) {
      writeFileSync(ignoredPackageSource, `${source}\n`);
      const invalidSource = check();
      expect(invalidSource.status).toBe(1);
      expect(invalidSource.stderr).toContain('Legacy command effect');
    }
    writeFileSync(ignoredPackageSource, 'class X { readonly effects = new Map(); }\n');
    expect(check().status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
