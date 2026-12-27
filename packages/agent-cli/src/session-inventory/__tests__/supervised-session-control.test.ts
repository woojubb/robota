import { once } from 'node:events';
import { chmodSync, existsSync, lstatSync, mkdirSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { dirname, join } from 'node:path';

import {
  controlSocketPath, ensurePrivateDirectory, readRegisteredProcessStartTime, stopSupervisedSession,
  type IControlChannel,
} from '@robota-sdk/agent-local-host';
import {
  createSupervisedTestRoot, startControlEndpoint, writeRegistration, type IControlEndpoint,
} from '@robota-sdk/agent-local-host/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { askControl, connectToControl, generationOf } from './control-client.js';
import {
  getVerifiedSupervisedPr,
  linkSupervisedPr,
  listSupervisedSessions,
  parseSupervisedPr,
  renameSupervisedSession,
  startSupervisedControl,
  unlinkSupervisedPr,
} from '../supervised-session-control.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const INCOMPLETE_ID = 'fe2c7f72-ecb3-4a05-9bb1-2563ec80e615';

/** Registers this process, which runs, under an id whose control endpoint is not there. */
function registerWithoutEndpoint(root: string): void {
  ensurePrivateDirectory(root);
  writeRegistration(root, ID, {
    id: ID, pid: process.pid, startedAt: readRegisteredProcessStartTime(process.pid), generation: 'A'.repeat(22),
  });
}

describe('supervised session control', () => {
  // Time stands still: no request here ends because the machine was slow to answer it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.runIf(process.platform !== 'win32')('keeps long-profile registrations in place and isolates only their sockets', async () => {
    const { scratch, remove } = createSupervisedTestRoot();
    const roots = ['first', 'second'].map((name) => join(scratch, 'x'.repeat(90), name, 'supervised'));
    const controls = [];
    try {
      for (const root of roots) {
        controls.push(await startSupervisedControl({
          id: ID, root, managed: true, onStop: () => undefined, observe: { cwd: () => root },
        }));
      }
      for (const root of roots) {
        expect(existsSync(join(root, ID, 'state.json'))).toBe(true);
        const socket = controlSocketPath(root, ID, 'managed');
        expect(lstatSync(socket).isSocket()).toBe(true);
        expect(lstatSync(dirname(socket)).mode & 0o077).toBe(0);
        expect(await listSupervisedSessions(root, undefined, { includeCwd: true })).toMatchObject([
          { id: ID, control: 'available', cwd: root },
        ]);
      }
    } finally {
      await Promise.all(controls.map((control) => control.close()));
      remove();
    }
    for (const root of roots) expect(existsSync(dirname(controlSocketPath(root, ID, 'managed')))).toBe(false);
  });

  it.runIf(process.platform !== 'win32')('refuses an occupied socket directory without changing its target', async () => {
    const { scratch, remove } = createSupervisedTestRoot();
    const root = join(scratch, 'x'.repeat(100), 'supervised');
    const reserved = dirname(controlSocketPath(root, ID, 'managed'));
    const other = join(scratch, 'other');
    mkdirSync(other);
    chmodSync(other, 0o755);
    symlinkSync(other, reserved);
    try {
      await expect(startSupervisedControl({
        id: ID, root, managed: true, onStop: () => undefined,
      })).rejects.toMatchObject({ code: 'EEXIST' });
      expect(lstatSync(reserved).isSymbolicLink()).toBe(true);
      expect(lstatSync(other).mode & 0o777).toBe(0o755);
      expect(existsSync(join(root, `.${ID}.pending`))).toBe(false);
    } finally {
      unlinkSync(reserved);
      remove();
    }
  });

  it.runIf(process.platform !== 'win32').each(['missing', 'occupied'])(
    'removes the registration when the managed socket directory is %s',
    async (state) => {
      const { scratch, remove } = createSupervisedTestRoot();
      const root = join(scratch, 'x'.repeat(100), 'supervised');
      const socket = controlSocketPath(root, ID, 'managed');
      const other = join(dirname(socket), 'keep');
      const control = await startSupervisedControl({ id: ID, root, managed: true, onStop: () => undefined });
      try {
        if (state === 'missing') {
          unlinkSync(socket);
          rmdirSync(dirname(socket));
        } else mkdirSync(other);
        await control.close();
        expect(existsSync(join(root, ID))).toBe(false);
        expect(existsSync(other)).toBe(state === 'occupied');
      } finally {
        if (existsSync(other)) rmdirSync(other);
        if (existsSync(dirname(socket))) rmdirSync(dirname(socket));
        remove();
      }
    },
  );

  it('accepts only bounded canonical HTTPS pull or merge-request URLs', () => {
    expect(parseSupervisedPr('https://github.com/team/repo/pull/123')).toEqual({
      url: 'https://github.com/team/repo/pull/123', host: 'github.com', number: 123, kind: 'pull',
    });
    expect(parseSupervisedPr('https://git.example.org/team/sub/repo/-/merge_requests/24')).toEqual({
      url: 'https://git.example.org/team/sub/repo/-/merge_requests/24',
      host: 'git.example.org', number: 24, kind: 'merge-request',
    });
    for (const url of [
      'http://github.com/team/repo/pull/1', 'https://user@github.com/team/repo/pull/1',
      'https://github.com:8443/team/repo/pull/1', 'https://github.com/team/repo/pull/1?token=x',
      'https://github.com/team/repo/pull/1#note', 'https://github.com/team/repo/pull/0',
      'https://github.com/team/repo/pull/9007199254740992',
      'https://github.com/team/repo/pull/1\n', `https://github.com/team/repo/pull/${'1'.repeat(2100)}`,
      'https://github.com/team/repo/issues/1',
    ]) expect(parseSupervisedPr(url)).toBeUndefined();
  });

  it('links, replaces and clears PRs only through a proven live owner; default rows stay PR-free', async () => {
    const { root, remove } = createSupervisedTestRoot();
    let association: ReturnType<typeof parseSupervisedPr>;
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        activity: () => 'idle',
      },
      pr: { get: () => association, set: (value) => { association = value; } },
    });
    const first = 'https://github.com/team/repo/pull/123';
    const second = 'https://git.example.org/team/repo/-/merge_requests/24';
    try {
      await linkSupervisedPr(ID, first, root);
      expect(await getVerifiedSupervisedPr(ID, root)).toEqual(parseSupervisedPr(first));
      expect(JSON.stringify(await listSupervisedSessions(root))).not.toContain('github.com');
      expect(await listSupervisedSessions(root, undefined, { includePr: true, pr: 123 })).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle', pr: parseSupervisedPr(first),
      }]);
      expect(await listSupervisedSessions(root, undefined, { pr: 24 })).toEqual([]);
      await linkSupervisedPr(ID, second, root);
      expect(await getVerifiedSupervisedPr(ID, root)).toEqual(parseSupervisedPr(second));
      expect(await listSupervisedSessions(root, undefined, { pr: 123 })).toEqual([]);
      await unlinkSupervisedPr(ID, root);
      expect(await getVerifiedSupervisedPr(ID, root)).toBeUndefined();
      expect(await listSupervisedSessions(root, undefined, { pr: 24 })).toEqual([]);
      await expect(linkSupervisedPr(ID, 'https://github.com/team/repo/issues/1', root)).rejects.toThrow(/PR/i);
    } finally {
      await control.close();
      remove();
    }
    await expect(linkSupervisedPr(ID, first, root)).rejects.toThrow();
    await expect(getVerifiedSupervisedPr(ID, root)).rejects.toThrow();
  });

  it('keeps a verified status readable when bounded PR, cwd, and name are all long', async () => {
    const { root, remove } = createSupervisedTestRoot();
    const url = `https://git.example.org/${'g'.repeat(1900)}/repo/-/merge_requests/24`;
    const pr = parseSupervisedPr(url)!;
    const cwd = `/projects/${'x'.repeat(1900)}`;
    const name = 'N'.repeat(80);
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        activity: () => 'idle',
        cwd: () => cwd,
        name: () => name,
      },
      pr: { get: () => pr, set: () => undefined },
    });
    try {
      expect(await listSupervisedSessions(root, undefined, {
        includePr: true, includeCwd: true, includeName: true, pr: 24,
      })).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle', cwd, name, pr,
      }]);
    } finally {
      await control.close();
      remove();
    }
  });

  /** A live registration whose control takes every request and answers none. */
  async function startSilentControl(): Promise<{
    root: string;
    /** Settles with the connection that carried the first request. */
    asked: Promise<IControlChannel>;
    close: () => Promise<void>;
  }> {
    const { root, remove } = createSupervisedTestRoot();
    let sawRequest: (connection: IControlChannel) => void = () => undefined;
    const asked = new Promise<IControlChannel>((resolve) => { sawRequest = resolve; });
    ensurePrivateDirectory(root);
    const silent: IControlEndpoint = await startControlEndpoint({
      root,
      id: ID,
      answer: () => {
        sawRequest(silent.connections[0]!);
        return new Promise(() => undefined);
      },
    });
    return {
      root,
      asked,
      close: async () => {
        await silent.close();
        remove();
      },
    };
  }

  it('aborts an in-flight listing probe and closes its control socket', async () => {
    const silent = await startSilentControl();
    try {
      const abort = new AbortController();
      const listing = listSupervisedSessions(silent.root, abort.signal);
      const connection = await silent.asked;
      const closed = new Promise<void>((resolve) => connection.once('close', () => resolve()));
      abort.abort();
      await expect(listing).rejects.toThrow(/abort/i);
      await closed;
    } finally {
      await silent.close();
    }
  });

  it("lists a live session that did not answer by the caller's deadline as out of time", async () => {
    const silent = await startSilentControl();
    try {
      const deadline = new AbortController();
      const listing = listSupervisedSessions(silent.root, undefined, { deadline: deadline.signal });
      await silent.asked;
      deadline.abort();
      expect(await listing).toEqual([
        { id: ID, liveness: 'alive', control: 'unavailable', timedOut: true, activity: 'unknown' },
      ]);
    } finally {
      await silent.close();
    }
  });

  it('still asks a live session for a cleanup whose deadline has passed', async () => {
    const { root, remove } = createSupervisedTestRoot();
    const control = await startSupervisedControl({ id: ID, onStop: () => undefined, root });
    // The two seconds the cleanup has of its own never pass on a clock that stands still.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      expect(await listSupervisedSessions(root, undefined, { deadline: AbortSignal.abort(), cleanup: true }))
        .toEqual([expect.objectContaining({ id: ID, control: 'available' })]);
    } finally {
      vi.useRealTimers();
      await control.close();
      remove();
    }
  });

  it('reports only current content-free activity and keeps initialization or shutdown unknown', async () => {
    const { root, remove } = createSupervisedTestRoot();
    let activity: 'working' | 'needs-input' | 'idle' | undefined;
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        activity: () => activity,
      },
    });
    try {
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' },
      ]);
      for (const current of ['idle', 'working', 'needs-input'] as const) {
        activity = current;
        expect(await listSupervisedSessions(root)).toEqual([
          { id: ID, liveness: 'alive', control: 'available', activity: current },
        ]);
      }
      activity = undefined;
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' },
      ]);
    } finally {
      await control.close();
      remove();
    }
  });

  it('reports a waiting loop time only for a verified idle session', async () => {
    const { root, remove } = createSupervisedTestRoot();
    let activity: 'idle' | 'working' = 'idle';
    let nextLoopAt = '2030-01-01T00:10:00.000Z';
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        activity: () => activity,
        nextLoopAt: () => nextLoopAt,
      },
    });
    try {
      expect(await listSupervisedSessions(root)).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle', nextLoopAt,
      }]);
      activity = 'working';
      expect(await listSupervisedSessions(root)).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'working',
      }]);
      activity = 'idle';
      nextLoopAt = 'not-a-time';
      expect(await listSupervisedSessions(root)).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle',
      }]);
    } finally {
      await control.close();
      remove();
    }
  });

  it('lists and filters only a bounded name reported by the live owner', async () => {
    const { root, remove } = createSupervisedTestRoot();
    let name = 'Morning review';
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        activity: () => 'idle',
        name: () => name,
      },
    });
    try {
      const named = { id: ID, liveness: 'alive', control: 'available', activity: 'idle', name };
      expect(await listSupervisedSessions(root)).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle',
      }]);
      expect(await listSupervisedSessions(root, undefined, { includeName: true })).toEqual([named]);
      expect(await listSupervisedSessions(root, undefined, { name: 'REVIEW', includeName: true })).toEqual([named]);
      expect(await listSupervisedSessions(root, undefined, { name: 'other' })).toEqual([]);
      name = 'bad\nname';
      expect(await listSupervisedSessions(root)).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle',
      }]);
      expect(await listSupervisedSessions(root, undefined, { name: 'bad' })).toEqual([]);
    } finally {
      await control.close();
      remove();
    }
  });

  it('renames only a live owner through the guarded control endpoint', async () => {
    const { root, remove } = createSupervisedTestRoot();
    let name = 'Morning review';
    let refuse = false;
    const onRename = vi.fn((next: string) => {
      if (refuse) throw new Error('private storage failure');
      name = next;
    });
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        activity: () => 'idle',
        name: () => name,
      },
      rename: onRename,
    });
    try {
      await renameSupervisedSession(ID, 'Evening review', root);
      expect(onRename).toHaveBeenCalledExactlyOnceWith('Evening review');
      expect(await listSupervisedSessions(root, undefined, { includeName: true })).toEqual([{
        id: ID, liveness: 'alive', control: 'available', activity: 'idle', name: 'Evening review',
      }]);
      await expect(renameSupervisedSession(ID, 'bad\nname', root)).rejects.toThrow(/name/i);
      expect(onRename).toHaveBeenCalledTimes(1);
      refuse = true;
      await expect(renameSupervisedSession(ID, 'Refused name', root)).rejects.toThrow(/confirm rename/i);
      expect(name).toBe('Evening review');
      await expect(renameSupervisedSession('../escape', 'Safe name', root)).rejects.toThrow(/ID/i);
    } finally {
      await control.close();
      remove();
    }
    await expect(renameSupervisedSession(ID, 'After stop', root)).rejects.toThrow();
  });

  it('keeps activity unknown when the live process control reply cannot be verified', async () => {
    const { root, remove } = createSupervisedTestRoot();
    try {
      registerWithoutEndpoint(root);
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'unavailable', activity: 'unknown' },
      ]);
      expect(await listSupervisedSessions(root, undefined, { includeCwd: true })).toEqual([
        { id: ID, liveness: 'alive', control: 'unavailable', activity: 'unknown' },
      ]);
    } finally {
      remove();
    }
  });

  it('filters only by cwd returned from a verified live control reply without exposing paths in rows', async () => {
    const { scratch, root, remove } = createSupervisedTestRoot();
    const project = join(scratch, 'project');
    const other = join(scratch, 'other');
    mkdirSync(project);
    mkdirSync(other);
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
      observe: {
        cwd: () => project,
      },
    });
    try {
      const row = { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' };
      expect(await listSupervisedSessions(root)).toEqual([row]);
      expect(await listSupervisedSessions(root, undefined, { cwd: project })).toEqual([row]);
      expect(await listSupervisedSessions(root, undefined, { includeCwd: true })).toEqual([{ ...row, cwd: project }]);
      expect(await listSupervisedSessions(root, undefined, { cwd: other })).toEqual([]);
      expect(JSON.stringify(await listSupervisedSessions(root))).not.toContain(project);
      await control.close();
      registerWithoutEndpoint(root);
      expect(await listSupervisedSessions(root, undefined, { cwd: project })).toEqual([]);
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'unavailable', activity: 'unknown' },
      ]);
    } finally {
      await control.close();
      remove();
    }
  });

  it('lists and stops only the process that registered its own control socket', async () => {
    const { root, remove } = createSupervisedTestRoot();
    let control: Awaited<ReturnType<typeof startSupervisedControl>>;
    let resolveStopped: () => void = () => undefined;
    const stopped = new Promise<void>((resolve) => { resolveStopped = resolve; });
    const stop = vi.fn(() => { void control.close().then(resolveStopped); });
    control = await startSupervisedControl({
      id: ID,
      onStop: stop,
      root,
    });
    try {
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' },
      ]);
      await expect(stopSupervisedSession('../escape', root)).rejects.toThrow(/invalid/i);
      expect(stop).not.toHaveBeenCalled();
      expect(await askControl(root, ID, { command: 'stop', id: ID, generation: generationOf(root, ID) }))
        .toHaveProperty('status', 'stopping');
      await stopped;
      expect(stop).toHaveBeenCalledTimes(1);
      expect(await listSupervisedSessions(root)).toEqual([]);
    } finally {
      await control.close();
      remove();
    }
  });

  it('refuses a linked or world-readable control directory', async () => {
    const { scratch, remove } = createSupervisedTestRoot();
    try {
      const unsafe = join(scratch, 'unsafe');
      mkdirSync(unsafe);
      chmodSync(unsafe, 0o755);
      await expect(startSupervisedControl({
        id: ID,
        onStop: () => undefined,
        root: unsafe,
      })).rejects.toThrow(/private/i);

      const linked = join(scratch, 'linked');
      symlinkSync(unsafe, linked, 'junction');
      await expect(startSupervisedControl({
        id: ID,
        onStop: () => undefined,
        root: linked,
      })).rejects.toThrow(/private/i);
    } finally {
      remove();
    }
  });

  // A Windows pipe closes as a whole: no client of one is left half-open.
  it.skipIf(process.platform === 'win32')('does not let a half-open control client block supervisor shutdown', async () => {
    const { root, remove } = createSupervisedTestRoot();
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
    });
    const client = createConnection({ path: controlSocketPath(root, ID), allowHalfOpen: true });
    try {
      await once(client, 'connect');
      client.write(`${JSON.stringify({ command: 'status', id: ID, generation: generationOf(root, ID) })}\n`);
      await once(client, 'data');
      expect(client.writable).toBe(true);
      await expect(control.close()).resolves.toBeUndefined();
    } finally {
      client.destroy();
      await control.close();
      remove();
    }
  });

  it('keeps healthy registrations visible while an unpublished or incomplete sibling exists', async () => {
    const { root, remove } = createSupervisedTestRoot();
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
    });
    try {
      mkdirSync(join(root, `.${INCOMPLETE_ID}.pending`), { mode: 0o700 });
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' },
      ]);

      mkdirSync(join(root, INCOMPLETE_ID), { mode: 0o700 });
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' },
        { id: INCOMPLETE_ID, liveness: 'unknown', control: 'unavailable', activity: 'unknown', problem: 'invalid-registration' },
      ]);
    } finally {
      await control.close();
      remove();
    }
  });

  it('keeps the supervisor alive when clients reset during status replies', async () => {
    const { root, remove } = createSupervisedTestRoot();
    const control = await startSupervisedControl({
      id: ID,
      onStop: () => undefined,
      root,
    });
    try {
      const clients: IControlChannel[] = [];
      while (clients.length < 16) clients.push(await connectToControl(root, ID));
      for (const client of clients) {
        client.write(`${JSON.stringify({ command: 'status', id: ID, generation: generationOf(root, ID) })}\n`);
        client.destroy();
      }
      expect(await listSupervisedSessions(root)).toEqual([
        { id: ID, liveness: 'alive', control: 'available', activity: 'unknown' },
      ]);
    } finally {
      await control.close();
      remove();
    }
  });

  // Windows names its pipe by a digest of the path, so no directory is too deep for one.
  it.skipIf(process.platform === 'win32')('refuses an overlong macOS socket path without publishing a false session', async () => {
    const { scratch, remove } = createSupervisedTestRoot();
    const root = join(scratch, 'x'.repeat(85));
    try {
      await expect(startSupervisedControl({
        id: ID,
        onStop: () => undefined,
        root,
      })).rejects.toThrow(/too long/i);
      expect(existsSync(join(root, ID))).toBe(false);
    } finally {
      remove();
    }
  });
});
