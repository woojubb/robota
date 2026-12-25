import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import {
  WorkspaceTrustService,
  createRestrictedWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import { createUserSessionStore } from '@robota-sdk/agent-framework/node';
import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';

import { productProjectStateDirectories } from '../../product/project-state-directories.js';

import { runPreparsedCliCommand } from '../../startup/preparsed-command-routing.js';
import {
  executeSessionListCommand,
  readLocalPeersForInventory,
  runSessionListCommand,
} from '../session-list-command.js';
import {
  linkSupervisedPr,
  parseSupervisedPr,
  resolveSupervisedDirectory,
  startSupervisedControl,
} from '../supervised-session-control.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  ISessionListEntry,
} from '@robota-sdk/agent-interface/session';

function store(entries: readonly ISessionListEntry[]): IInteractiveSessionStore {
  const double: Omit<IInteractiveSessionStore, 'claim' | 'lend' | 'hasWriter'> = {
    list: () => entries,
    load: () => ({ status: 'missing' }),
    save: () => undefined,
    delete: () => undefined,
  };
  return withHoldReadClaim(double);
}

function valid(id: string): ISessionListEntry {
  const record: IInteractiveSessionRecord = {
    id,
    cwd: '/private/project',
    createdAt: '2026-09-24T00:00:00.000Z',
    updatedAt: '2026-09-24T00:00:00.000Z',
    messages: [
      {
        id: 'private-message',
        role: 'user',
        content: 'PRIVATE PROMPT',
        timestamp: new Date(),
        state: 'complete',
      },
    ],
    history: [],
  };
  return { id, outcome: { status: 'valid', record } };
}

