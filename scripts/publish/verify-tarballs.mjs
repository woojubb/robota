#!/usr/bin/env node
/**
 * Check the packed tarballs of one release component and retain those to upload. The release rule in
 * `release-set.mjs` holds for all of them. To upload are the SDK packages whose version the registry does not have;
 * the command line has one package, whose upload decides about its version. Those to upload, as a whole:
 * - load as a consumer installs them: each tarball is unpacked beside links to the packages its manifest declares, a
 *   sibling as its unpacked tarball and a third party from the workspace's install, and `import()`, and `require()`
 *   where an entry declares it, runs for every JavaScript entry in its own Node process. A sibling that is not
 *   uploaded is the registry's own tarball, not this workspace's build of that version, and keeps the sibling rule
 *   too. The layout tools below only read files, so an undeclared dependency, a missing export or a chunk left out of
 *   a tarball passes them.
 * For each tarball to upload:
 * - every file a package declares (main, module, types, exports, bin) is inside its tarball, and no
 *   `workspace:` specifier remains — catches a build that left `dist` empty or unpacked (for example a
 *   symlinked `dist`, which `pnpm pack` skips);
 * - the manifest declares the release's `engines.node` (agent-core's value), so every package names the
 *   same supported Node and a consumer below it is warned at install;
 * - `publint --strict` finds no errors or warnings in the package layout;
 * - `attw` (Are The Types Wrong) finds no type-resolution problem for Node 16+ ESM/CJS and bundlers.
 *   Subpaths that declare no `require` condition are ESM-only by design and are left out of attw;
 * - no file shipped for a platform-neutral subpath (one whose `exports` entry does not map
 *   `"browser": null`, ARCHITECTURE.md "Runtime platforms") reaches a Node built-in through a static
 *   import, a dynamic `import()` or a `require()`, bare or `node:`-prefixed. The source check in
 *   `pnpm lint` proves the source graph; this proves what the build actually shipped;
 * - `./package.json` is exported (a strict `exports` map otherwise hides it from
 *   `require('<package>/package.json')`), and the package's README.md (npm's package page) and
 *   CHANGELOG.md ship with it.
 *
 * Usage: node scripts/publish/verify-tarballs.mjs <directory-with-tgz-files> <empty-directory-for-those-to-upload>
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';

import { releasePackages } from '../harness/workspace-packages.mjs';
import { publishedDist, publishedSiblings } from './registry-versions.mjs';
import {
  concurrently,
  readReleaseTarballs,
  releaseNames,
  releaseSetProblems,
  retainRelease,
  siblingProblems,
  versionsOf,
} from './release-set.mjs';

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

const PROBES = {
  import: ['module', 'await import(process.argv[1]); process.exit(0);'],
  require: ['commonjs', 'require(process.argv[1]); process.exit(0);'],
};

/**
 * Loads every JavaScript entry of the packed `packages`, with the tarballs in `siblings` for the ones they name.
 * @param {Array<{ tarball: string, manifest: object }>} packages
 * @param {Array<{ tarball: string, manifest: object }>} siblings
 * @param {(name: string) => string} installedDir The `node_modules` that holds a package's third-party dependencies.
 */
