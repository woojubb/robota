import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { localClients } from '../products/distributions.mjs';
import { listWorkspacePackageDirs } from './harness/workspace-packages.mjs';

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
function command(executable, args, cwd, capture = false, timeout = 60_000) {
  const result = spawnSync(executable, args, {
    cwd,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    timeout,
    // Node starts a .cmd file only through a shell.
    shell: executable.endsWith('.cmd'),
  });
  if (result.error || result.status !== 0)
    throw new Error(
      `${executable} ${args.join(' ')} failed: ${result.error?.message ?? result.stderr ?? result.status}`,
    );
  return result.stdout;
}
const git = (cwd, ...args) => command('git', args, cwd, true).trimEnd();
const filters = (dirs) => dirs.flatMap((dir) => ['--filter', `./${dir}`]);

export function workspaces(cwd, selectors = []) {
  cwd = realpathSync(cwd);
  const projects = JSON.parse(
    command(pnpm, ['-r', ...selectors, 'list', '--depth', '-1', '--json'], cwd, true),
  );
  return projects
    .filter((project) => project.path !== cwd)
    .map((project) => {
      const dir = path.relative(cwd, project.path).split(path.sep).join('/');
      if (!/^(packages|apps|examples)\/[\w/-]+$/.test(dir) && dir !== 'scratch')
        throw new Error(`Unexpected workspace path: ${dir}`);
      return { ...JSON.parse(readFileSync(path.join(project.path, 'package.json'), 'utf8')), dir };
    });
}

const FULL_PLAN_DOCUMENT = 'ARCHITECTURE.md';
const REPOSITORY_METADATA = /^\.(?:agent|agents|claude)\/(?:skills\/[^/]+\/SKILL\.md|(?:agents|commands)\/[^/]+\.md)$/u;
const NATIVE_WORKSPACES = new Set(Object.keys(localClients));
// The source launcher exercises the workspace copy of every SDK package the CLI pins by npm alias.
export function cliSourceWorkspaces(root) {
  const read = (dir) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const specs = Object.values({ ...read(path.join(root, 'packages/agent-cli')).dependencies, ...read(path.join(root, 'packages/agent-cli')).devDependencies });
  const pinned = new Set(specs.map((spec) => /^npm:(.+)@[^@]+$/u.exec(spec)?.[1]));
  return new Set(['packages/agent-cli', ...listWorkspacePackageDirs(root).filter((dir) => pinned.has(read(dir).name))
    .map((dir) => path.relative(root, dir).split(path.sep).join('/'))]);
}
const PRODUCT_WORKSPACES = new Set(['agent-cli', 'agent-gui-web', 'agent-local-host',
  'agent-provider-replay'].map((name) => `packages/${name}`));
// Root inputs outside every workspace that no binary build reads; any other unmapped input (shared tsconfig, npm and
// toolchain settings, a build script or a native workflow) may feed one.
const NON_NATIVE_ROOT = /^(?:scripts\/(?!(?:product|release)\/)|\.github\/(?!actions\/(?:ci-setup|pinned-downloads)\/|workflows\/(?:native-windows-ci|release-bun-binaries)\.yml$)|diagrams\/|llms\.txt$|\.gitattributes$)/u;
const needsNative = (plan) => (plan.full ? plan.native : plan.checks.some((dir) => NATIVE_WORKSPACES.has(dir)));
const needsSdkWindows = (plan) => plan.full || (plan.windowsChecks?.length ?? 0) > 0;

export function isDeveloperDocument(file) {
  if (file === FULL_PLAN_DOCUMENT) return false;
  if (REPOSITORY_METADATA.test(file)) return false;
  return /^[^/]+\.md$/.test(file) || /^\.changeset\/[^/]+\.md$/.test(file) ||
    /^(?:\.agents|\.claude)\/.*\.md$/.test(file) ||
    /^(?:packages|examples)\/[^/]+\/(?:README\.md|CHANGELOG\.md|docs\/.*\.md)$/.test(file);
}

