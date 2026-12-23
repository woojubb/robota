/**
 * One writer per session across store instances and processes: every claim and lend holds the id's
 * writer marker in `claims/` beside the records, every write of the id holds it, and a second opener
 * is refused with `has_writer`, naming the process that holds it.
 *
 * A marker is a file its holder keeps locked, and a lock belongs to the open file: a second store
 * instance in this process is another holder as another process is, a marker held through the
 * testing entry stands in for a process that runs, one left there for a process that was killed, and
 * the last block uses real processes.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createTestArtifactSealer } from '@robota-sdk/agent-core/testing';
import { createProcessMarkers } from '@robota-sdk/agent-os/node-lock';
import { holdProcessMarker, leaveProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { NodeSessionStore } from '../session-store.js';

import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';

function newStoreDir(): string {
  return realpathSync(mkdtempSync(path.join(tmpdir(), 'writer-marker-')));
}

function record(id: string, text = 'hello'): IInteractiveSessionRecord {
  return {
    id,
    cwd: '/work',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T01:00:00.000Z',
    messages: [
      {
        id: 'm-0',
        role: 'user',
        content: text,
        timestamp: new Date('2026-08-01T00:30:00.000Z'),
        state: 'complete',
      },
    ],
  };
}

const plain = (dir: string): NodeSessionStore => new NodeSessionStore(dir, { sealing: 'plain' });
const claimsOf = (dir: string): string => path.join(dir, 'claims');
const markerOf = (dir: string, id: string): string => path.join(claimsOf(dir), `${id}.owner`);
const fileOf = (dir: string, id: string): string => path.join(dir, `${id}.json`);
const RELEASE = (id: string): string => `robota session release ${id} --force`;
/** A pid no test process has: a record names it for messages only. */
const OTHER_PID = 4242;

function thrownBy(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to throw');
}