export function loadProblems(packages, siblings, installedDir) {
  // Node names a module by its real path, so the scratch directory is used by that name too.
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'release-set-')));
  // Apart from each other, so that a sibling is found only through the manifest that declares it.
  const unpacked = [...packages, ...siblings];
  const directories = new Map(
    unpacked.map(({ manifest }, index) => [manifest.name, path.join(scratch, String(index))]),
  );
  const problems = [];
  try {
    for (const { tarball, manifest } of unpacked) {
      const directory = directories.get(manifest.name);
      mkdirSync(directory);
      execFileSync('tar', ['-xzf', tarball, '-C', directory, '--strip-components=1']);
      const { dependencies, optionalDependencies, peerDependencies } = manifest;
      for (const name of Object.keys({
        ...dependencies,
        ...optionalDependencies,
        ...peerDependencies,
      })) {
        const link = path.join(directory, 'node_modules', name);
        mkdirSync(path.dirname(link), { recursive: true });
        symlinkSync(directories.get(name) ?? path.join(installedDir(manifest.name), name), link);
      }
    }
    for (const { manifest } of packages) {
      const entries = Object.entries(manifest.exports ?? {}).filter(([, entry]) =>
        declaredPaths({ exports: entry }).some((file) => /\.[cm]?js$/u.test(file)),
      );
      if (!entries.length) problems.push(`${manifest.name}: exports no JavaScript entry`);
      for (const [subpath, entry] of entries)
        for (const kind of JSON.stringify(entry).includes('"require"')
          ? ['import', 'require']
          : ['import']) {
          const specifier = `${manifest.name}${subpath.slice(1)}`;
          const [type, code] = PROBES[kind];
          // Imports need native bindings. Deny incidental writes and child processes in Node's APIs.
          // Preparation still trusts build tools and native code running as the runner user.
          const { status, signal, stderr } = spawnSync(
            process.execPath,
            ['--permission', '--allow-fs-read=*', '--allow-addons', `--input-type=${type}`, '-e', code, specifier],
            {
              cwd: directories.get(manifest.name),
              encoding: 'utf8',
              timeout: 60_000,
              env: { PATH: process.env.PATH, HOME: scratch },
            },
          );
          if (status === 0) continue;
          const reason =
            stderr.split('\n').find((line) => /^\w*Error\b/u.test(line)) ??
            signal ??
            `exit ${status}`;
          problems.push(`${kind} of ${specifier} fails: ${reason}`);
        }
    }
    return problems;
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

function layoutProblems({ tarball, manifest }) {
  const files = new Set(
    execFileSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .map((entry) => entry.replace(/^package\//u, '')),
  );
  const problems = declaredPaths(manifest)
    .filter((entry) => !files.has(entry))
    .map((entry) => `declares ${entry} but the tarball does not contain it`);
  if (JSON.stringify(manifest).includes('"workspace:'))
    problems.push('still contains a workspace: specifier');
  if (manifest.exports && manifest.exports['./package.json'] !== './package.json')
    problems.push('does not export ./package.json');
  if (!files.has('CHANGELOG.md')) problems.push('does not ship CHANGELOG.md');
  if (!files.has('README.md')) problems.push('does not ship README.md');
  const esmOnly = esmOnlySubpaths(manifest);
  problems.push(
    ...runTool('publint', tarball),
    ...runTool('attw', tarball, esmOnly.length ? ['--exclude-entrypoints', ...esmOnly] : []),
    ...neutralShippedProblems(tarball, manifest, files),
  );
  if (!NODE_FLOOR || manifest.engines?.node !== NODE_FLOOR)
    problems.push(`declares engines.node ${manifest.engines?.node ?? '(none)'}, not ${NODE_FLOOR}`);
  return problems.map((problem) => `${manifest.name}: ${problem}`);
}

function refuse(problems) {
  if (!problems.length) return;
  for (const problem of problems) process.stderr.write(`❌ ${problem}\n`);
  process.stderr.write(`Release check failed (${problems.length} problems).\n`);
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const [directory, uploadDirectory] = process.argv.slice(2);
  const {
    PRODUCT_PACKAGE_SCOPE: scope,
    PROJECT_NPM_REGISTRY_URL: registry,
    RELEASE_COMPONENT: component = 'sdk',
  } = process.env;
  if (!uploadDirectory || !scope || !registry) {
    process.stderr.write(
      'usage: PRODUCT_PACKAGE_SCOPE=<scope> PROJECT_NPM_REGISTRY_URL=<url> verify-tarballs.mjs <directory> <upload-directory>\n',
    );
    process.exit(1);
  }
  const packages = readReleaseTarballs(directory);
  refuse(releaseSetProblems(packages, releaseNames(ROOT, component, scope), scope));
  const versions = versionsOf(packages);
  const dists = new Map();
  if (component === 'sdk')
    await concurrently([...versions], 6, async ([name, version]) =>
      dists.set(name, await publishedDist(name, version, registry)),
    );
  const uploads = packages.filter(({ manifest }) => !dists.get(manifest.name));
  refuse(uploads.flatMap(layoutProblems));

  const scratch = mkdtempSync(path.join(os.tmpdir(), 'published-siblings-'));
  process.once('exit', () => rmSync(scratch, { recursive: true, force: true }));
  const siblings = await publishedSiblings(uploads, versions, dists, scratch);
  refuse(
    siblingProblems(
      siblings.map(({ manifest }) => manifest),
      versions,
      scope,
    ).map((problem) => `already published: ${problem}; it needs a new version`),
  );
  const installed = new Map(releasePackages(ROOT, component).map(({ name, dir }) => [name, dir]));
  refuse(loadProblems(uploads, siblings, (name) => path.join(installed.get(name), 'node_modules')));
  retainRelease(uploadDirectory, uploads, versions);
  const list = (entries) =>
    entries.map(({ manifest }) => `  ${manifest.name}@${manifest.version}\n`).join('');
  process.stdout.write(
    `✓ ${packages.length} tarballs are the whole ${component} component and name their siblings exactly\n` +
      (uploads.length
        ? `✓ ${uploads.length} to upload, which pass the layout checks and load as they will be installed:\n${list(uploads)}`
        : '✓ nothing to upload: the registry has every version\n') +
      (siblings.length
        ? `✓ loaded with the registry's own tarballs of ${siblings.length} siblings they name:\n${list(siblings)}`
        : ''),
  );
}
