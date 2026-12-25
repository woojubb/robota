import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { enableOwnChildSessions } from '@robota-sdk/agent-core/node';
import { resetChildSessionsForTesting } from '@robota-sdk/agent-core/testing';
import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildWorkspaceMoveArgv, parseCliArgs } from '../../utils/cli-args.js';
import { resolveStartupWorkspaceProjectAccess } from '../workspace-project-composition.js';
import { argvCarryingSafeMode, createWorkspaceMoveAdapter } from '../workspace-move-adapter.js';

import type { IWorkspaceMoveRequest } from '@robota-sdk/agent-framework';

/** `/cd` in the TUI: save the conversation for the target, then run the product there. */
describe('buildWorkspaceMoveArgv', () => {
  it('keeps this run\'s flags and drops what to resume and what to run', () => {
    expect(
      buildWorkspaceMoveArgv(
        ['--model', 'm1', '-c', '--permission-mode', 'acceptEdits', 'hello world', '--fork-session'],
        { resumeId: 's2', movedFrom: '/w/a', restricted: false },
      ),
    ).toEqual([
      '--model=m1',
      '--permission-mode=acceptEdits',
      '--resume',
      's2',
      '--moved-from',
      '/w/a',
    ]);
  });

  it('keeps a value that begins with - attached to its flag', () => {
    const argv = buildWorkspaceMoveArgv(['--append-system-prompt=-be terse'], {
      resumeId: 's2',
      movedFrom: '/w/a',
      restricted: false,
    });
    expect(argv[0]).toBe('--append-system-prompt=-be terse');
    // The target run parses what the move produced.
    expect(() => parseCliArgs(argv)).not.toThrow();
  });

  it('drops the name, task file and replay log of this run', () => {
    expect(
      buildWorkspaceMoveArgv(['--name', 'x', '--task-file', './t.md', '--session-log', './l'], {
        resumeId: 's2',
        movedFrom: '/w/a',
        restricted: false,
      }),
    ).toEqual(['--resume', 's2', '--moved-from', '/w/a']);
  });

  it('replaces an earlier move and resume, and carries a restriction', () => {
    expect(
      buildWorkspaceMoveArgv(['-r', 'old', '--moved-from', '/w/0', '--restricted-workspace'], {
        resumeId: 's3',
        movedFrom: '/w/a',
        restricted: true,
      }),
    ).toEqual(['--resume', 's3', '--moved-from', '/w/a', '--restricted-workspace']);
  });
});

describe('a /cd target keeps safe mode', () => {
  it('adds the flag when safe mode came from the embedder, and carries it into the target argv', () => {
    const argv = argvCarryingSafeMode(['--model', 'm1'], true);
    expect(argv).toEqual(['--model', 'm1', '--safe-mode']);
    expect(argvCarryingSafeMode(['--safe-mode'], true)).toEqual(['--safe-mode']);
    expect(argvCarryingSafeMode(['--model', 'm1'], false)).toEqual(['--model', 'm1']);
    expect(
      buildWorkspaceMoveArgv(argv, { resumeId: 's2', movedFrom: '/w/a', restricted: true }),
    ).toContain('--safe-mode');
  });
});

