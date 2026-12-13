#!/usr/bin/env node
/**
 * Check packed tarballs before publishing:
 * - every file a package declares (main, module, types, exports, bin) is inside its tarball, and no
 *   `workspace:` specifier remains — catches a build that left `dist` empty or unpacked (for example a
 *   symlinked `dist`, which `pnpm pack` skips);
 * - the manifest declares the release's `engines.node` (agent-core's value), so every package names the
 *   same supported Node and a consumer below it is warned at install;
 * - `publint --strict` finds no errors or warnings in the package layout;
 * - `attw` (Are The Types Wrong) finds no type-resolution problem for Node 16+ ESM/CJS and bundlers.
 *   Subpaths that declare no `require` condition are ESM-only by design and are left out of attw;
 * - every other subpath actually loads with `require()`: the tarball is extracted next to a link to its
 *   workspace package's installed dependencies and each subpath is required in its own Node process.
 *   attw and publint only read the files, so a CommonJS entry that reaches an ESM module with a
 *   top-level await (ERR_REQUIRE_ASYNC_MODULE) or a chunk left out of the tarball passes them;
 * - no file shipped for a platform-neutral subpath (one whose `exports` entry does not map
 *   `"browser": null`, ARCHITECTURE.md "Runtime platforms") reaches a Node built-in through a static
 *   import, a dynamic `import()` or a `require()`, bare or `node:`-prefixed. The source check in
 *   `pnpm lint` proves the source graph; this proves what the build actually shipped;
 * - `./package.json` is exported (a strict `exports` map otherwise hides it from
 *   `require('<package>/package.json')`), and the package's README.md (npm's package page) and
 *   CHANGELOG.md ship with it.
 * - SDK publication follows ARCHITECTURE.md "Releases are consistent with themselves", through the
 *   release rule in `release-consistency.mjs`.
 *
 * Usage: node scripts/publish/verify-tarballs.mjs <directory-with-tgz-files>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { listWorkspacePackageDirs } from '../harness/workspace-packages.mjs';
import {
  npmReleaseRegistry,
  readReleaseWorkspace,
  releaseConsistency,
} from './release-consistency.mjs';

function declaredPaths(manifest) {
  const paths = [];
  const collect = (value) => {
    if (typeof value === 'string') paths.push(value);
    else if (value && typeof value === 'object') {
      // `source` and `product-source` are workspace-only development conditions pointing at src/.
      for (const [k, v] of Object.entries(value)) if (!/^(product-)?source$/.test(k)) collect(v);
    }
  };
  for (const key of ['main', 'module', 'types']) collect(manifest[key]);
  collect(manifest.exports);
  collect(manifest.bin);
  return [...new Set(paths)]
    .filter((entry) => !entry.includes('*') && !entry.endsWith('/'))
    .map((entry) => path.posix.normalize(entry.replace(/^\.\//u, '')));
}

const ROOT = path.join(import.meta.dirname, '..', '..');
const BIN = path.join(ROOT, 'node_modules', '.bin');
const NODE_FLOOR = JSON.parse(
  readFileSync(path.join(ROOT, 'packages/agent-core/package.json'), 'utf8'),
).engines?.node;
const TOOLS = {
  publint: ['publint', '--strict'],
  attw: ['attw', '--profile', 'node16'],
};

/** Export subpaths with no `require` condition anywhere: intentionally ESM-only. */
function esmOnlySubpaths(manifest) {
  if (!manifest.exports || typeof manifest.exports !== 'object') return [];
  return Object.entries(manifest.exports)
    .filter(
      ([, entry]) =>
        entry && typeof entry === 'object' && !JSON.stringify(entry).includes('"require"'),
    )
    .map(([subpath]) => subpath);
}

/** Package name → workspace directory, whose node_modules holds the package's installed dependencies. */
let workspaceDirs;
function workspaceDir(name) {
  workspaceDirs ??= new Map(
    listWorkspacePackageDirs(ROOT).map((dir) => [
      JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name,
      dir,
    ]),
  );
  return workspaceDirs.get(name);
}

// Resolves the specifier from the extracted package.json, so the package's own `exports` map is used.
const REQUIRE_PROBE =
  "require('node:module').createRequire(process.argv[1])(process.argv[2]); process.exit(0);";

