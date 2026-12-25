import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { assertNativeGate, cliSourceWorkspaces, hostCases, isDeveloperDocument, selectScope as selectScopeWith } from '../ci.mjs';

const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const WORKSPACES = ['apps/agent-app', 'packages/agent-cli', 'packages/agent-core', 'packages/agent-extra', 'packages/agent-organization-host'];

/** What pnpm answers for the selectors of the scope, read from the fixture's manifests. */
function listWorkspaces(cwd, selectors = []) {
  const all = WORKSPACES.map((dir) => ({ ...JSON.parse(readFileSync(path.join(cwd, dir, 'package.json'), 'utf8')), dir }));
  if (!selectors.length) return all;
  const links = (from, to) => Object.entries({ ...from.dependencies, ...from.devDependencies })
    .some(([name, range]) => name === to.name && range.startsWith('workspace:'));
  const picked = new Set();
  const visit = (project, follows) => {
    if (picked.has(project)) return;
    picked.add(project);
    for (const next of all) if (follows(project, next)) visit(next, follows);
  };
  for (const selector of selectors.filter((argument) => argument !== '--filter')) {
    const project = all.find((candidate) => selector.includes(`{${candidate.dir}}`));
    visit(project, selector.startsWith('...') ? (to, from) => links(from, to) : links);
  }
  return all.filter((project) => picked.has(project));
}
const selectScope = (options) => selectScopeWith({ listWorkspaces, ...options });

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ci-scope-'));
  roots.push(root);
  for (const dir of WORKSPACES)
    mkdirSync(path.join(root, dir), { recursive: true });
  const write = (file, data) => writeFileSync(path.join(root, file), typeof data === 'string' ? data : `${JSON.stringify(data)}\n`);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const commit = () => { git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'fixture'); };
  write('package.json', { name: 'scope-fixture', private: true, packageManager: 'pnpm@10.34.9' });
  write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n  - apps/*\n');
  write('.npmrc', 'link-workspace-packages=false\n');
  write('packages/agent-core/package.json', { name: '@fixture/core', version: '1.0.0', devDependencies: { '@fixture/extra': 'workspace:*' } });
  write('packages/agent-extra/package.json', { name: '@fixture/extra', version: '1.0.0' });
  write('packages/agent-organization-host/package.json', { name: '@fixture/organization-host', version: '1.0.0' });
  write('packages/agent-cli/package.json', { name: '@fixture/cli', version: '1.0.0', devDependencies: { '@fixture/core': 'npm:@fixture/core@1.0.0' } });
  write('apps/agent-app/package.json', { name: '@fixture/app', version: '1.0.0', dependencies: { '@fixture/cli': 'workspace:*' } });
  const lock = (importer, snapshot = '{}') => `lockfileVersion: "9.0"\nimporters:\n  packages/agent-core:\n    dependencies: ${importer}\n  packages/agent-cli:\n    dependencies: {}\n  apps/agent-app:\n    dependencies: {}\npackages:\n  other@1.0.0:\n    resolution: ${snapshot}\nsnapshots:\n  other@1.0.0: {}\n`;
  write('pnpm-lock.yaml', lock('{}'));
  git('init', '-q');
  commit();
  return { root, write, commit, lock, git, base: git('rev-parse', 'HEAD') };
}

it('selects the same scope from the workspaces pnpm lists', () => {
  const f = fixture();
  f.write('packages/agent-extra/index.ts', 'export const value = 1;\n');
  f.commit();
  const change = { cwd: f.root, event: 'pull_request', base: f.base };
  // pnpm lists a dependency before what depends on it.
  const unordered = (plan) => ({ ...plan, checks: plan.checks.toSorted(), build: plan.build.toSorted() });
  const plan = unordered(selectScopeWith(change));
  expect(plan.checks).toEqual(['packages/agent-core', 'packages/agent-extra']);
  expect(plan).toEqual(unordered(selectScope(change)));
});

it('reuses the checks of main for a back-merge that adds nothing, and only when asked with the head they ran on', () => {
  const f = fixture();
  f.write('packages/agent-extra/index.ts', 'export const value = 1;\n');
  f.commit();
  const headSha = f.git('rev-parse', 'HEAD');
  f.git('update-ref', 'refs/remotes/origin/main', headSha);
  const change = { cwd: f.root, event: 'pull_request', base: f.base };
  expect(selectScope({ ...change, reuseMain: true, headSha })).toMatchObject({ full: false, reuseMain: true, checks: [], build: [] });
  expect(selectScope({ ...change, reuseMain: true, headSha: f.base }).reuseMain).toBeUndefined();
  expect(selectScope({ ...change, headSha }).checks).toContain('packages/agent-extra');
  f.write('packages/agent-extra/index.ts', 'export const value = 2;\n');
  f.commit();
  expect(selectScope({ ...change, reuseMain: true, headSha }).reuseMain).toBeUndefined();
});

it('keeps pinned products out of SDK version and importer changes', () => {
  const f = fixture();
  f.write('packages/agent-core/package.json', { name: '@fixture/core', version: '1.0.1', devDependencies: { '@fixture/extra': 'workspace:*' } });
  f.write('pnpm-lock.yaml', f.lock('{changed: true}'));
  f.commit();
  const sdk = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(sdk.full).toBe(false);
  expect(sdk.checks).toContain('packages/agent-core');
  expect(sdk.checks).not.toContain('packages/agent-cli');
  expect(sdk.checks).not.toContain('apps/agent-app');
  expect(sdk.windowsChecks).toEqual([]);
  f.write('packages/agent-cli/change.ts', 'export {};\n');
  f.commit();
  const product = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(product.checks).toContain('packages/agent-cli');
  expect(product.checks).toContain('apps/agent-app');
});

it('falls back to full validation when a shared lockfile snapshot changes', () => {
  const f = fixture();
  f.write('packages/agent-core/package.json', { name: '@fixture/core', version: '1.0.1', devDependencies: { '@fixture/extra': 'workspace:*' } });
  f.write('pnpm-lock.yaml', f.lock('{changed: true}', '{integrity: changed}'));
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).full).toBe(true);
});

it('skips Windows package tests for a workspace range migration but keeps them for dependency changes', () => {
  const f = fixture();
  f.write('packages/agent-core/package.json', { name: '@fixture/core', version: '1.0.0', devDependencies: { '@fixture/extra': 'workspace:^' } });
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).windowsChecks).toEqual([]);
  f.write('packages/agent-core/package.json', { name: '@fixture/core', version: '1.0.0', devDependencies: { '@fixture/extra': 'workspace:^' }, optionalDependencies: { koffi: '^1.0.0' } });
  f.commit();
  const plan = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(plan.windowsChecks).toEqual(['packages/agent-core']);
});

it('requires Windows tests for an SDK change that names no platform, without rebuilding the product', () => {
  const f = fixture();
  f.write('packages/agent-core/value.ts', 'export const value = 1;\n');
  f.commit();
  const plan = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(plan.windowsChecks).toEqual(['packages/agent-core']);
  expect(plan.checks).not.toContain('packages/agent-cli');
  const needs = { scope: { result: 'success', outputs: { plan: JSON.stringify(plan) } },
    'build-bun': { result: 'skipped' }, 'sdk-windows': { result: 'success' } };
  expect(() => assertNativeGate(needs)).not.toThrow();
  needs['sdk-windows'].result = 'skipped';
  expect(() => assertNativeGate(needs)).toThrow('Windows SDK checks');
});

it('runs no Windows suite for a version change alone', () => {
  const f = fixture();
  f.write('packages/agent-extra/package.json', { name: '@fixture/extra', version: '1.0.1' });
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).windowsChecks).toEqual([]);
});

it('selects the Windows suite of agent-organization-host when that package changes and not otherwise', () => {
  const f = fixture();
  f.write('packages/agent-extra/index.ts', 'export const value = 1;\n');
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).windowsChecks).not.toContain('packages/agent-organization-host');
  f.write('packages/agent-organization-host/index.ts', 'export const value = 1;\n');
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).windowsChecks).toContain('packages/agent-organization-host');
});

it('reads from each test file which hosts besides Linux it runs on', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ci-hosts-'));
  roots.push(root);
  mkdirSync(path.join(root, 'src/deep'), { recursive: true });
  const write = (file, text) => writeFileSync(path.join(root, 'src', file), text);
  write('windows.test.ts', "it.runIf(process.platform === 'win32')('a', () => {});\n");
  write('deep/not-linux.test.ts', "describe.skipIf(process.platform !== 'win32')('a', () => {});\n");
  write('stated.test.ts', '// @runs-on darwin win32 (and Linux): starts processes.\n');
  write('posix.test.ts', "it.skipIf(process.platform === 'win32')('a', () => {});\n");
  write('product.ts', "it.runIf(process.platform === 'win32')\n");
  expect(hostCases(root, 'win32')).toEqual(['src/deep/not-linux.test.ts', 'src/stated.test.ts', 'src/windows.test.ts']);
  expect(hostCases(root, 'darwin')).toEqual(['src/stated.test.ts']);
});

it('widens the scope for a root input that feeds no binary without building native binaries', () => {
  const f = fixture();
  mkdirSync(path.join(f.root, 'scripts'), { recursive: true });
  f.write('scripts/lint.mjs', 'export {};\n');
  f.commit();
  const plan = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(plan.full).toBe(true);
  expect(plan.native).toBe(false);
  const needs = (build, sdk) => ({ scope: { result: 'success', outputs: { plan: JSON.stringify(plan) } },
    'build-bun': { result: build }, 'sdk-windows': { result: sdk } });
  expect(() => assertNativeGate(needs('skipped', 'success'))).not.toThrow();
  expect(() => assertNativeGate(needs('success', 'skipped'))).toThrow('Native builds');
});

it('keeps native binaries for a root input a binary build uses and for a change next to one', () => {
  const f = fixture();
  mkdirSync(path.join(f.root, 'scripts/release'), { recursive: true });
  f.write('scripts/release/pack.mjs', 'export {};\n');
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).native).toBe(true);
  const next = fixture();
  mkdirSync(path.join(next.root, 'scripts'), { recursive: true });
  next.write('scripts/lint.mjs', 'export {};\n');
  next.write('packages/agent-cli/change.ts', 'export {};\n');
  next.commit();
  const plan = selectScope({ cwd: next.root, event: 'pull_request', base: next.base });
  expect(plan.full).toBe(true);
  expect(plan.native).toBe(true);
});

it('keeps native binaries for an unlisted root input such as the shared tsconfig', () => {
  const f = fixture();
  f.write('tsconfig.base.json', '{}\n');
  f.commit();
  const plan = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(plan.full).toBe(true);
  expect(plan.native).toBe(true);
  const docs = fixture();
  mkdirSync(path.join(docs.root, 'diagrams'), { recursive: true });
  docs.write('diagrams/flow.svg', '<svg/>\n');
  docs.write('.gitattributes', '* text=auto\n');
  docs.commit();
  expect(selectScope({ cwd: docs.root, event: 'pull_request', base: docs.base }).native).toBe(false);
});

it('does not build native binaries for an ARCHITECTURE.md change alone', () => {
  const f = fixture();
  f.write('ARCHITECTURE.md', '# Architecture\n');
  f.commit();
  const plan = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(plan.full).toBe(true);
  expect(plan.reason).toBe('runtime-platform lists: ARCHITECTURE.md');
  expect(plan.native).toBe(false);
});

it('runs the static metadata check when a skill document is the only changed file', () => {
  const f = fixture();
  mkdirSync(path.join(f.root, '.agents/skills/example'), { recursive: true });
  f.write('.agents/skills/example/SKILL.md', '---\nname: example\n---\n');
  f.commit();
  expect(isDeveloperDocument('.agents/skills/example/SKILL.md')).toBe(false);
  const plan = selectScope({ cwd: f.root, event: 'pull_request', base: f.base });
  expect(plan).toMatchObject({
    full: false,
    developerDocs: false,
    reason: 'repository metadata',
    checks: [],
    build: [],
    docs: false,
  });
});

it('still builds native binaries for every other full plan', () => {
  const f = fixture();
  f.write('packages/agent-core/package.json', { name: '@fixture/core', version: '1.0.1', devDependencies: { '@fixture/extra': 'workspace:*' } });
  f.write('pnpm-lock.yaml', f.lock('{changed: true}', '{integrity: changed}'));
  f.commit();
  expect(selectScope({ cwd: f.root, event: 'pull_request', base: f.base }).native).toBe(true);
  expect(selectScope({ cwd: f.root, event: 'workflow_dispatch', base: f.base }).native).toBe(true);
});

it('replays the CLI wire for each workspace the CLI pins and for no other', () => {
  const f = fixture();
  f.write('packages/agent-cli/package.json', { name: '@fixture/cli', devDependencies: { '@fixture/extra': 'npm:@fixture/extra@1.0.0' } });
  expect([...cliSourceWorkspaces(f.root)].sort()).toEqual(['packages/agent-cli', 'packages/agent-extra']);
});
