import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import semver from 'semver';
import ts from 'typescript';

import { listWorkspacePackageDirs } from '../harness/workspace-packages.mjs';
import { packArgs, packedArchive, publicEntries, unpack } from './public-api-compat.mjs';

const run = promisify(execFile);
const WORKSPACE = path.resolve(import.meta.dirname, '../..');
const CODE = /(?:\.d\.[cm]?ts|\.[cm]?js)$/u;
const DECLARATION = /\.d\.[cm]?ts$/u;
const MAX_REGISTRY_CONCURRENCY = 4;
const esm = { label: 'Node ESM', kind: ts.ModuleKind.ESNext, runtime: true };
const cjs = { label: 'Node require', kind: ts.ModuleKind.CommonJS, runtime: true };
const importType = { label: 'TypeScript import', kind: ts.ModuleKind.ESNext, runtime: false };
const requireType = { label: 'TypeScript require', kind: ts.ModuleKind.CommonJS, runtime: false };

export function compatibleDonorAliases(consumer, donor) {
  const dependencies = {
    ...consumer.peerDependencies,
    ...consumer.dependencies,
    ...consumer.optionalDependencies,
  };
  const aliasPrefix = `npm:${donor.name}@`;
  return Object.entries(dependencies).flatMap(([alias, specifier]) => {
    if (typeof specifier !== 'string') return [];
    const range = specifier.startsWith(aliasPrefix)
      ? specifier.slice(aliasPrefix.length)
      : alias === donor.name
        ? specifier
        : undefined;
    return range && semver.satisfies(donor.version, range) ? [alias] : [];
  });
}

function entityName(node) {
  while (node && ts.isQualifiedName(node)) node = node.left;
  return node?.text;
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

function compareArchives(candidate, donor, consumers, scratch) {
  unpack(candidate, scratch, donor.name);
  const imports = consumers.flatMap(({ tarball, name: consumer }) => {
    const manifest = unpack(tarball, scratch, consumer);
    const aliases = compatibleDonorAliases(manifest, donor);
    if (aliases.length === 0) return [];
    const directory = path.join(scratch, 'node_modules', consumer);
    return contractImports(directory, manifest, aliases).map((requirement) => ({
      ...requirement,
      consumer: `${consumer}@${manifest.version}`,
    }));
  });
  return [esm, cjs, importType, requireType].flatMap((mode) => {
    const requirements = imports.filter((item) => item.mode === mode);
    if (requirements.length === 0) return [];
    const entries = [...new Set(requirements.map((item) => item.entry))];
    const candidateExports = publicEntries(scratch, donor.name, entries, mode);
    return requirements.flatMap(({ consumer, imported, file, entry, name }) => {
      const specifier = entry === '.' ? donor.name : `${donor.name}/${entry.slice(2)}`;
      const bindings = candidateExports.get(specifier);
      if (!bindings)
        return [`${consumer} uses unavailable ${mode.label} entry '${imported}' in ${file}`];
      if (name !== undefined && !bindings.has(name))
        return [`${consumer} needs ${mode.label} export '${name}' from '${imported}' in ${file}`];
      return [];
    });
  });
}

export function compareConsumerArchives(candidate, donor, consumers) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'sdk-consumer-archives-'));
  try {
    return compareArchives(candidate, donor, consumers, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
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

function parseNpmJson(output) {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}

async function npmJson(args, { signal, failure, allowMissing = false }) {
  let stdout;
  try {
    ({ stdout } = await run('npm', [...args, '--json'], { cwd: WORKSPACE, signal }));
  } catch (error) {
    if (signal.aborted) throw new Error('Timed out checking published SDK consumers.');
    if (allowMissing && error.code === 1 && parseNpmJson(error.stdout)?.error?.code === 'E404')
      return undefined;
    throw new Error(failure);
  }
  const result = parseNpmJson(stdout);
  if (result === undefined) throw new Error(failure);
  return result;
}

export async function publishedConsumerProblems(candidate, donor) {
  const scope = process.env.PRODUCT_PACKAGE_SCOPE;
  const registry = process.env.PROJECT_NPM_REGISTRY_URL;
  if (!registry?.startsWith('https://') || !scope || !donor.name.startsWith(`${scope}/`))
    throw new Error(
      'The consumer check requires the selected SDK scope and configured HTTPS registry.',
    );
  const names = listWorkspacePackageDirs(WORKSPACE)
    .map((directory) => JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8')))
    .filter(
      ({ name, private: isPrivate }) =>
        !isPrivate && name?.startsWith(`${scope}/`) && name !== donor.name,
    )
    .map(({ name }) => name)
    .sort();
  const signal = AbortSignal.timeout(60_000);
  const consumers = await batches(names, async (name) => {
    // Run inside the generated workspace so its npm scope and registry configuration applies.
    const manifest = await npmJson(
      [
        'view',
        `${name}@latest`,
        'name',
        'version',
        'dependencies',
        'optionalDependencies',
        'peerDependencies',
        '--registry',
        registry,
        '--prefer-online',
      ],
      {
        signal,
        allowMissing: true,
        failure: `Could not read the published manifest for ${name}.`,
      },
    );
    if (manifest === undefined) return;
    if (manifest?.name !== name || !semver.valid(manifest.version))
      throw new Error(`The registry returned an invalid published manifest for ${name}.`);
    if (compatibleDonorAliases(manifest, donor).length > 0) return manifest;
  });
  if (consumers.length === 0) return [];

  const scratch = mkdtempSync(path.join(os.tmpdir(), 'sdk-published-consumers-'));
  try {
    const packed = await batches(consumers, async ({ name, version }) => {
      const result = await npmJson(packArgs(name, version, registry, scratch), {
        signal,
        failure: `Could not download published SDK consumer ${name}@${version}.`,
      });
      return { name, tarball: packedArchive(result, name, version, scratch) };
    });
    return compareArchives(candidate, donor, packed, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
