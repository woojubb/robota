#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertEntitlementPolicy } from './macos-entitlements.mjs';

const here = dirname(fileURLToPath(import.meta.url));

export function runCommand(command, args) {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    // execFile's default error includes the complete command, which can contain credentials.
    throw new Error(`${command} ${args[0]} failed; no release artifact may be published.`);
  }
}

function required(env, name) {
  if (!env[name]) throw new Error(`${name} is required for macOS release signing.`);
  return env[name];
}

export function selectIdentity(output, teamId) {
  const matches = [
    ...output.matchAll(/([A-F0-9]{40}) "Developer ID Application: [^"\n]+ \(([A-Z0-9]{10})\)"/g),
  ].filter((match) => match[2] === teamId);
  if (matches.length !== 1)
    throw new Error(
      'Expected exactly one valid Developer ID Application identity for the release team.',
    );
  return matches[0][1];
}

export function signArtifact(artifact, { env = process.env, run = runCommand } = {}) {
  const runtime = extname(artifact) !== '.dmg';
  const args = ['--force', '--sign', required(env, 'MACOS_SIGNING_IDENTITY'), '--timestamp'];
  if (runtime)
    args.push('--options', 'runtime', '--entitlements', join(here, 'bun-entitlements.plist'));
  if (env.CSC_KEYCHAIN) args.push('--keychain', env.CSC_KEYCHAIN);
  run('codesign', [...args, artifact]);
  run('codesign', ['--verify', '--strict', '--verbose=2', artifact]);
  if (runtime) {
    const signed = run('codesign', ['--display', '--entitlements', '-', '--xml', artifact]);
    assertEntitlementPolicy(signed, 'The signed macOS runtime');
  }
}

function submit(artifact, env, run) {
  const profile = required(env, 'APPLE_KEYCHAIN_PROFILE');
  const args = ['notarytool', 'submit', artifact, '--keychain-profile', profile];
  args.push('--wait', '--timeout', '30m', '--output-format', 'json');
  if (env.APPLE_KEYCHAIN) args.push('--keychain', env.APPLE_KEYCHAIN);
  const result = JSON.parse(run('xcrun', args));
  if (result.status !== 'Accepted' || !result.id) {
    throw new Error(
      `Apple notarization was ${result.status ?? 'unknown'} (${result.id ?? 'no submission ID'}); refusing publication.`,
    );
  }
  return result.id;
}

export function notarizeArtifact(artifact, { env = process.env, run = runCommand } = {}) {
  const extension = extname(artifact);
  const scratch = extension === '.dmg' ? undefined : mkdtempSync(join(tmpdir(), 'agent-notarize-'));
  try {
    const submission = scratch ? join(scratch, 'artifact.zip') : artifact;
    if (scratch) run('ditto', ['-c', '-k', '--keepParent', artifact, submission]);
    const id = submit(submission, env, run);
    if (extension === '.dmg' || extension === '.app') {
      run('xcrun', ['stapler', 'staple', artifact]);
      run('xcrun', ['stapler', 'validate', artifact]);
    }
    return id;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.platform !== 'darwin')
      throw new Error('macOS release signing requires a macOS host.');
    const [operation, input] = process.argv.slice(2);
    if (!input) throw new Error('A macOS release artifact path is required.');
    const files = operation.endsWith('-dmgs')
      ? readdirSync(input)
          .filter((name) => name.endsWith('.dmg'))
          .map((name) => resolve(input, name))
      : [resolve(input)];
    if (!files.length) throw new Error('No desktop DMG was produced, refusing publication.');
    for (const file of files) {
      if (operation === 'sign-runtime' || operation === 'sign-dmgs') signArtifact(file);
      else if (operation === 'notarize' || operation === 'notarize-dmgs')
        console.log('Apple accepted submission:', notarizeArtifact(file));
      else throw new Error(`Unknown macOS signing operation: ${operation}`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