describe('a session claimed by one store instance', () => {
  it('is refused to a second instance over the same files, naming this process', () => {
    const dir = newStoreDir();
    const first = plain(dir);
    const second = plain(dir);
    const claim = first.claim('sess_a', { fresh: true });

    const refusal = thrownBy(() => second.claim('sess_a'));

    expect(refusal).toMatchObject({
      code: 'SESSION_CLAIMED',
      sessionId: 'sess_a',
      reason: 'has_writer',
      holder: { pid: process.pid, self: true },
      // A session of this store that has not let go: the one refusal a caller may wait out.
      closing: true,
    });
    expect(second.hasWriter('sess_a')).toBe(true);
    claim.release();
    expect(second.hasWriter('sess_a')).toBe(false);
    expect(() => second.claim('sess_a').release()).not.toThrow();
  });

  it('keeps its marker in an owner-only claims directory that listings ignore', () => {
    const dir = newStoreDir();
    const store = plain(dir);
    const claim = store.claim('sess_a', { fresh: true });
    store.save(record('sess_a'), { claim });

    expect(readdirSync(claimsOf(dir))).toEqual(['sess_a.owner']);
    if (process.platform !== 'win32') expect(statSync(claimsOf(dir)).mode & 0o777).toBe(0o700);
    expect(store.list().map((entry) => entry.id)).toEqual(['sess_a']);
    claim.release();
    expect(readdirSync(claimsOf(dir))).toEqual([]);
  });

  it('refuses every other write of the id while it runs: a save, a delete and an adopt', () => {
    const dir = newStoreDir();
    const sealer = createTestArtifactSealer();
    const first = new NodeSessionStore(dir, { sealing: { sealer } });
    const claim = first.claim('sess_a', { fresh: true });
    first.save(record('sess_a'), { claim, provenance: 'owner' });
    const before = readFileSync(fileOf(dir, 'sess_a'));
    const second = new NodeSessionStore(dir, { sealing: { sealer } });

    expect(thrownBy(() => second.save(record('sess_a', 'other')))).toMatchObject({
      reason: 'has_writer',
    });
    expect(thrownBy(() => second.delete('sess_a'))).toMatchObject({ reason: 'has_writer' });
    const digest = createHash('sha256').update(before).digest('hex');
    expect(second.authorship?.adopt('sess_a', digest)).toBe('has_writer');
    expect(readFileSync(fileOf(dir, 'sess_a')).equals(before)).toBe(true);
  });

  it('keeps its marker against a forced removal on this machine, and goes on saving', () => {
    const dir = newStoreDir();
    const store = plain(dir);
    const claim = store.claim('sess_a', { fresh: true });

    expect(createProcessMarkers(claimsOf(dir)).remove('sess_a', { force: true })).toMatchObject({
      status: 'held',
      holder: { owner: { pid: process.pid }, self: true, liveness: 'alive' },
    });

    expect(claim.holdsWriter?.()).toBe(true);
    expect(() => store.save(record('sess_a'), { claim })).not.toThrow();
    claim.release();
  });

  it('has its next save refused as released, never written, once its marker is no longer its own', () => {
    const dir = newStoreDir();
    const store = plain(dir);
    const claim = store.claim('sess_a', { fresh: true });
    store.save(record('sess_a', 'first'), { claim });
    // What a forced release does from a machine that shares the files and cannot see this lock.
    unlinkSync(markerOf(dir, 'sess_a'));
    const before = readFileSync(fileOf(dir, 'sess_a'), 'utf8');

    expect(claim.holdsWriter?.()).toBe(false);
    expect(thrownBy(() => store.save(record('sess_a', 'second'), { claim }))).toMatchObject({
      code: 'SESSION_CLAIMED',
      reason: 'released',
    });
    expect(readFileSync(fileOf(dir, 'sess_a'), 'utf8')).toBe(before);
  });

  it('is still copied by a read that takes no marker', () => {
    const dir = newStoreDir();
    const first = plain(dir);
    const claim = first.claim('sess_a', { fresh: true });
    first.save(record('sess_a', 'saved'), { claim });

    const copy = plain(dir).claim('sess_a', { copy: true });

    expect(copy.outcome).toMatchObject({ status: 'valid', record: { id: 'sess_a' } });
    copy.release();
    expect(first.hasWriter('sess_a')).toBe(true);
  });
});

