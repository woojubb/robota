#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { gt, valid } from 'semver';
import { parse, stringify } from 'yaml';

import { isEntryPoint } from '../harness/entrypoint.mjs';
import {
  listExamplePackageDirs,
  listWorkspacePackageDirs,
  regenerateLockfile,
} from '../harness/workspace-packages.mjs';

const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const alias = /^npm:(.+)@([^@]+)$/u;

// Moves every exact alias of a workspace package to that package's current workspace version.
export function adoptWorkspaceVersions(manifest, workspaceVersions) {
  const moves = [];
  for (const section of sections) {
    for (const [name, from] of Object.entries(manifest[section] ?? {})) {
      const match = alias.exec(from);
      const current = match && workspaceVersions.get(match[1]);
      if (!current || !valid(match[2]) || match[2] === current) continue;
      if (gt(match[2], current))
        throw new Error(`${name} pins ${from}, ahead of its workspace version ${current}`);
      const to = `npm:${match[1]}@${current}`;
      manifest[section][name] = to;
      moves.push({ alias: name, from, to });
    }
  }
  return moves;
}

// Reports every workspace package that an importer pinning one by alias resolves at more than one version.
export function splitSdkResolutions(lock, workspaceNames) {
  const { importers = {}, snapshots = {} } = typeof lock === 'string' ? parse(lock) : lock;
  const target = (name, version) => {
    const real = /^(@?[^@(]+)@/u.exec(version);
    return real ? [real[1], version.slice(real[1].length + 1)] : [name, version];
  };
  const lines = [];
  for (const [importer, entry] of Object.entries(importers)) {
    const roots = sections.flatMap((section) => Object.entries(entry[section] ?? {}));
    if (
      !roots.some(([, dep]) =>
        workspaceNames.some((name) => dep.specifier?.startsWith(`npm:${name}@`)),
      )
    )
      continue;
    const seen = new Set();
    const versions = new Map();
    const visit = (name, version) => {
      if (version.startsWith('link:')) return;
      const [real, resolved] = target(name, version);
      const key = `${real}@${resolved}`;
      if (seen.has(key)) return;
      seen.add(key);
      if (workspaceNames.includes(real)) {
        const base = resolved.replace(/\(.*$/u, '');
        versions.set(real, new Set([...(versions.get(real) ?? []), base]));
      }
      const snapshot = snapshots[key];
      for (const field of ['dependencies', 'optionalDependencies'])
        for (const [dep, depVersion] of Object.entries(snapshot?.[field] ?? {}))
          visit(dep, depVersion);
    };
    for (const [name, dep] of roots) visit(name, dep.version);
    for (const [name, set] of versions)
      if (set.size > 1) lines.push(`${importer}: ${name} at ${[...set].sort().join(', ')}`);
  }
  return lines;
}

// Reads every package, app and example under root and moves the aliases in memory; writes nothing.
export function planAdoption(root) {
  const read = (dir) => {
    const file = path.join(dir, 'package.json');
    const original = readFileSync(file, 'utf8');
    return { file, original, manifest: JSON.parse(original) };
  };
  const workspace = listWorkspacePackageDirs(root).map(read);
  const manifests = [...workspace, ...listExamplePackageDirs(root).map(read)];
  const versions = new Map(workspace.map(({ manifest }) => [manifest.name, manifest.version]));
  const changed = manifests
    .map((entry) => ({ ...entry, moves: adoptWorkspaceVersions(entry.manifest, versions) }))
    .filter(({ moves }) => moves.length > 0);
  return { manifests, names: [...versions.keys()], changed };
}

function main() {
  const apply = process.argv[2] === '--apply';
  if (process.argv.length > 3 || (process.argv[2] && !apply))
    throw new Error('Usage: node scripts/product/adopt-sdk-pins.mjs [--apply]');
  const root = path.resolve(import.meta.dirname, '../..');
  const { manifests, names, changed } = planAdoption(root);
  const lockFile = path.join(root, 'pnpm-lock.yaml');
  const originalLock = readFileSync(lockFile, 'utf8');
  for (const { file, moves } of changed)
    for (const move of moves)
      console.log(`${path.relative(root, file)} ${move.alias} ${move.from} -> ${move.to}`);
  const report = (lines) => lines.forEach((line) => console.log(`split ${line}`));
  if (!apply) return report(splitSdkResolutions(originalLock, names));
  try {
    for (const { file, manifest } of changed)
      writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
    // Drop every resolution of a workspace-published package, keeping links to workspace sources, so
    // regeneration resolves each one afresh to a single version.
    const lock = parse(originalLock);
    const published = (key) => names.some((name) => key.startsWith(`${name}@`));
    for (const table of [lock.packages ?? {}, lock.snapshots ?? {}])
      for (const key of Object.keys(table)) if (published(key)) delete table[key];
    for (const entry of Object.values(lock.importers ?? {}))
      for (const section of sections)
        for (const [name, dep] of Object.entries(entry[section] ?? {}))
          if (names.includes(name) && !String(dep.version).startsWith('link:'))
            delete entry[section][name];
    writeFileSync(lockFile, stringify(lock));
    regenerateLockfile(root);
    const split = splitSdkResolutions(readFileSync(lockFile, 'utf8'), names);
    if (split.length) {
      report(split);
      throw new Error('The regenerated lockfile still resolves a package at more than one version');
    }
  } catch (error) {
    for (const { file, original } of manifests) writeFileSync(file, original);
    writeFileSync(lockFile, originalLock);
    throw error;
  }
}

if (isEntryPoint(import.meta)) main();
