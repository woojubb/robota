import { existsSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { notarizeArtifact, signArtifact, selectIdentity } from '../macos-signing.mjs';

const entitlements = readFileSync(new URL('../bun-entitlements.plist', import.meta.url), 'utf8');
const signing = { MACOS_SIGNING_IDENTITY: 'identity', CSC_KEYCHAIN: '/tmp/keychain' };
const notary = { APPLE_KEYCHAIN_PROFILE: 'profile' };
const runtime = '/tmp/Agent CLI';
const dmg = '/tmp/Agent App.dmg';
const app = '/tmp/Agent App.app';

describe('macOS release signing', () => {
  it('selects only the distribution identity belonging to the team', () => {
    const hash = 'A'.repeat(40);
    const others = [
      `1) ${hash} "Apple Development: Owner (TEAM123456)"`,
      `2) ${'B'.repeat(40)} "Developer ID Application: Other (OTHER12345)"`,
    ];
    expect(() => selectIdentity(others.join('\n'), 'TEAM123456')).toThrow(
      /Developer ID Application/,
    );
    const owner = `3) ${hash} "Developer ID Application: Owner (TEAM123456)"`;
    expect(selectIdentity([...others, owner].join('\n'), 'TEAM123456')).toBe(hash);
  });

  it('refuses either operation without its own credentials', () => {
    const run = vi.fn();
    expect(() => signArtifact(runtime, { env: notary, run })).toThrow(/MACOS_SIGNING_IDENTITY/);
    expect(() => notarizeArtifact(dmg, { env: signing, run })).toThrow(/APPLE_KEYCHAIN_PROFILE/);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([runtime, dmg])('signs and verifies %s without a notary submission', (file) => {
    const run = vi.fn(() => entitlements);
    signArtifact(file, { env: signing, run });
    const flags = ['--force', '--sign', 'identity', '--timestamp'];
    const verify = ['--verify', '--strict', '--verbose=2', file];
    const keychain = ['--keychain', '/tmp/keychain', file];
    if (file === runtime) {
      flags.push(
        '--options',
        'runtime',
        '--entitlements',
        expect.stringMatching(/bun-entitlements\.plist$/),
      );
    }
    expect(run.mock.calls[0]).toEqual(['codesign', [...flags, ...keychain]]);
    expect(run.mock.calls[1]).toEqual(['codesign', verify]);
    expect(run).toHaveBeenCalledTimes(file === runtime ? 3 : 2);
  });

  it('rejects unreadable or forbidden entitlements on the signed runtime', () => {
    const key = 'com.apple.security.cs.allow-dyld-environment-variables';
    const forbidden = entitlements.replace('</dict>', `<key>${key}</key><true/></dict>`);
    for (const plist of ['', forbidden]) {
      const run = vi.fn(() => plist);
      const reason = plist ? /allow-dyld-environment/ : /entitlement policy/;
      expect(() => signArtifact(runtime, { env: signing, run })).toThrow(reason);
      expect(run.mock.calls[2]).toEqual([
        'codesign',
        ['--display', '--entitlements', '-', '--xml', runtime],
      ]);
    }
  });

  it('stops before stapling when Apple rejects a submission despite a successful exit', () => {
    const run = vi.fn(() => JSON.stringify({ id: 'submission', status: 'Invalid' }));
    expect(() => notarizeArtifact(dmg, { env: notary, run })).toThrow(/Invalid/);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([runtime, app, dmg])('notarizes %s without signing it again', (file) => {
    const run = vi.fn(() => JSON.stringify({ id: 'submission', status: 'Accepted' }));
    expect(notarizeArtifact(file, { env: notary, run })).toBe('submission');
    const calls = [...run.mock.calls];
    const input = file === dmg ? dmg : calls.shift()[1].at(-1);
    if (file !== dmg) {
      expect(run.mock.calls[0]).toEqual(['ditto', ['-c', '-k', '--keepParent', file, input]]);
      expect(input).toMatch(/\.zip$/);
      expect(existsSync(dirname(input))).toBe(false);
    }
    expect(calls.shift()).toEqual([
      'xcrun',
      expect.arrayContaining(['notarytool', 'submit', input]),
    ]);
    const staples = ['staple', 'validate'].map((action) => ['xcrun', ['stapler', action, file]]);
    expect(calls).toEqual(file === runtime ? [] : staples);
  });
});