describe('a writer marker another process left', () => {
  it('stands while that process holds it, whatever host its record names', () => {
    const dir = newStoreDir();
    holdProcessMarker(claimsOf(dir), 'sess_a', { pid: OTHER_PID, hostname: 'the-host' });
    const store = new NodeSessionStore(dir, { sealing: 'plain', releaseCommand: RELEASE });

    const refusal = thrownBy(() => store.claim('sess_a')) as Error;

    expect(refusal).toMatchObject({
      reason: 'has_writer',
      closing: false,
      holder: { pid: OTHER_PID, hostname: 'the-host', self: false, liveness: 'alive' },
    });
    expect(refusal.message).toContain(`is open in another process (pid ${OTHER_PID} on the-host)`);
    // A holder that is alive is closed where it runs: no release is offered for it.
    expect(refusal.message).not.toContain(RELEASE('sess_a'));
    expect(store.hasWriter('sess_a')).toBe(true);
  });

  it('is taken the moment the process that held it was killed', () => {
    const dir = newStoreDir();
    const other = holdProcessMarker(claimsOf(dir), 'sess_a', { pid: OTHER_PID });
    const store = plain(dir);
    expect(store.hasWriter('sess_a')).toBe(true);

    // The kernel drops the lock of a killed process, and its marker stays behind.
    other.abandon();

    expect(existsSync(other.path)).toBe(true);
    expect(store.hasWriter('sess_a')).toBe(false);
    const claim = store.claim('sess_a', { fresh: true });
    expect(JSON.parse(readFileSync(other.path, 'utf8'))).toMatchObject({ pid: process.pid });
    claim.release();
  });

  it('is no writer once nobody holds it, with a record of an earlier boot of this machine too', () => {
    const dir = newStoreDir();
    leaveProcessMarker(claimsOf(dir), 'sess_a', { pid: OTHER_PID });
    leaveProcessMarker(claimsOf(dir), 'sess_b', { pid: OTHER_PID, bootId: 'an-earlier-boot' });
    const store = plain(dir);

    for (const id of ['sess_a', 'sess_b']) {
      expect(store.hasWriter(id)).toBe(false);
      expect(() => store.claim(id, { fresh: true }).release()).not.toThrow();
    }
  });

  it('stands when it names another machine, whose lock cannot be seen here, and names the release', () => {
    const dir = newStoreDir();
    leaveProcessMarker(claimsOf(dir), 'sess_a', {
      pid: OTHER_PID,
      hostname: 'another-host',
      bootId: 'another-boot',
    });
    const store = new NodeSessionStore(dir, { sealing: 'plain', releaseCommand: RELEASE });

    const refusal = thrownBy(() => store.claim('sess_a')) as Error;

    expect(refusal).toMatchObject({
      reason: 'has_writer',
      closing: false,
      holder: { hostname: 'another-host', self: false, liveness: 'unknown' },
    });
    expect(refusal.message).toContain('may be open on another machine (another-host)');
    expect(refusal.message).toContain(RELEASE('sess_a'));
    expect(store.hasWriter('sess_a')).toBe(true);
    expect(thrownBy(() => store.save(record('sess_a')))).toMatchObject({ reason: 'has_writer' });
  });

  it('stands when its record cannot be read, as a file an earlier version left', () => {
    const dir = newStoreDir();
    mkdirSync(claimsOf(dir), { recursive: true });
    writeFileSync(markerOf(dir, 'sess_a'), JSON.stringify({ pid: OTHER_PID, startTime: '1' }));
    const store = new NodeSessionStore(dir, { sealing: 'plain', releaseCommand: RELEASE });

    const refusal = thrownBy(() => store.claim('sess_a')) as Error;

    expect(refusal).toMatchObject({
      reason: 'has_writer',
      holder: { self: false, liveness: 'unknown' },
    });
    expect((refusal as { holder?: { pid?: number } }).holder?.pid).toBeUndefined();
    expect(refusal.message).toContain('may be open on another machine, which');
    expect(refusal.message).toContain(RELEASE('sess_a'));
  });
});