describe('createWorkspaceMoveAdapter', () => {
  let home: string;
  let target: string;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-cd-home-')));
    target = join(home, 'target');
    mkdirSync(target);
    vi.stubEnv('HOME', home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  function request(restricted: boolean): IWorkspaceMoveRequest {
    return {
      fromCwd: '/w/a',
      targetCwd: target,
      restricted,
      record: {
        id: 'moved-1',
        name: 'work',
        cwd: target,
        createdAt: '2026-09-25T00:00:00.000Z',
        updatedAt: '2026-09-25T00:00:00.000Z',
        messages: [],
        history: [],
        systemPrompt: 'SYSTEM PROMPT',
        toolSchemas: [],
      },
    };
  }

  // Guard: the re-exec is the terminal handover's exemption from children in their own session.
  // On Windows no child gets a session of its own, so there is nothing to be exempt from.
  it.skipIf(process.platform === 'win32')('reruns the target with the terminal even in secure mode', async () => {
    let exitListener: (() => void) | undefined;
    const runSync = vi.fn().mockReturnValue({ status: 0 });
    const adapter = createWorkspaceMoveAdapter({productRuntime: createTestProductRuntime('test-product', { HOME: home }),
      providerDefinitions: [],
      userHome: home,
      argv: [],
      requestExit: vi.fn(),
      environment: {},
      resolveAccess: vi.fn(),
      onProcessExit: (listener) => {
        exitListener = listener;
      },
      runSync: runSync as never,
    });
    enableOwnChildSessions();
    try {
      await adapter.move(request(true));
      const previousExitCode = process.exitCode;
      exitListener!();
      process.exitCode = previousExitCode;
    } finally {
      resetChildSessionsForTesting();
    }

    const [, , options] = runSync.mock.calls[0]!;
    expect(options).toEqual(expect.objectContaining({ cwd: target, stdio: 'inherit' }));
    expect(options).not.toHaveProperty('detached');
  });

  it('saves the copy where the target session will look, then ends the TUI and reruns there', async () => {
    let exitListener: (() => void) | undefined;
    const requestExit = vi.fn();
    const runSync = vi.fn().mockReturnValue({ status: 7 });
    const resolveAccess = vi.fn();
    const selectedFile = join(home, 'selected.env');
    const runtime = createTestProductRuntime('test-product', {
      HOME: home,
      PRODUCT_CONFIG_FILE: selectedFile,
      SYNTHETIC_MOVE_KEY: 'synthetic-move-value',
      UNRELATED_PRIVATE_TOKEN: 'must-stay-parent-only',
    });
    mkdirSync(runtime.layout.userRoot, { recursive: true });
    writeFileSync(runtime.layout.userPaths.settings, JSON.stringify({
      currentProvider: 'selected',
      providers: { selected: { type: 'synthetic', model: 'fixture', apiKey: '$ENV:SYNTHETIC_MOVE_KEY' } },
    }));
    const adapter = createWorkspaceMoveAdapter({productRuntime: runtime,
      providerDefinitions: [],
      userHome: home,
      argv: ['--model', 'm1'],
      requestExit,
      environment: { PRODUCT_TELEMETRY_ENDPOINT: 'http://collector' },
      resolveAccess,
      onProcessExit: (listener) => {
        exitListener = listener;
      },
      runSync: runSync as never,
    });

    await adapter.move(request(true));

    // A Restricted session stays Restricted: the target's own trust is not even consulted.
    expect(resolveAccess).not.toHaveBeenCalled();
    const sessions = readdirSync(home, { recursive: true }).map(String);
    expect(sessions.some((path) => path.includes('moved-1'))).toBe(true);
    expect(requestExit).toHaveBeenCalledOnce();
    expect(runSync).not.toHaveBeenCalled();

    const previousExitCode = process.exitCode;
    exitListener!();
    const [, args, options] = runSync.mock.calls[0]!;
    expect(args).toEqual(
      expect.arrayContaining(['--model=m1', '--resume', 'moved-1', '--moved-from', '/w/a']),
    );
    expect(args).toContain('--restricted-workspace');
    expect(options).toEqual(expect.objectContaining({ cwd: target, stdio: 'inherit' }));
    // Telemetry startup took out of process.env is handed to the target run.
    expect((options as { env: Record<string, string> }).env['PRODUCT_TELEMETRY_ENDPOINT']).toBe(
      'http://collector',
    );
    expect((options as { env: Record<string, string> }).env['PRODUCT_CONFIG_FILE']).toBe(selectedFile);
    expect((options as { env: Record<string, string> }).env['SYNTHETIC_MOVE_KEY']).toBe('synthetic-move-value');
    expect((options as { env: Record<string, string> }).env['UNRELATED_PRIVATE_TOKEN']).toBeUndefined();
    expect(process.exitCode).toBe(7);
    process.exitCode = previousExitCode;
  });

  // The copy is the moving session's own state, which its claim's gate let in.
  it('saves the copy as the owner’s', async () => {
    const save = vi.spyOn(NodeSessionStore.prototype, 'save');
    const adapter = createWorkspaceMoveAdapter({
      providerDefinitions: [],
      productRuntime: createTestProductRuntime('test-product', { HOME: home }),
      userHome: home,
      argv: [],
      requestExit: vi.fn(),
      resolveAccess: vi.fn(),
      onProcessExit: () => undefined,
      runSync: vi.fn() as never,
    });

    await adapter.move(request(true));

    const moves = save.mock.calls.filter(([record]) => record.id === 'moved-1');
    expect(moves).toHaveLength(1);
    expect(moves[0]?.[1]).toEqual({ provenance: 'owner' });
    save.mockRestore();
  });

  it('asks the trust store about the target when the session is trusted', async () => {
    const resolveAccess = vi.fn().mockResolvedValue({
      status: 'restricted',
      reason: 'WorkspaceAuthorityRequired',
      trustState: 'untrusted',
    });
    const adapter = createWorkspaceMoveAdapter({providerDefinitions: [], productRuntime: createTestProductRuntime('test-product', { HOME: home }),
      userHome: home,
      argv: [],
      requestExit: vi.fn(),
      resolveAccess,
      onProcessExit: () => undefined,
      runSync: vi.fn() as never,
    });
    await adapter.move(request(false));
    expect(resolveAccess).toHaveBeenCalledWith(target);
    expect(existsSync(target)).toBe(true);
  });
});

describe('a /cd target never widens access', () => {
  it('starts restricted under the flag, whatever access the directory would get', async () => {
    const trusted = { status: 'trusted' } as never;
    const access = await resolveStartupWorkspaceProjectAccess(
      ['node', 'test-product', '--restricted-workspace'],
      '/w/b',
      { projectAccess: trusted },
    );
    expect(access.status).toBe('restricted');
    const without = await resolveStartupWorkspaceProjectAccess(['node', 'test-product'], '/w/b', {
      projectAccess: trusted,
    });
    expect(without).toBe(trusted);
  });
});
