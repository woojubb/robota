#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { gt, valid } from 'semver';

import { isEntryPoint } from '../harness/entrypoint.mjs';
import { listWorkspacePackageDirs } from '../harness/workspace-packages.mjs';

const registryAlias = /^npm:(@robota-sdk\/[^@]+)@([^@]+)$/u;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30_000 });
}

export function releasedSdkVersions(root, base, release) {
  const resolve = (ref) =>
    git(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  const from = resolve(base);
  const to = resolve(release);
  git(root, 'merge-base', '--is-ancestor', from, to);
  const changed = git(
    root,
    'diff',
    '--name-only',
    '-z',
    '--diff-filter=M',
    from,
    to,
    '--',
    'packages/*/package.json',
  );
  const versions = new Map();
  for (const file of changed.split('\0').filter(Boolean)) {
    if (!/^packages\/[^/]+\/package\.json$/u.test(file)) continue;
    const before = JSON.parse(git(root, 'show', from + ':' + file));
    const after = JSON.parse(git(root, 'show', to + ':' + file));
    if (after.private || after.name === '@robota-sdk/agent-cli' || after.name !== before.name)
      continue;
    if (after.name.startsWith('@robota-sdk/') && gt(after.version, before.version)) {
      versions.set(after.name, after.version);
    }
  }
  return versions;
}

export function updateSdkAliases(manifest, versions) {
  const changes = [];
  for (const section of sections) {
    for (const [name, specifier] of Object.entries(manifest[section] ?? {})) {
      const match = registryAlias.exec(specifier);
      if (!match || !valid(match[2])) continue;
      const next = versions.get(match[1]);
      if (!next || !gt(next, match[2])) continue;
      const updated = 'npm:' + match[1] + '@' + next;
      manifest[section][name] = updated;
      changes.push({ name, from: specifier, to: updated });
    }
  }
  return changes;
}

function main() {
  const [base, release, mode, extra] = process.argv.slice(2);
  if (!base || !release || (mode && mode !== '--apply') || extra) {
    throw new Error(
      'Usage: node scripts/product/adopt-sdk-pins.mjs <before-release> <release> [--apply]',
    );
  }
  const root = git(process.cwd(), 'rev-parse', '--show-toplevel').trim();
  const versions = releasedSdkVersions(root, base, release);
  const updates = [];
  for (const dir of listWorkspacePackageDirs(root)) {
    const file = path.join(dir, 'package.json');
    const original = readFileSync(file, 'utf8');
    const manifest = JSON.parse(original);
    const changes = updateSdkAliases(manifest, versions);
    if (changes.length) {
      const relative = path.relative(root, file);
      updates.push({
        file,
        relative,
        original,
        contents: JSON.stringify(manifest, null, 2) + '\n',
      });
      for (const change of changes) {
        process.stdout.write(
          relative + ' ' + change.name + ' ' + change.from + ' -> ' + change.to + '\n',
        );
      }
    }
  }
  if (mode !== '--apply' || updates.length === 0) return;

  const lock = path.join(root, 'pnpm-lock.yaml');
  const originalLock = readFileSync(lock);
  git(
    root,
    'diff',
    'HEAD',
    '--quiet',
    '--',
    'pnpm-lock.yaml',
    ...updates.map(({ relative }) => relative),
  );
  try {
    for (const { file, contents } of updates) writeFileSync(file, contents);
    const options = { cwd: root, stdio: 'inherit', timeout: 120_000 };
    if (process.platform === 'win32') {
      execFileSync(
        'cmd.exe',
        ['/d', '/s', '/c', 'pnpm.cmd install --lockfile-only --ignore-scripts'],
        options,
      );
    } else {
      execFileSync('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], options);
    }
  } catch (error) {
    for (const { file, original } of updates) writeFileSync(file, original);
    writeFileSync(lock, originalLock);
    throw error;
  }
}

if (isEntryPoint(import.meta)) main();