function withoutImporters(lock, changed) {
  let importers = false;
  let skip = false;
  return lock.split('\n').filter((line) => {
    if (/^\S/u.test(line)) {
      importers = line === 'importers:';
      skip = false;
    } else if (importers && /^  \S/u.test(line)) {
      const match = /^  (?:'([^']+)'|"([^"]+)"|([^:]+)):$/u.exec(line);
      if (!match) throw new Error('Unexpected lockfile importer');
      skip = changed.has(match[1] ?? match[2] ?? match[3]);
    }
    return !skip;
  }).join('\n').trimEnd();
}

function onlyLinkedWorkspaceRangesChanged(previous, current) {
  const normalize = (manifest) => {
    const copy = structuredClone(manifest);
    delete copy.version;
    for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'])
      for (const [name, range] of Object.entries(copy[section] ?? {}))
        if (range === 'workspace:*' || range === 'workspace:^') copy[section][name] = 'workspace:linked';
    return JSON.stringify(copy);
  };
  return normalize(previous) === normalize(current);
}

export function selectScope({
  cwd = process.cwd(),
  event,
  base,
  reuseMain = false,
  headSha,
  listWorkspaces = workspaces,
}) {
  const all = listWorkspaces(cwd);
  let windowsChecks = [];
  const full = (reason, native = true) => ({
    full: true,
    native,
    developerDocs: false,
    reason,
    checks: all.map((p) => p.dir),
    windowsChecks,
    build: all.filter((p) => p.dir.startsWith('packages/') && p.scripts?.build).map((p) => p.dir),
    docs: true,
  });
  if (event !== 'pull_request') return full(`${event} run`);
  try {
    if (reuseMain) {
      const main = git(cwd, 'rev-parse', 'refs/remotes/origin/main');
      if (main === headSha &&
          git(cwd, 'merge-base', base, main) === base &&
          git(cwd, 'rev-parse', 'HEAD^{tree}') === git(cwd, 'rev-parse', `${main}^{tree}`))
        return { full: false, developerDocs: false, reuseMain: true,
          reason: 'fast-forward backmerge of reviewed main', checks: [], build: [], docs: false };
    }
    const comparison = git(cwd, 'merge-base', base, 'HEAD');
    const changes = command(
      'git',
      ['diff', '--name-status', '-z', '--no-renames', comparison, 'HEAD'],
      cwd,
      true,
    ).split('\0');
    const manifestReachesRuntime = (project, status) => {
      if (status !== 'M') return true;
      try {
        const previous = JSON.parse(git(cwd, 'show', `${comparison}:${project.dir}/package.json`));
        const { dir, ...current } = project;
        return !onlyLinkedWorkspaceRangesChanged(previous, current);
      } catch { return true; }
    };
    windowsChecks = all.filter((p) => p.dir.startsWith('packages/') && !PRODUCT_WORKSPACES.has(p.dir) &&
      changes.some((file, index) => {
        if (index % 2 !== 1 || !file.startsWith(`${p.dir}/`) || isDeveloperDocument(file)) return false;
        return file !== `${p.dir}/package.json` || manifestReachesRuntime(p, changes[index - 1]);
      })).map((p) => p.dir);
    const changed = new Set();
    const manifests = new Set();
    let lockChanged = false;
    let broad;
    let nativeInput = false;
    let docs = false;
    let developerDocs = false;
    let metadata = false;
    for (let index = 0; index < changes.length - 1; index += 2) {
      const status = changes[index];
      const file = changes[index + 1];
      if (file === 'pnpm-lock.yaml' && status === 'M') {
        lockChanged = true;
        continue;
      }
      if (file === FULL_PLAN_DOCUMENT) {
        broad ??= 'runtime-platform lists: ARCHITECTURE.md';
        continue;
      }
      if (REPOSITORY_METADATA.test(file)) {
        metadata = true;
        continue;
      }
      if (isDeveloperDocument(file)) {
        developerDocs = true;
        continue;
      }
      if (file.startsWith('content/')) {
        docs = true;
        continue;
      }
      const project = all.find((p) => file.startsWith(`${p.dir}/`));
      if (!project) {
        broad ??= `unmapped input: ${file}`;
        nativeInput ||= !NON_NATIVE_ROOT.test(file);
        continue;
      }
      if (file === `${project.dir}/package.json`) {
        if (status !== 'M') return full(`workspace manifest: ${file}`);
        const previous = JSON.parse(git(cwd, 'show', `${comparison}:${file}`));
        if (previous.name !== project.name)
          return full(`workspace identity: ${file}`);
        manifests.add(project.dir);
      }
      changed.add(project.dir);
      if (project.dir === 'apps/docs' || /^packages\/.*\/docs\//.test(file)) docs = true;
    }
    if (lockChanged && (!manifests.size ||
        withoutImporters(git(cwd, 'show', `${comparison}:pnpm-lock.yaml`), manifests) !==
        withoutImporters(readFileSync(path.join(cwd, 'pnpm-lock.yaml'), 'utf8'), manifests)))
      return full('shared lockfile resolution changed');
    if (docs) {
      if (!all.some((p) => p.dir === 'apps/docs')) return full('missing docs consumer');
      changed.add('apps/docs');
    }
    if (broad !== undefined) {
      // Every workspace is validated, but binaries build only when a binary input is among the changes.
      const touched = changed.size === 0 ? [] : listWorkspaces(cwd, [...changed].flatMap((dir) => ['--filter', `...{${dir}}`]));
      return full(broad, nativeInput || touched.some((p) => NATIVE_WORKSPACES.has(p.dir)));
    }
    if (!changed.size && metadata)
      return { full: false, developerDocs: false, reason: 'repository metadata', checks: [], build: [], docs: false };
    if (!changed.size)
      return {
        full: false,
        developerDocs: true,
        reason: developerDocs ? 'developer documents only' : 'topology-only ancestry',
        checks: [],
        build: [],
        docs: false,
      };
    const selectors = [...changed].flatMap((dir) => ['--filter', `...{${dir}}`]);
    const affected = listWorkspaces(cwd, selectors);
    if (!affected.length || [...changed].some((dir) => !affected.some((p) => p.dir === dir)))
      return full('incomplete selection');
    const dependencies = listWorkspaces(
      cwd,
      affected.flatMap((p) => ['--filter', `{${p.dir}}...`]),
    );
    return {
      full: false,
      developerDocs: false,
      reason: 'affected workspaces and docs consumer',
      checks: affected.map((p) => p.dir),
      windowsChecks,
      build: dependencies
        .filter((p) => p.dir.startsWith('packages/') && p.scripts?.build)
        .map((p) => p.dir),
      docs,
    };
  } catch (error) {
    return full(`scope fallback: ${error.message}`);
  }
}

export function assertGate(needs) {
  if (needs.scope?.result !== 'success') throw new Error('Scope selection did not succeed.');
  const plan = JSON.parse(needs.scope.outputs.plan);
  if (typeof plan.full !== 'boolean' || !Array.isArray(plan.checks)) throw new Error('Invalid scope plan.');
  assertSkippedPlan(plan);
  for (const job of ['workspace-build', 'static-checks', 'tests']) {
    const omitted = plan.developerDocs === true || plan.reuseMain === true;
    const expected = omitted ? 'skipped' : 'success';
    if (needs[job]?.result !== expected)
      throw new Error(`${job}: expected ${expected}, received ${needs[job]?.result}`);
  }
}

export function assertNativeGate(needs) {
  if (needs.scope?.result !== 'success') throw new Error('Native scope selection did not succeed.');
  const plan = JSON.parse(needs.scope.outputs.plan);
  if (typeof plan.developerDocs !== 'boolean' || typeof plan.full !== 'boolean' || !Array.isArray(plan.checks))
    throw new Error('Invalid native scope plan.');
  assertSkippedPlan(plan);
  const expected = needsNative(plan) ? 'success' : 'skipped';
  if (needs['build-bun']?.result !== expected)
    throw new Error(`Native builds: expected ${expected}, received ${needs['build-bun']?.result}`);
  const sdkExpected = needsSdkWindows(plan) && !needsNative(plan) ? 'success' : 'skipped';
  if (needs['sdk-windows']?.result !== sdkExpected)
    throw new Error(`Windows SDK checks: expected ${sdkExpected}, received ${needs['sdk-windows']?.result}`);
}

function assertSkippedPlan(plan) {
  if (plan.developerDocs !== undefined && typeof plan.developerDocs !== 'boolean')
    throw new Error('Invalid developer document selection.');
  if (plan.developerDocs !== true && plan.reuseMain !== true) return;
  if ((plan.reuseMain === true && plan.developerDocs !== false) || plan.full !== false ||
      plan.docs !== false || !Array.isArray(plan.checks) || plan.checks.length ||
      !Array.isArray(plan.build) || plan.build.length)
    throw new Error('Invalid skipped-check selection.');
}

export function assertBuild(metadata, plan, sha, cwd = process.cwd()) {
  if (
    metadata.sha !== sha ||
    JSON.stringify(metadata.build) !== JSON.stringify(plan.build) ||
    metadata.product !== 'cedar'
  ) {
    throw new Error('Build artifact does not match this revision, selection, and product.');
  }
  for (const dir of plan.build)
    if (!existsSync(path.join(cwd, dir, 'dist')))
      throw new Error(`Missing build output: ${dir}/dist`);
}

/**
 * The test files under `dir` to run on `platform` besides Linux, read from the files themselves: a case guarded for
 * that platform alone, or an `@runs-on` line naming it.
 */
export function hostCases(dir, platform = process.platform) {
  const here = new RegExp(`runIf\\(process\\.platform === '${platform}'|skipIf\\(process\\.platform !== '${platform}'|@runs-on [^(]*\\b${platform}\\b`, 'u');
  return readdirSync(path.join(dir, 'src'), { recursive: true })
    .filter((file) => /\.test\.tsx?$/u.test(file) && here.test(readFileSync(path.join(dir, 'src', file), 'utf8')))
    .map((file) => `src/${file.split(path.sep).join('/')}`).sort();
}

async function main() {
  const cwd = process.cwd();
  const kind = process.argv[2];
  if (kind === 'scope') {
    const plan = selectScope({
      cwd,
      event: process.env.CI_EVENT,
      base: process.env.CI_BASE,
      reuseMain: process.env.CI_REUSE_MAIN === 'true',
      headSha: process.env.CI_HEAD_SHA,
    });
    const cliSource = cliSourceWorkspaces(cwd);
    plan.cliWireReplay = plan.checks.some((dir) => cliSource.has(dir));
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `plan=${JSON.stringify(plan)}\nnative=${needsNative(plan)}\nsdk_windows=${needsSdkWindows(plan)}\ndeveloper_docs=${plan.developerDocs}\nreuse_main=${plan.reuseMain === true}\n`,
    );
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  if (kind === 'gate') {
    assertGate(JSON.parse(process.env.CI_NEEDS));
    return;
  }
  if (kind === 'native-gate') {
    assertNativeGate(JSON.parse(process.env.CI_NEEDS));
    return;
  }
  const run = (...args) => command(pnpm, args, cwd, false, 20 * 60_000);
  if (kind === 'host-cases') {
    for (const dir of ['packages/agent-cli', 'packages/agent-local-host']) {
      const files = hostCases(path.join(cwd, dir));
      if (!files.length) throw new Error(`${dir} has no case for ${process.platform}.`);
      run('--filter', `./${dir}`, 'exec', 'vitest', 'run', ...files);
    }
    return;
  }
  const plan = JSON.parse(process.env.CI_PLAN);
  assertSkippedPlan(plan);
  const archive = path.join(process.env.RUNNER_TEMP, 'workspace-build.tgz');
  if (kind === 'build') {
    if (plan.build.length) {
      run('-r', ...filters(plan.build), 'run', 'build');
      run('-r', ...filters(plan.build), '--if-present', 'run', 'test:dist');
    }
    writeFileSync(
      '.ci-build.json',
      JSON.stringify({ sha: git(cwd, 'rev-parse', 'HEAD'), build: plan.build, product: 'cedar' }),
    );
    command(
      'tar',
      ['-czf', archive, '.ci-build.json', ...plan.build.map((dir) => `${dir}/dist`)],
      cwd,
    );
    return;
  }
  command('tar', ['-xzf', archive], cwd);
  assertBuild(
    JSON.parse(readFileSync('.ci-build.json', 'utf8')),
    plan,
    git(cwd, 'rev-parse', 'HEAD'),
  );
  if (kind === 'static') {
    if (plan.checks.length) run(
      '-r',
      ...filters(plan.checks),
      '--workspace-concurrency=-1',
      '--if-present',
      'run',
      'typecheck',
    );
    const lintDirs = plan.full ? ['packages', 'apps', 'examples/nextjs'] : plan.checks.filter((dir) =>
      dir.startsWith('packages/') || dir.startsWith('apps/') || dir === 'examples/nextjs');
    if (lintDirs.length)
      run('exec', 'eslint', ...lintDirs, '--ext', '.ts,.tsx', '--cache', '--no-error-on-unmatched-pattern');
    run('lint:language');
    run('lint:metadata');
    run('lint:platform');
    run('harness:browser-proof');
    run('deps:check');
    if (plan.docs) run('--filter', './apps/docs', 'build');
  } else if (/^tests-cli-[1-4]$/.test(kind)) {
    if (kind === 'tests-cli-1' && plan.cliWireReplay && !plan.checks.includes('packages/agent-cli'))
      run('--filter', './packages/agent-cli', 'exec', 'vitest', 'run', 'src/__tests__/cli-wire-replay.test.ts');
    if (plan.checks.includes('packages/agent-cli'))
      run('--filter', './packages/agent-cli', 'exec', 'vitest', 'run', `--shard=${kind.at(-1)}/4`);
    // Real-terminal suite on the compiled CLI. It runs the published agent-ui-terminal that agent-cli
    // depends on, not this workspace's copy, so an agent-ui-terminal change alone is not what it checks.
    if (kind === 'tests-cli-2' && plan.checks.includes('packages/agent-cli'))
      run('--filter', './packages/agent-ui-terminal', 'run', 'test:pty');
    // The suite left out installs from the npm registry: its answer is not about this commit alone.
    if (kind === 'tests-cli-3' && plan.checks.includes('packages/agent-cli'))
      run('--filter', './packages/agent-cli', 'run', 'test:bin', '--exclude', '**/react-identity.bintest.ts');
  } else if (/^tests-rest-[123]$/.test(kind)) {
    const shard = Number(kind.at(-1)) - 1;
    // The daily platform runs take the workspaces that hold cases for them.
    const here = { darwin: /^(?:packages|examples)\//u, win32: /^packages\//u }[process.platform];
    const remaining = plan.checks.filter((dir) => dir !== 'packages/agent-cli' && (!here || here.test(dir)))
      .filter((_, index) => index % 3 === shard);
    // A suite that fails does not keep the others from reporting.
    if (remaining.length)
      run('-r', '--no-bail', ...filters(remaining), '--no-sort', '--workspace-concurrency=2',
        '--if-present', 'run', 'test');
    if (plan.full && shard === 0 && process.platform === 'linux') run('test:scripts');
  } else throw new Error(`Unknown CI job: ${kind}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