describe('read-only local session inventory', () => {
  it('shows verified supervised activity in both list formats without exposing session content', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rs-'));
    const previousHome = process.env['HOME'];
    const previousRuntimeDirectory = process.env['XDG_RUNTIME_DIR'];
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const id = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
    let pr = parseSupervisedPr('https://github.com/team/repo/pull/123');
    let control: Awaited<ReturnType<typeof startSupervisedControl>> | undefined;
    try {
      process.env['HOME'] = home;
      process.env['XDG_RUNTIME_DIR'] = home;
      control = await startSupervisedControl({
        id,
        onStop: () => undefined,
        root: resolveSupervisedDirectory(createTestProductRuntime()),
        observe: {
          activity: () => 'needs-input',
          name: () => 'Private session name',
        },
        pr: {
          get: () => pr,
          set: (value) => {
            pr = value;
          },
        },
      });
      await linkSupervisedPr(
        id,
        'https://github.com/team/repo/pull/456',
        resolveSupervisedDirectory(createTestProductRuntime()),
      );
      const generation = String(
        (
          JSON.parse(
            readFileSync(
              join(resolveSupervisedDirectory(createTestProductRuntime()), id, 'state.json'),
              'utf8',
            ),
          ) as { generation?: unknown }
        ).generation,
      );
      expect(generation).toMatch(/^[A-Za-z0-9_-]{22}$/u);
      expect(await runSessionListCommand(['--format', 'text'], createTestProductRuntime())).toBe(0);
      const text = output.mock.calls.map(([value]) => String(value)).join('');
      expect(text).not.toContain(generation);
      expect(text).toContain(`${id}  liveness alive  control available  activity needs-input`);
      expect(text).not.toContain('Private session name');
      expect(text).not.toContain('github.com');
      expect(text).not.toMatch(/prompt|token|transcript/i);
      output.mockClear();
      expect(await runSessionListCommand(['--format', 'json'], createTestProductRuntime())).toBe(0);
      const json = output.mock.calls.map(([value]) => String(value)).join('');
      expect(JSON.parse(json).supervised.sessions).toEqual([
        { id, liveness: 'alive', control: 'available', activity: 'needs-input' },
      ]);
      expect(json).not.toContain(generation);
      expect(json).not.toContain('Private session name');
      expect(json).not.toContain('github.com');
      expect(json).not.toMatch(/prompt|token|transcript/i);
    } finally {
      await control?.close();
      output.mockRestore();
      if (previousHome === undefined) delete process.env['HOME'];
      else process.env['HOME'] = previousHome;
      if (previousRuntimeDirectory === undefined) delete process.env['XDG_RUNTIME_DIR'];
      else process.env['XDG_RUNTIME_DIR'] = previousRuntimeDirectory;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('keeps live peers separate from saved records and hides transcript content', () => {
    const result = executeSessionListCommand(['--format', 'json'], {
      cliName: 'test-product',
      userSessionStore: store([
        valid('same-id'),
        valid('user-only'),
        { id: 'broken', outcome: { status: 'corrupt', issues: [] } },
        { id: 'future', outcome: { status: 'unsupported', schemaVersion: 99 } },
      ]),
      projectSessionStore: store([
        valid('same-id'),
        { id: 'user-only', outcome: { status: 'missing' } },
      ]),
      readPeers: () => ({
        status: 'available',
        peers: [
          { sessionId: 'same-id', liveness: 'alive', status: 'working' },
          { sessionId: 'uncertain', liveness: 'unknown', status: 'unknown' },
          { sessionId: 'gone', liveness: 'dead', status: 'unknown' },
        ],
      }),
    });
    expect(result.exitCode).toBe(0);
    const parsed = JSON.parse(result.stdout);
    expect(parsed.live.processes).toEqual([
      { id: 'same-id', liveness: 'alive', activity: 'working' },
      { id: 'uncertain', liveness: 'unknown', activity: 'unknown' },
    ]);
    expect(parsed.saved).toEqual([
      { id: 'broken', availability: 'corrupt', source: 'user' },
      { id: 'future', availability: 'unsupported', source: 'user' },
      { id: 'same-id', availability: 'valid', source: 'project' },
      { id: 'user-only', availability: 'valid', source: 'user' },
    ]);
    expect(result.stdout).not.toMatch(/PRIVATE PROMPT|private\/project|messages/);
  });

  it('makes unavailable peer discovery visible without hiding saved sessions', () => {
    const result = executeSessionListCommand([], {
      cliName: 'test-product',
      userSessionStore: store([valid('saved')]),
      readPeers: () => ({ status: 'unavailable' }),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/Live processes.*unavailable/s);
    expect(result.stdout).toContain('saved');
    expect(result.stderr).toMatch(/peer discovery is unavailable/i);
  });

  it('rejects invalid flags before touching stores or peer discovery', () => {
    const list = vi.fn(() => []);
    const readPeers = vi.fn(() => ({ status: 'available' as const, peers: [] }));
    const result = executeSessionListCommand(['--format', 'yaml'], {
      cliName: 'test-product',
      userSessionStore: { ...store([]), list },
      readPeers,
    });
    expect(result.exitCode).toBe(1);
    expect(list).not.toHaveBeenCalled();
    expect(readPeers).not.toHaveBeenCalled();
  });

  it('does not create a missing peer directory or read an unsafe or linked one', () => {
    const root = mkdtempSync(join(tmpdir(), 'test-product-session-list-'));
    try {
      const absent = join(root, 'absent');
      expect(readLocalPeersForInventory(absent)).toEqual({ status: 'available', peers: [] });
      expect(existsSync(absent)).toBe(false);

      const unsafe = join(root, 'unsafe');
      mkdirSync(unsafe);
      chmodSync(unsafe, 0o755);
      expect(readLocalPeersForInventory(unsafe)).toEqual({ status: 'unavailable' });

      const linked = join(root, 'linked');
      symlinkSync(root, linked);
      expect(readLocalPeersForInventory(linked)).toEqual({ status: 'unavailable' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('routes session list before the interactive shell is assembled', async () => {
    const home = mkdtempSync(join(tmpdir(), 'test-product-session-list-route-'));
    const previousHome = process.env['HOME'];
    const previousRuntimeDirectory = process.env['XDG_RUNTIME_DIR'];
    const previousExit = process.exitCode;
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      process.env['HOME'] = home;
      process.env['XDG_RUNTIME_DIR'] = join(home, 'runtime');
      const handled = await runPreparsedCliCommand(
        {
          productRuntime: createTestProductRuntime(),
          providerDefinitions: [],
          projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', home),
        },
        ['node', 'test-product', 'session', 'list', '--format', 'json'],
        home,
      );
      expect(handled).toBe(true);
      expect(process.exitCode).toBe(0);
      const text = output.mock.calls.map(([value]) => String(value)).join('');
      expect(JSON.parse(text)).toEqual({
        live: { status: 'available', processes: [] },
        saved: [],
        supervised: { status: 'available', sessions: [] },
      });
    } finally {
      output.mockRestore();
      if (previousHome === undefined) delete process.env['HOME'];
      else process.env['HOME'] = previousHome;
      if (previousRuntimeDirectory === undefined) delete process.env['XDG_RUNTIME_DIR'];
      else process.env['XDG_RUNTIME_DIR'] = previousRuntimeDirectory;
      process.exitCode = previousExit;
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('labels a trusted workspace session by the store that actually holds it', async () => {
    const home = makeCanonicalTempDir('test-product-session-list-trusted-');
    const workspace = join(home, 'workspace');
    mkdirSync(workspace);
    const previousHome = process.env['HOME'];
    const previousRuntimeDirectory = process.env['XDG_RUNTIME_DIR'];
    const previousExit = process.exitCode;
    const output = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      process.env['HOME'] = home;
      process.env['XDG_RUNTIME_DIR'] = join(home, 'runtime');
      createUserSessionStore(createTestProductRuntime().layout.userPaths.sessions, {
        sealing: 'plain',
      }).save({
        id: 'user-held-session',
        cwd: workspace,
        createdAt: '2026-09-26T00:00:00.000Z',
        updatedAt: '2026-09-26T00:00:00.000Z',
        messages: [],
      });
      const identity = {
        repositoryKey: `fixture:${workspace}`,
        displayPath: workspace,
        worktreeRoot: workspace,
      };
      const snapshot = { state: 'trusted', generation: 1 } as const;
      const projectAccess = await new WorkspaceTrustService({
        projectFiles: createNodeWorkspaceProjectFiles(),
        identityResolver: { resolve: () => identity },
        projectStateDirectories: productProjectStateDirectories(createTestProductRuntime()),
        store: {
          inspect: async () => snapshot,
          grant: async () => snapshot,
          revoke: async () => ({ state: 'revoked', generation: 2 }),
        },
      }).inspect(workspace);
      expect(projectAccess.status).toBe('trusted');

      const handled = await runPreparsedCliCommand(
        { productRuntime: createTestProductRuntime(), providerDefinitions: [], projectAccess },
        ['node', 'test-product', 'session', 'list', '--format', 'json'],
        workspace,
      );

      expect(handled).toBe(true);
      const text = output.mock.calls.map(([value]) => String(value)).join('');
      // Where the host keeps trusted sessions in the user store, the same store must not also be
      // reported as the project's.
      expect((JSON.parse(text) as { saved: unknown }).saved).toEqual([
        { id: 'user-held-session', availability: 'valid', source: 'user' },
      ]);
    } finally {
      output.mockRestore();
      if (previousHome === undefined) delete process.env['HOME'];
      else process.env['HOME'] = previousHome;
      if (previousRuntimeDirectory === undefined) delete process.env['XDG_RUNTIME_DIR'];
      else process.env['XDG_RUNTIME_DIR'] = previousRuntimeDirectory;
      process.exitCode = previousExit;
      rmSync(home, { recursive: true, force: true });
    }
  });
});
