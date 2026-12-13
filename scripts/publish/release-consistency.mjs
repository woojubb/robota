/**
 * The release rule: no maintained dependent whose declared range admits an SDK candidate may import
 * an entry or a name the candidate lacks, unless that dependent ships in the same release. Nothing
 * compares a package with its own past.
 *
 * The workspace manifests name the maintained dependents: every public workspace package of the
 * scope, at its registry `latest`, and every scope package that a workspace manifest pins at one
 * exact version without the workspace containing it, at that version. A workspace package ships in
 * this release when its manifest version is ahead of that `latest`. The registry and the scope are
 * the operator's environment, so the rule receives both as ports.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import semver from 'semver';
import ts from 'typescript';

import { listWorkspacePackageDirs } from '../harness/workspace-packages.mjs';

/**
 * @typedef {{ name: string, version: string }} IReleasePackage
 * @typedef {object} IReleaseRegistry
 * @property {(name: string, selector: string) => Promise<object | undefined>} manifest The
 *   manifest at `latest` or at one exact version: undefined only for a structured E404, and any
 *   other failure throws.
 * @property {(pkg: IReleasePackage, directory: string) => Promise<string>} tarball Downloads the
 *   package's tarball into `directory` and returns its path.
 * @typedef {object} IReleaseWorkspace
 * @property {IReleasePackage[]} publicPackages
 * @property {Array<IReleasePackage & { pinnedBy: string[] }>} pinnedArtifacts
 */

const run = promisify(execFile);
const WORKSPACE = path.resolve(import.meta.dirname, '../..');
const CODE = /(?:\.d\.[cm]?ts|\.[cm]?js)$/u;
const DECLARATION = /\.d\.[cm]?ts$/u;
const MAX_REGISTRY_CONCURRENCY = 4;
const VIEW_FIELDS = ['name', 'version', 'dependencies', 'optionalDependencies', 'peerDependencies'];
const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];
const esm = { label: 'Node ESM', kind: ts.ModuleKind.ESNext, runtime: true };
const cjs = { label: 'Node require', kind: ts.ModuleKind.CommonJS, runtime: true };
const importType = { label: 'TypeScript import', kind: ts.ModuleKind.ESNext, runtime: false };
const requireType = { label: 'TypeScript require', kind: ts.ModuleKind.CommonJS, runtime: false };