describe('lending a session to another process', () => {
  it('counts the id as written here until the lease ends: claims are refused and hasWriter is true', () => {
    const dir = newStoreDir();
    const parent = plain(dir);
    const lease = parent.lend('sess_fork');

    expect(parent.hasWriter('sess_fork')).toBe(true);
    expect(thrownBy(() => parent.claim('sess_fork'))).toMatchObject({ reason: 'has_writer' });
    expect(thrownBy(() => plain(dir).claim('sess_fork'))).toMatchObject({ reason: 'has_writer' });
    lease.end();
    lease.end();
    expect(parent.hasWriter('sess_fork')).toBe(false);
    expect(existsSync(markerOf(dir, 'sess_fork'))).toBe(false);
  });

  it('refuses the lent id, and every write of it, as a subagent this process started holding it', () => {
    const dir = newStoreDir();
    const parent = plain(dir);
    const lease = parent.lend('sess_fork');

    for (const action of [
      () => parent.claim('sess_fork'),
      () => parent.save(record('sess_fork')),
      () => parent.delete('sess_fork'),
    ]) {
      const refusal = thrownBy(action) as Error;
      expect(refusal).toMatchObject({
        reason: 'has_writer',
        // The lend runs until the subagent has exited: not a refusal to wait out.
        closing: false,
        holder: { pid: process.pid, self: true, liveness: 'alive', lent: true },
      });
      expect(refusal.message).toContain('subagent this process started');
    }
    lease.end();
  });

  it('is joined only with the nonce, and the marker stands until the borrower has let go too', () => {
    const dir = newStoreDir();
    const parent = plain(dir);
    parent.save(record('sess_fork'));
    const lease = parent.lend('sess_fork');
    const child = plain(dir);

    expect(thrownBy(() => child.claim('sess_fork', { lease: 'not-the-nonce' }))).toMatchObject({
      reason: 'has_writer',
    });
    const claim = child.claim('sess_fork', { lease: lease.nonce });
    expect(claim.outcome).toMatchObject({ status: 'valid' });
    child.save(record('sess_fork', 'the child wrote'), { claim });

    lease.end();

    // The borrower still holds the id: it goes on saving, and nobody else opens it.
    expect(claim.holdsWriter?.()).toBe(true);
    expect(() => child.save(record('sess_fork', 'after the lease'), { claim })).not.toThrow();
    expect(parent.hasWriter('sess_fork')).toBe(true);
    expect(thrownBy(() => parent.claim('sess_fork'))).toMatchObject({
      reason: 'has_writer',
      holder: { liveness: 'alive' },
    });

    claim.release();

    expect(parent.hasWriter('sess_fork')).toBe(false);
    expect(existsSync(markerOf(dir, 'sess_fork'))).toBe(false);
  });

  it('stands until the lender has let go too, when the borrower leaves first', () => {
    const dir = newStoreDir();
    const parent = plain(dir);
    const lease = parent.lend('sess_fork');
    const child = plain(dir);

    child.claim('sess_fork', { lease: lease.nonce }).release();

    expect(existsSync(markerOf(dir, 'sess_fork'))).toBe(true);
    expect(thrownBy(() => child.claim('sess_fork'))).toMatchObject({ reason: 'has_writer' });
    lease.end();
    expect(existsSync(markerOf(dir, 'sess_fork'))).toBe(false);
    expect(() => child.claim('sess_fork').release()).not.toThrow();
  });

  it('refuses a claim under a lease that has ended, also once another writer took the id', () => {
    const dir = newStoreDir();
    const parent = plain(dir);
    const lease = parent.lend('sess_fork');
    lease.end();
    const child = plain(dir);

    const ended = thrownBy(() => child.claim('sess_fork', { lease: lease.nonce })) as Error;
    expect(ended).toMatchObject({ code: 'SESSION_CLAIMED', reason: 'released' });
    expect(ended.message).toContain('the lease it was handed over with has ended');

    // Another writer came and went since, leaving its marker with nobody holding it.
    leaveProcessMarker(claimsOf(dir), 'sess_fork', { pid: OTHER_PID });
    expect(thrownBy(() => child.claim('sess_fork', { lease: lease.nonce }))).toMatchObject({
      reason: 'released',
    });
  });

  it('lends in a store that seals as well', () => {
    const dir = newStoreDir();
    const parent = new NodeSessionStore(dir, { sealing: { sealer: createTestArtifactSealer() } });
    const lease = parent.lend('sess_fork');

    expect(lease.nonce).toMatch(/^[0-9a-f]{64}$/u);
    expect(parent.hasWriter('sess_fork')).toBe(true);
    lease.end();
    expect(parent.hasWriter('sess_fork')).toBe(false);
  });
});

describe('the unlock-time tag of a pending raise', () => {
  it('is dropped while another process holds the marker, leaving the record unverified', () => {
    const dir = newStoreDir();
    const sealer = createTestArtifactSealer({ locked: true });
    const store = new NodeSessionStore(dir, { sealing: { sealer } });
    store.save(record('sess_closed'), { provenance: 'owner' });
    const other = holdProcessMarker(claimsOf(dir), 'sess_closed', { pid: OTHER_PID });
    const before = readFileSync(fileOf(dir, 'sess_closed'));

    sealer.unlock();

    expect(readFileSync(fileOf(dir, 'sess_closed')).equals(before)).toBe(true);
    other.abandon();
    const fresh = new NodeSessionStore(dir, { sealing: { sealer } }).load('sess_closed');
    expect(fresh).toMatchObject({ status: 'valid', authorship: 'unverified' });
  });
});

