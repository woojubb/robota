import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrganizationGitAsset, OrganizationLedger } from '../index.js';
import type { TOrganizationJson } from '../index.js';
import { gitFixture } from './git-fixtures.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

const fixtures: ReturnType<typeof gitFixture>[] = [];
const reopened: OrganizationLedger[] = [];
afterEach(() => {
  vi.mocked(execFileSync).mockReset();
  for (const ledger of reopened.splice(0)) ledger.close();
  for (const f of fixtures.splice(0)) f.cleanup();
});

function setup() {
  const f = gitFixture();
  fixtures.push(f);
  return f;
}

describe('owner-controlled Git publication', () => {
  it('requires exact operator approval, preserves candidate history/tree and returns the actual publication OID once', async () => {
    const f = setup();
    const fence = await f.lease();
    const req = f.publish(fence);
    await expect(f.broker.apply(f.call(req))).rejects.toThrow('approval-required');
    const receipt = await f.broker.apply(f.call(req, true));
    const result = receipt.value as { revision: number; value: { oid: string } };
    expect(result.revision).toBe(1);
    expect(result.value.oid).not.toBe(f.first);
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(result.value.oid);
    expect(f.git(['rev-parse', `${result.value.oid}^`])).toBe(f.first);
    expect(f.git(['rev-parse', `${result.value.oid}^{tree}`])).toBe(f.tree);
    const retry = { ...req, nonce: randomUUID() };
    expect((await f.broker.apply(f.call(retry))).value).toEqual(receipt.value);
    expect(f.ledger.budgetState('global').held.timeMs).toBe(0);
  });

  it('rejects stale/copy fences, revisions, branch OIDs and conflicting history before publishing', async () => {
    const f = setup();
    const fence = await f.lease();
    for (const req of [
      f.publish(fence, {}, 1),
      f.publish(fence + 1),
      f.publish(fence, { expectedRevision: 1 }),
      f.publish(fence, { expectedOid: f.second }),
      f.publish(fence, { candidateOid: f.unrelated }),
    ])
      await expect(f.broker.apply(f.call(req, true))).rejects.toThrow('operation-conflict');
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(f.initial);
    expect(f.ledger.budgetState('global').held.timeMs).toBe(0);
  });

  it('rejects command/path/zero-OID input before reservation and pins the owner repository identity', async () => {
    const f = setup();
    const fence = await f.lease();
    for (const parameters of [
      { candidateOid: '--help' },
      { candidateOid: '0'.repeat(40) },
      { path: '/other' },
    ] as TOrganizationJson[])
      await expect(f.broker.apply(f.call(f.publish(fence, parameters), true))).rejects.toThrow(
        'invalid-schema',
      );
    expect(f.ledger.budgetState('global').held.timeMs).toBe(0);
    // A different directory at the owner's path is a different repository, never the pinned one.
    renameSync(f.path, `${f.path}.moved`);
    mkdirSync(f.path);
    await expect(f.broker.apply(f.call(f.publish(fence), true))).rejects.toThrow('outcome-unknown');
    rmSync(f.path, { recursive: true });
    renameSync(`${f.path}.moved`, f.path);
    // Mode bits express "owner only" on POSIX; Windows has no such bits, so the pinned identity above is
    // the check it shares with the other platforms.
    if (process.platform !== 'win32') {
      chmodSync(f.path, 0o777);
      await expect(f.broker.apply(f.call(f.publish(fence), true))).rejects.toThrow(
        'outcome-unknown',
      );
    }
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(f.initial);
  });

  it('does not execute repository hooks, signing programs or ambient Git overrides', async () => {
    const f = setup();
    const marker = join(f.directory, 'hook-ran');
    const hooks = join(f.directory, 'evil-hooks');
    mkdirSync(hooks);
    // Git runs the script through its own `sh` on every platform, which reads forward slashes.
    const script = `#!/bin/sh\nprintf 'ran' > '${marker.replaceAll('\\', '/')}'\nexit 0\n`;
    const hook = join(hooks, 'reference-transaction');
    writeFileSync(hook, script, { mode: 0o700 });
    f.git(['config', 'core.hooksPath', hooks.replaceAll('\\', '/')]);
    f.git(['config', 'commit.gpgSign', 'true']);
    f.git(['config', 'gpg.program', hook.replaceAll('\\', '/')]);
    // Control: the same hook does run for an ordinary ref update here, so its absence below is the owner's override.
    f.git(['update-ref', 'refs/heads/control', f.initial]);
    expect(existsSync(marker)).toBe(true);
    unlinkSync(marker);
    const fence = await f.lease();
    const saved = process.env.GIT_DIR;
    process.env.GIT_DIR = '/invalid-ambient-repository';
    try {
      await f.broker.apply(f.call(f.publish(fence), true));
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = saved;
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('retains a prepared hold after revoke and never treats an unreferenced object as publication proof', async () => {
    const f = setup();
    const fence = await f.lease();
    const req = f.publish(fence);
    const proof = f.reserve(req);
    const intent = f.ledger.prepareGitPublication(proof, f.asset);
    expect(f.git(['cat-file', '-t', intent.publishedOid])).toBe('commit');
    expect(() => f.ledger.reconcileGitPublication(req, f.asset)).toThrow('outcome-unknown');
    f.ledger.revokeGrant(req.grantId);
    expect(() => f.ledger.commitGitPublication(proof, f.asset)).toThrow('revoked');
    expect(() =>
      f.ledger.confirmNoEffect(req, 'revoked', { tokens: 0, timeMs: 0, costMicros: 0 }),
    ).toThrow('outcome-unknown');
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(f.initial);
    expect(f.ledger.budgetState('global').held.timeMs).toBe(5000);
  });

  it('does not force-update after a branch conflict between durable intent and dispatch', async () => {
    const f = setup();
    const req = f.publish(await f.lease());
    const proof = f.reserve(req);
    f.ledger.prepareGitPublication(proof, f.asset);
    f.git(['update-ref', 'refs/heads/work', f.second, f.initial]);
    expect(() => f.ledger.commitGitPublication(proof, f.asset)).toThrow('operation-conflict');
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(f.second);
    expect(() => f.ledger.reconcileGitPublication(req, f.asset)).toThrow('outcome-unknown');
    expect(f.ledger.budgetState('global').held.timeMs).toBe(5000);
  });

  it('rejects a different asset and a rolled-back target ref as recovery evidence', async () => {
    const f = setup();
    const req = f.publish(await f.lease());
    const proof = f.reserve(req);
    const intent = f.ledger.prepareGitPublication(proof, f.asset);
    f.asset.publish(intent);
    f.git(['update-ref', 'refs/heads/other', intent.publishedOid]);
    const other = new OrganizationGitAsset({ ...f.assetOptions, ref: 'refs/heads/other' });
    expect(() => f.ledger.reconcileGitPublication(req, other)).toThrow('operation-conflict');
    f.git(['update-ref', 'refs/heads/work', f.initial, intent.publishedOid]);
    expect(() => f.ledger.reconcileGitPublication(req, f.asset)).toThrow('outcome-unknown');
    expect(f.ledger.budgetState('global').held.timeMs).toBe(5000);
  });

  it('proves a Git publication independently of a rolled-back SQLite effect, charges once after stop and never revives authority', async () => {
    const f = setup();
    const fence = await f.lease();
    const req = f.publish(fence);
    const proof = f.reserve(req);
    const intent = f.ledger.prepareGitPublication(proof, f.asset);
    // The external ref changed, but the SQLite effect transaction never committed.
    f.asset.publish(intent);
    f.ledger.close();
    const owner = new OrganizationLedger(f.ledgerOptions);
    reopened.push(owner);
    owner.revokeGrant(req.grantId);
    owner.stopTask('company', 'task');
    f.advance(30_000);
    const receipt = owner.reconcileGitPublication(req, f.asset);
    expect(receipt.value).toEqual({ revision: 1, value: { oid: intent.publishedOid } });
    expect(receipt.usage.timeMs).toBe(5000);
    expect(owner.reconcileGitPublication(req, f.asset)).toEqual(receipt);
    expect(owner.budgetState('global').held.timeMs).toBe(0);
    expect(() => owner.authenticate(proof)).toThrow('revoked');
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(intent.publishedOid);
  });

  it('gives each command what is left of its phase and starts none once the limit has passed', () => {
    const f = setup();
    const intent = f.asset.prepare('a'.repeat(64), {
      expectedRevision: 0,
      fence: 1,
      expectedOid: f.initial,
      candidateOid: f.first,
    });
    let commandMs = 0;
    let limits: unknown[] = [];
    const asset = new OrganizationGitAsset({
      ...f.assetOptions,
      runGit: (file, args, options) => {
        limits.push(options.timeout);
        const output = f.assetOptions.runGit(file, args, options);
        f.advance(commandMs);
        return output;
      },
    });

    commandMs = 500;
    limits = [];
    expect(() => asset.publish(intent)).toThrow('outcome-unknown');
    expect(limits).toEqual([1000, 500]);
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(f.initial);

    // Control: the same three commands publish when the last one starts before the limit.
    commandMs = 499;
    limits = [];
    asset.publish(intent);
    expect(limits).toEqual([1000, 501, 2]);
    expect(f.git(['rev-parse', 'refs/heads/work'])).toBe(intent.publishedOid);
  });

  it('never lets a phase exceed one second, whatever limit or clock the owner composes', () => {
    const f = setup();
    expect(() => new OrganizationGitAsset({ ...f.assetOptions, phaseTimeoutMs: 1001 })).toThrow(
      'invalid-schema',
    );
    for (const faulty of [-1, Number.NaN]) {
      const readings = [0, faulty];
      const runGit = vi.fn(f.assetOptions.runGit);
      const monotonicNow = () => readings.shift()!;
      expect(() => new OrganizationGitAsset({ ...f.assetOptions, monotonicNow, runGit })).toThrow(
        'outcome-unknown',
      );
      expect(runGit).not.toHaveBeenCalled();
    }
  });

  it('starts Git itself, killed at the phase limit, when the owner gives no runner', () => {
    const f = setup();
    const start = vi.mocked(execFileSync);
    start.mockClear();
    // What Git answers while an asset opens; no process runs, so nothing here takes time.
    start.mockReturnValueOnce('true\n').mockReturnValueOnce('').mockReturnValueOnce(f.initial);
    new OrganizationGitAsset({ ...f.assetOptions, runGit: undefined });
    expect(start).toHaveBeenCalledTimes(3);
    for (const [, , options] of start.mock.calls)
      expect(options).toMatchObject({ timeout: 1000, killSignal: 'SIGKILL' });
  });
});