function unpack(tarball, root, name) {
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

function publicEntries(root, name, entries, mode) {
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

/** Each name under which `manifest` depends on `candidate`, and whether its range admits it. */
function candidateAliases(manifest, candidate) {
  const dependencies = {
    ...manifest.peerDependencies,
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
  };
  const aliasPrefix = `npm:${candidate.name}@`;
  return Object.entries(dependencies).flatMap(([alias, specifier]) => {
    if (typeof specifier !== 'string') return [];
    const range = specifier.startsWith(aliasPrefix)
      ? specifier.slice(aliasPrefix.length)
      : alias === candidate.name
        ? specifier
        : undefined;
    return range === undefined
      ? []
      : [{ alias, admits: semver.satisfies(candidate.version, range) }];
  });
}

function entityName(node) {
  while (node && ts.isQualifiedName(node)) node = node.left;
  return node?.text;
}

/** The `import(x)` call of `(await import(x)).name`, which takes `name` as a named import does. */
function memberImport(node) {
  if (!ts.isPropertyAccessExpression(node) || !ts.isParenthesizedExpression(node.expression))
    return;
  const awaited = node.expression.expression;
  if (!ts.isAwaitExpression(awaited) || !ts.isCallExpression(awaited.expression)) return;
  if (awaited.expression.expression.kind === ts.SyntaxKind.ImportKeyword) return awaited.expression;
}

/** Record the named or entry-only import contracts visible in published JS and declarations. */
function importsFrom(file, defaultTypeMode, add) {
  const declaration = DECLARATION.test(file.fileName);
  function mode(attributes) {
    for (const { name, value } of attributes?.elements ?? []) {
      if (name.text !== 'resolution-mode' || !ts.isStringLiteralLike(value)) continue;
      if (value.text === 'require') return requireType;
      if (value.text === 'import') return importType;
    }
    return defaultTypeMode;
  }
  function visit(node) {
    const member = memberImport(node);
    if (member) {
      add(member.arguments[0], esm, [node.name.text]);
      return;
    }
    if (ts.isImportDeclaration(node)) {
      const { name, namedBindings } = node.importClause ?? {};
      const named = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [];
      add(node.moduleSpecifier, declaration ? mode(node.attributes) : esm, [
        ...(name ? ['default'] : []),
        ...named.map((binding) => (binding.propertyName ?? binding.name).text),
      ]);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const named =
        node.exportClause && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : [];
      add(
        node.moduleSpecifier,
        declaration ? mode(node.attributes) : esm,
        named.map((binding) => (binding.propertyName ?? binding.name).text),
      );
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const named = entityName(node.qualifier);
      add(node.argument.literal, mode(node.attributes), named ? [named] : []);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression, requireType, []);
    } else if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) add(node.arguments[0], esm, []);
      if (ts.isIdentifier(node.expression) && node.expression.text === 'require')
        add(node.arguments[0], cjs, []);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

function contractImports(directory, manifest, aliases) {
  const requirements = new Map();
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && CODE.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
  for (const absolute of files) {
    const relative = path.relative(directory, absolute);
    const source = readFileSync(absolute, 'utf8');
    const file = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest);
    const importDeclaration =
      file.fileName.endsWith('.d.mts') ||
      (file.fileName.endsWith('.d.ts') && manifest.type === 'module');
    importsFrom(file, importDeclaration ? importType : requireType, (literal, mode, names) => {
      if (!literal || !ts.isStringLiteralLike(literal)) return;
      const alias = aliases.find(
        (candidate) => literal.text === candidate || literal.text.startsWith(`${candidate}/`),
      );
      if (!alias) return;
      const subpath = literal.text.slice(alias.length);
      // The package manifest is already a required export of every release tarball.
      if (subpath === '/package.json') return;
      const entry = subpath ? `.${subpath}` : '.';
      for (const name of names.length ? names : [undefined]) {
        const key = JSON.stringify([mode.label, literal.text, name]);
        if (!requirements.has(key))
          requirements.set(key, { entry, file: relative, imported: literal.text, name, mode });
      }
    });
  }
  return [...requirements.values()];
}

/** Every entry or name a held dependent imports from the unpacked candidate that it lacks. */
function missingImports(tarball, candidate, dependents, scratch) {
  unpack(tarball, scratch, candidate.name);
  const imports = dependents.flatMap(({ name, archive, remedy }) => {
    const manifest = unpack(archive, scratch, name);
    const aliases = candidateAliases(manifest, candidate)
      .filter(({ admits }) => admits)
      .map(({ alias }) => alias);
    const directory = path.join(scratch, 'node_modules', name);
    return contractImports(directory, manifest, aliases).map((requirement) => ({
      ...requirement,
      dependent: `${name}@${manifest.version}`,
      remedy,
    }));
  });
  return [esm, cjs, importType, requireType].flatMap((mode) => {
    const requirements = imports.filter((item) => item.mode === mode);
    if (requirements.length === 0) return [];
    const entries = [...new Set(requirements.map((item) => item.entry))];
    const candidateExports = publicEntries(scratch, candidate.name, entries, mode);
    return requirements.flatMap(({ dependent, imported, file, entry, name, remedy }) => {
      const specifier = entry === '.' ? candidate.name : `${candidate.name}/${entry.slice(2)}`;
      const bindings = candidateExports.get(specifier);
      if (!bindings)
        return [
          `${dependent} uses unavailable ${mode.label} entry '${imported}' in ${file}; ${remedy}`,
        ];
      if (name !== undefined && !bindings.has(name))
        return [
          `${dependent} needs ${mode.label} export '${name}' from '${imported}' in ${file}; ${remedy}`,
        ];
      return [];
    });
  });
}

async function batches(items, operation) {
  const results = [];
  for (let start = 0; start < items.length; start += MAX_REGISTRY_CONCURRENCY) {
    const batch = await Promise.allSettled(
      items.slice(start, start + MAX_REGISTRY_CONCURRENCY).map(operation),
    );
    for (const result of batch) {
      if (result.status === 'rejected') throw result.reason;
      if (result.value) results.push(result.value);
    }
  }
  return results;
}

/** A workspace package ships in this release when its version is ahead of the registry's latest. */
export function shipsInRelease(workspacePackage, latest) {
  return semver.gt(workspacePackage.version, latest.version);
}

/**
 * Apply the release rule to the packed `tarball` of `candidate`. Returns the problems that refuse
 * publication, the excused dependents that ship after the candidate, and the pinned artifacts whose
 * declared range excludes it, which do not refuse it.
 * @param {string} tarball
 * @param {IReleasePackage} candidate
 * @param {IReleaseRegistry} registry
 * @param {IReleaseWorkspace} workspace
 */
export async function releaseConsistency(tarball, candidate, registry, workspace) {
  const maintained = [
    ...workspace.publicPackages
      .filter(({ name }) => name !== candidate.name)
      .map((sibling) => ({ ...sibling, selector: 'latest' })),
    ...workspace.pinnedArtifacts.map((artifact) => ({ ...artifact, selector: artifact.version })),
  ];
  const found = await batches(maintained, async ({ name, version, selector, pinnedBy }) => {
    const manifest = await registry.manifest(name, selector);
    // A package the registry has never served has no installation to break.
    if (manifest === undefined) return undefined;
    if (
      manifest?.name !== name ||
      !semver.valid(manifest.version) ||
      (pinnedBy && manifest.version !== version)
    )
      throw new Error(`The registry returned an invalid manifest for ${name}@${selector}.`);
    const aliases = candidateAliases(manifest, candidate);
    if (aliases.length === 0) return undefined;
    if (!aliases.some(({ admits }) => admits))
      return pinnedBy ? { notAdmitting: { name, version, pinnedBy } } : undefined;
    if (pinnedBy) return { held: { name, version, remedy: `pinned by ${pinnedBy.join(', ')}` } };
    if (shipsInRelease({ version }, manifest))
      return { shipsAfter: { name, version, latest: manifest.version } };
    const remedy = 'add its changeset so it ships in this release';
    return { held: { name, version: manifest.version, remedy } };
  });
  const shipsAfter = found.flatMap((result) => result.shipsAfter ?? []);
  const notAdmitting = found.flatMap((result) => result.notAdmitting ?? []);
  const held = found.flatMap((result) => result.held ?? []);
  if (held.length === 0) return { problems: [], shipsAfter, notAdmitting };
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'sdk-release-consistency-'));
  try {
    const dependents = await batches(held, async ({ name, version, remedy }) => ({
      name,
      remedy,
      archive: await registry.tarball({ name, version }, scratch),
    }));
    const problems = missingImports(tarball, candidate, dependents, scratch);
    return { problems, shipsAfter, notAdmitting };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The maintained dependents that the workspace manifests under `root` declare for `scope`.
 * @returns {IReleaseWorkspace}
 */
export function readReleaseWorkspace(root, scope) {
  const manifests = listWorkspacePackageDirs(root).map((directory) => {
    const file = path.join(directory, 'package.json');
    return { file: path.relative(root, file), manifest: JSON.parse(readFileSync(file, 'utf8')) };
  });
  const contained = new Set(manifests.map(({ manifest }) => manifest.name));
  const pinned = new Map();
  for (const { file, manifest } of manifests)
    for (const field of DEPENDENCY_FIELDS)
      for (const [key, specifier] of Object.entries(manifest[field] ?? {})) {
        const alias = /^npm:(.+)@([^@]+)$/u.exec(specifier);
        const name = alias ? alias[1] : key;
        const version = semver.valid(alias ? alias[2] : specifier);
        if (!version || !name.startsWith(`${scope}/`) || contained.has(name)) continue;
        const artifact = pinned.get(`${name}@${version}`) ?? { name, version, pinnedBy: [] };
        if (!artifact.pinnedBy.includes(file)) artifact.pinnedBy.push(file);
        pinned.set(`${name}@${version}`, artifact);
      }
  const byName = (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version);
  return {
    publicPackages: manifests
      .filter(({ manifest }) => !manifest.private && manifest.name?.startsWith(`${scope}/`))
      .map(({ manifest: { name, version } }) => ({ name, version }))
      .sort(byName),
    pinnedArtifacts: [...pinned.values()].sort(byName),
  };
}

function parseJson(output) {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

/** Run npm from the workspace, so its npm scope and registry configuration apply. */
async function npmJson(args, failure, allowMissing = false) {
  const signal = AbortSignal.timeout(60_000);
  let stdout;
  try {
    ({ stdout } = await run('npm', [...args, '--json'], { cwd: WORKSPACE, signal }));
  } catch (error) {
    if (signal.aborted) throw new Error(`${failure} The registry did not answer in time.`);
    if (allowMissing && error.code === 1 && parseJson(error.stdout)?.error?.code === 'E404')
      return undefined;
    throw new Error(failure);
  }
  const result = parseJson(stdout);
  if (result === undefined) throw new Error(failure);
  return result;
}

/**
 * The registry at `url`, read through the npm client.
 * @returns {IReleaseRegistry}
 */
export function npmReleaseRegistry(url) {
  return {
    manifest: (name, selector) =>
      npmJson(
        ['view', `${name}@${selector}`, ...VIEW_FIELDS, '--registry', url, '--prefer-online'],
        `Could not read the published manifest for ${name}.`,
        true,
      ),
    async tarball({ name, version }, directory) {
      const spec = `${name}@${version}`;
      const packed = await npmJson(
        ['pack', spec, '--ignore-scripts', '--registry', url, '--pack-destination', directory],
        `Could not download ${spec}.`,
      );
      const archive = Array.isArray(packed) ? packed[0] : undefined;
      if (
        archive?.name !== name ||
        archive.version !== version ||
        typeof archive.filename !== 'string' ||
        path.basename(archive.filename) !== archive.filename
      )
        throw new Error(`npm did not return the expected ${spec} tarball.`);
      return path.join(directory, archive.filename);
    },
  };
}