/** `require()` every subpath not declared ESM-only, from the extracted tarball. */
function requireProblems(tarball, manifest) {
  if (!manifest.exports || typeof manifest.exports !== 'object') return [];
  const esmOnly = new Set(esmOnlySubpaths(manifest));
  const subpaths = Object.entries(manifest.exports)
    .filter(
      ([subpath, entry]) =>
        entry !== null &&
        subpath.startsWith('.') &&
        subpath !== './package.json' &&
        !subpath.includes('*') &&
        !esmOnly.has(subpath),
    )
    .map(([subpath]) => subpath);
  if (subpaths.length === 0) return [];
  const packageDir = workspaceDir(manifest.name);
  if (!packageDir) return [`has no workspace package to take its dependencies from`];
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'package-require-'));
  try {
    execFileSync('tar', ['-xzf', tarball, '-C', scratch]);
    symlinkSync(path.join(packageDir, 'node_modules'), path.join(scratch, 'node_modules'));
    const packageJson = path.join(scratch, 'package', 'package.json');
    return subpaths.flatMap((subpath) => {
      const specifier = subpath === '.' ? manifest.name : `${manifest.name}/${subpath.slice(2)}`;
      // A consumer's process does not carry this repository's NODE_OPTIONS (e.g. --conditions=source).
      const { status, signal, stderr } = spawnSync(
        process.execPath,
        ['-e', REQUIRE_PROBE, packageJson, specifier],
        { encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_OPTIONS: '' } },
      );
      if (status === 0) return [];
      const reason =
        stderr.split('\n').find((line) => /^\w*Error\b/u.test(line)) ?? signal ?? `exit ${status}`;
      return [
        `declares a require entry for ${subpath}, but require('${specifier}') fails: ${reason}`,
      ];
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const read = (tarball, file) =>
  execFileSync('tar', ['-xzOf', tarball, `package/${file}`], { encoding: 'utf8' });

const BUILTIN_SPECIFIERS = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
const isBuiltin = (specifier) => specifier.startsWith('node:') || BUILTIN_SPECIFIERS.has(specifier);
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/gu;

export function neutralShippedProblems(tarball, manifest, files) {
  const { exports } = manifest;
  const subpaths =
    exports &&
    typeof exports === 'object' &&
    Object.keys(exports).some((key) => key.startsWith('.'))
      ? Object.values(exports)
      : [exports];
  const entries = subpaths
    .filter((target) => !(target && typeof target === 'object' && target.browser === null))
    .flatMap((target) => declaredPaths({ exports: target }))
    .filter((file) => /^dist\/.+\.[cm]?js$/u.test(file));
  const problems = [];
  for (const entry of new Set(entries)) {
    const seen = new Set();
    const queue = [entry];
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file) || !files.has(file)) continue;
      seen.add(file);
      const specifiers = [...read(tarball, file).matchAll(SPECIFIER)].map((match) => match[1]);
      const builtins = specifiers.filter(isBuiltin);
      if (builtins.length)
        problems.push(`${entry} reaches ${[...new Set(builtins)].join(', ')} via ${file}`);
      for (const specifier of specifiers)
        if (specifier.startsWith('.'))
          queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)));
    }
  }
  return problems;
}

function runTool(name, tarball, extraArgs = []) {
  const [bin, ...args] = TOOLS[name];
  try {
    execFileSync(path.join(BIN, bin), [tarball, ...args, ...extraArgs], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return [];
  } catch (error) {
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
    return [`${name} failed:\n${output}`];
  }
}

/** `release` holds the release rule's ports, `{ registry, workspace }`, for an SDK publication. */
export async function verifyTarball(tarball, release) {
  const files = new Set(
    execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map((entry) => entry.replace(/^package\//u, '')),
  );
  const raw = execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' });
  const manifest = JSON.parse(raw);
  const problems = declaredPaths(manifest)
    .filter((entry) => !files.has(entry))
    .map((entry) => `declares ${entry} but the tarball does not contain it`);
  if (raw.includes('"workspace:')) problems.push('still contains a workspace: specifier');
  if (manifest.exports && manifest.exports['./package.json'] !== './package.json')
    problems.push('does not export ./package.json');
  if (!files.has('CHANGELOG.md')) problems.push('does not ship CHANGELOG.md');
  if (!files.has('README.md')) problems.push('does not ship README.md');
  const esmOnly = esmOnlySubpaths(manifest);
  problems.push(
    ...runTool('publint', tarball),
    ...runTool('attw', tarball, esmOnly.length ? ['--exclude-entrypoints', ...esmOnly] : []),
  );
  problems.push(...neutralShippedProblems(tarball, manifest, files));
  if (!NODE_FLOOR || manifest.engines?.node !== NODE_FLOOR)
    problems.push(`declares engines.node ${manifest.engines?.node ?? '(none)'}, not ${NODE_FLOOR}`);
  problems.push(...requireProblems(tarball, manifest));
  const notes = [];
  if (release && problems.length === 0) {
    const result = await releaseConsistency(tarball, manifest, release.registry, release.workspace);
    problems.push(...result.problems);
    for (const { name, version, latest } of result.shipsAfter)
      notes.push(`${name}@${version} ships in this release after it (registry latest ${latest})`);
    for (const { name, version, pinnedBy } of result.notAdmitting)
      notes.push(`${name}@${version}, pinned by ${pinnedBy.join(', ')}, does not admit it`);
  }
  return { name: manifest.name, problems, notes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const directory = process.argv[2];
  if (!directory) {
    process.stderr.write('usage: verify-tarballs.mjs <directory>\n');
    process.exit(1);
  }
  const tarballs = readdirSync(directory).filter((file) => file.endsWith('.tgz'));
  const sdk = process.env.RELEASE_COMPONENT === 'sdk';
  const scope = process.env.PRODUCT_PACKAGE_SCOPE;
  const registry = process.env.PROJECT_NPM_REGISTRY_URL;
  if (sdk && (!scope || !registry?.startsWith('https://'))) {
    process.stderr.write(
      'SDK publication requires PRODUCT_PACKAGE_SCOPE and an HTTPS PROJECT_NPM_REGISTRY_URL.\n',
    );
    process.exit(1);
  }
  const release = sdk
    ? { registry: npmReleaseRegistry(registry), workspace: readReleaseWorkspace(ROOT, scope) }
    : undefined;
  let failed = 0;
  for (const file of tarballs) {
    const { name, problems, notes } = await verifyTarball(path.join(directory, file), release);
    for (const note of notes) process.stdout.write(`ℹ️  ${name}: ${note}\n`);
    for (const problem of problems) process.stderr.write(`❌ ${name}: ${problem}\n`);
    if (problems.length) failed += 1;
  }
  if (tarballs.length === 0 || failed > 0) {
    process.stderr.write(`Tarball check failed (${failed} of ${tarballs.length} packages).\n`);
    process.exit(1);
  }
  process.stdout.write(
    `✓ ${tarballs.length} tarballs contain every declared file, pass publint and attw, and load with require()\n`,
  );
}