describe('two real processes on one session', () => {
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const storeUrl = pathToFileURL(
    fileURLToPath(new URL('../session-store.ts', import.meta.url)),
  ).href;
  const children: ChildProcess[] = [];

  afterEach(() => {
    for (const child of children.splice(0)) child.kill('SIGKILL');
  });

  /**
   * A real process that claims `id` in the store at `dir` (under `lease`, when it is given one),
   * reports, and stays alive while it holds the claim.
   */
  async function claimIn(
    dir: string,
    id: string,
    lease?: string,
  ): Promise<{ child: ChildProcess; report: Record<string, unknown> }> {
    const options = lease === undefined ? { fresh: true } : { lease };
    const script = [
      `import { NodeSessionStore } from ${JSON.stringify(storeUrl)};`,
      "const store = new NodeSessionStore(process.argv[1], { sealing: 'plain' });",
      'try {',
      `  store.claim(${JSON.stringify(id)}, ${JSON.stringify(options)});`,
      "  process.stdout.write(JSON.stringify({ claimed: true }) + '\\n');",
      '  setInterval(() => {}, 1000);',
      '} catch (error) {',
      "  process.stdout.write(JSON.stringify({ claimed: false, reason: error.reason, holder: error.holder }) + '\\n');",
      '  process.exit(0);',
      '}',
    ].join('\n');
    const child = spawn(
      process.execPath,
      ['--import', tsx, '--conditions=source', '--input-type=module', '-e', script, dir],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    children.push(child);
    const line = await new Promise<string>((resolve, reject) => {
      let out = '';
      child.stdout!.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8');
        if (out.includes('\n')) resolve(out.trim());
      });
      child.once('exit', (code, signal) => {
        if (!out.includes('\n')) reject(new Error(`child ended (${code}, ${signal})`));
      });
    });
    return { child, report: JSON.parse(line) as Record<string, unknown> };
  }

  /** Kills `child` outright, so nothing of its own lets its marker go. */
  async function kill(child: ChildProcess): Promise<void> {
    const ended = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGKILL');
    await ended;
  }

  it('refuses the second process, naming the first, and takes it once the first was killed', async () => {
    const dir = newStoreDir();
    const holder = await claimIn(dir, 'sess_shared');
    expect(holder.report).toEqual({ claimed: true });

    const store = plain(dir);
    expect(thrownBy(() => store.claim('sess_shared'))).toMatchObject({
      reason: 'has_writer',
      holder: { pid: holder.child.pid, self: false, liveness: 'alive' },
    });

    await kill(holder.child);

    expect(store.hasWriter('sess_shared')).toBe(false);
    const claim = store.claim('sess_shared');
    claim.release();
  }, 60_000);

  it('lends to a second process, whose hold keeps the id after the lease ended and until it is gone', async () => {
    const dir = newStoreDir();
    const store = plain(dir);
    store.save(record('sess_fork'));
    const lease = store.lend('sess_fork');

    const borrower = await claimIn(dir, 'sess_fork', lease.nonce);
    expect(borrower.report).toEqual({ claimed: true });
    lease.end();

    expect(store.hasWriter('sess_fork')).toBe(true);
    expect(thrownBy(() => store.claim('sess_fork'))).toMatchObject({
      reason: 'has_writer',
      holder: { self: false, liveness: 'alive' },
    });

    await kill(borrower.child);

    expect(store.hasWriter('sess_fork')).toBe(false);
    store.claim('sess_fork').release();
  }, 60_000);

  it('refuses a second process while this one holds the claim', async () => {
    const dir = newStoreDir();
    const claim = plain(dir).claim('sess_shared', { fresh: true });
    try {
      const { report } = await claimIn(dir, 'sess_shared');
      expect(report).toMatchObject({
        claimed: false,
        reason: 'has_writer',
        holder: { pid: process.pid, self: false, liveness: 'alive' },
      });
    } finally {
      claim.release();
    }
  }, 60_000);
});
