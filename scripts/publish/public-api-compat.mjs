import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import semver from 'semver';
import ts from 'typescript';

const modes = [
  { label: 'Node ESM', kind: ts.ModuleKind.ESNext, runtime: true },
  { label: 'TypeScript import', kind: ts.ModuleKind.ESNext, runtime: false },
  { label: 'TypeScript require', kind: ts.ModuleKind.CommonJS, runtime: false },
];

export function previousCompatibleVersion(candidate, published) {
  if (!semver.valid(candidate) || published.some((version) => !semver.valid(version)))
    throw new Error('Release version history must contain valid npm versions.');
  return semver
    .rsort(published)
    .find((version) => semver.lt(version, candidate) && semver.satisfies(candidate, `^${version}`));
}

export function unpack(tarball, root, name) {
  if (!/^@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/u.test(name))
    throw new Error('Expected an exact scoped SDK name.');
  const directory = path.join(root, 'node_modules', name);
  mkdirSync(directory, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', directory, '--strip-components=1'], {
    timeout: 15_000,
  });
  const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
  if (manifest.name !== name) throw new Error(`Expected ${name} in ${path.basename(tarball)}.`);
  return manifest;
}

function subpaths(manifest) {
  if (manifest.exports === undefined) return ['.'];
  const keys = Object.keys(manifest.exports ?? {}).filter((key) => key.startsWith('.'));
  return (keys.length > 0 ? keys : ['.']).filter(
    (key) => key !== './package.json' && !key.includes('*'),
  );
}

function aliasSource(declaration) {
  for (let node = declaration; node; node = node.parent) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
    if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference))
      return node.moduleReference.expression;
  }
}

/** Bare dependency aliases remain opaque because only this SDK is unpacked. */
function reachesExternalModule(symbol, checker, packageName) {
  const visited = new Set();
  for (
    let alias = symbol;
    alias && !visited.has(alias);
    alias = checker.getImmediateAliasedSymbol(alias)
  ) {
    if (!(alias.flags & ts.SymbolFlags.Alias)) return false;
    visited.add(alias);
    for (const declaration of alias.getDeclarations() ?? []) {
      const source = aliasSource(declaration);
      if (!source || !ts.isStringLiteralLike(source)) continue;
      const specifier = source.text;
      if (
        !ts.isExternalModuleNameRelative(specifier) &&
        !specifier.startsWith('#') &&
        specifier !== packageName &&
        !specifier.startsWith(`${packageName}/`)
      )
        return true;
    }
  }
  return false;
}

export function publicEntries(root, name, entries, mode) {
  const options = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    allowJs: true,
    noDtsResolution: mode.runtime,
    // Follow relative JS imports throughout the extracted package under node_modules.
    maxNodeModuleJsDepth: mode.runtime ? Infinity : 0,
    noLib: true,
    types: [],
  };
  const targets = new Map();
  for (const entry of entries) {
    const specifier = entry === '.' ? name : `${name}/${entry.slice(2)}`;
    const file = ts.resolveModuleName(
      specifier,
      path.join(root, 'consumer.ts'),
      options,
      ts.sys,
      undefined,
      undefined,
      mode.kind,
    ).resolvedModule?.resolvedFileName;
    if (file && (mode.runtime ? /\.[cm]?js$/u : /\.d\.[cm]?ts$/u).test(file))
      targets.set(specifier, file);
  }
  const program = ts.createProgram([...new Set(targets.values())], options);
  const checker = program.getTypeChecker();
  return new Map(
    [...targets].map(([specifier, file]) => {
      const module = checker.getSymbolAtLocation(program.getSourceFile(file));
      const exports = new Map();
      for (const symbol of module ? checker.getExportsOfModule(module) : []) {
        const target =
          symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
        if (target.getDeclarations()?.length)
          exports.set(symbol.name, Boolean(target.flags & ts.SymbolFlags.Type));
        else if (reachesExternalModule(symbol, checker, name)) exports.set(symbol.name, undefined);
      }
      return [specifier, exports];
    }),
  );
}

/** Compare public named JavaScript and declaration exports as a downstream Node consumer sees them. */
export function comparePublicApi(previous, candidate, name) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'sdk-export-compat-'));
  try {
    const publishedRoot = path.join(scratch, 'published');
    const candidateRoot = path.join(scratch, 'candidate');
    const published = unpack(previous, publishedRoot, name);
    unpack(candidate, candidateRoot, name);
    const entries = subpaths(published);
    return modes.flatMap((mode) => {
      const before = publicEntries(publishedRoot, name, entries, mode);
      const after = publicEntries(candidateRoot, name, entries, mode);
      return [...before].flatMap(([entry, exports]) => {
        const candidateExports = after.get(entry);
        if (!candidateExports) return [`${mode.label} entry '${entry}' is no longer available`];
        return [...exports.keys()].sort().flatMap((exported) => {
          if (!candidateExports.has(exported))
            return [`${mode.label} entry '${entry}' no longer exports '${exported}'`];
          if (!mode.runtime && exports.get(exported) && candidateExports.get(exported) === false)
            return [`${mode.label} entry '${entry}' no longer exposes a type named '${exported}'`];
          return [];
        });
      });
    });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function registryCommand(args, cwd, { allowMissing = false } = {}) {
  const result = spawnSync('npm', [...args, '--json'], { cwd, encoding: 'utf8', timeout: 30_000 });
  const data = result.stdout && JSON.parse(result.stdout);
  if (result.status === 0) return data;
  if (allowMissing && data?.error?.code === 'E404') return [];
  throw new Error(
    `npm ${args[0]} failed while checking the previous SDK release (${data?.error?.code ?? result.error?.code ?? result.status}).`,
  );
}

export function packArgs(name, version, registry, directory) {
  return [
    'pack',
    `${name}@${version}`,
    '--ignore-scripts',
    '--registry',
    registry,
    '--pack-destination',
    directory,
  ];
}

export function packedArchive(result, name, version, directory) {
  const [archive] = result;
  if (
    archive?.name !== name ||
    archive.version !== version ||
    typeof archive.filename !== 'string' ||
    path.basename(archive.filename) !== archive.filename
  )
    throw new Error(`npm did not return the expected ${name}@${version} tarball.`);
  return path.join(directory, archive.filename);
}

export function publishedCompatibilityProblems(candidate, manifest) {
  const registry = process.env.PROJECT_NPM_REGISTRY_URL;
  const scope = process.env.PRODUCT_PACKAGE_SCOPE;
  const selected = process.env.RELEASE_PACKAGE;
  if (
    !registry?.startsWith('https://') ||
    !scope ||
    !selected ||
    manifest.name !== `${scope}/${selected}`
  )
    throw new Error(
      'The compatibility check requires the selected SDK and configured HTTPS registry.',
    );
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'sdk-published-api-'));
  try {
    const { name, version } = manifest;
    const versions = registryCommand(
      ['view', name, 'versions', '--registry', registry, '--prefer-online'],
      scratch,
      { allowMissing: true },
    );
    if (!Array.isArray(versions) && typeof versions !== 'string')
      throw new Error(`${name} has no valid npm version history.`);
    const previous = previousCompatibleVersion(version, [versions].flat());
    if (!previous) return [];
    const pack = registryCommand(packArgs(name, previous, registry, scratch), scratch);
    const archive = packedArchive(pack, name, previous, scratch);
    return comparePublicApi(archive, candidate, name).map(
      (problem) => `${problem} since ${name}@${previous}`,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
