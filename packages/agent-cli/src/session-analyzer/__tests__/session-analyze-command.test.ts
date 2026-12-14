/**
 * Integration tests: the `session analyze` command must read sessions from the
 * PROJECT store (cwd/the configured project directory/sessions) — where print/TUI actually persist them — as well as
 * the user level, and its --last/--session flags must work. These cover the two integration
 * bugs that the parser/reporter unit tests could not catch.
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNodeHostSessionStore } from '@robota-sdk/agent-framework/node';

import { runSessionAnalyze } from '../session-analyze-command.js';

import type { IInteractiveSessionStore } from '@robota-sdk/agent-interface/session';

function sessionRecord(id: string, cwd: string): unknown {
  const t = (ms: number): string => new Date(1_781_000_000_000 + ms).toISOString();
  return {
    id,
    cwd,
    createdAt: t(0),
    updatedAt: t(20_000),
    // `messages` is required by the contract. The store now decodes, so a fixture without
    // it is a corrupt record rather than a partial one.
    messages: [],
    history: [
      { id: 'h1', timestamp: t(0), category: 'chat', type: 'user' },
      { id: 'h2', timestamp: t(2_000), category: 'event', type: 'tool-start' },
      { id: 'h3', timestamp: t(2_300), category: 'event', type: 'tool-end' },
      // tool-end → assistant gap of 12s exercises the "Slow intervals (>10s)" path.
      { id: 'h4', timestamp: t(14_300), category: 'chat', type: 'assistant' },
    ],
  };
}

function writeSession(sessionsDir: string, id: string, cwd: string): void {
  mkdirSync(sessionsDir, { recursive: true });
  // The store persists the versioned envelope, so a fixture that writes the bare record
  // is a pre-envelope file and now loads as `unsupported` — which is correct, and not what this
  // suite is testing.
  writeFileSync(
    join(sessionsDir, `${id}.json`),
    JSON.stringify({ schemaVersion: 1, record: sessionRecord(id, cwd) }),
    'utf8',
  );
}

describe('runSessionAnalyze integration', () => {
  let home: string;
  let project: string;
  let stdout: string[];
  let stderr: string[];
  let exitCode: number | undefined;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-obs-home-')));
    project = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-obs-proj-')));
    stdout = [];
    stderr = [];
    exitCode = undefined;
    vi.spyOn(process.stdout, 'write').mockImplementation(((c: unknown) => {
      stdout.push(String(c));
      return true;
    }) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((c: unknown) => {
      stderr.push(String(c));
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exitCode = code ?? 0;
      throw new Error(`process.exit:${exitCode}`);
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(home, { recursive: true, force: true });
    rmSync(project, { recursive: true, force: true });
  });

  async function run(
    argv: string[],
    store = createNodeHostSessionStore(join(project, '.test-product', 'sessions'), {
      sealing: 'plain',
    }),
    userStore = createNodeHostSessionStore(join(home, '.test-product', 'sessions'), {
      sealing: 'plain',
    }),
  ): Promise<void> {
    try {
      await runSessionAnalyze(argv, project, store, userStore);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('process.exit:')) throw error;
    }
  }

  it('analyzes the most recent PROJECT-level session (the real storage location)', async () => {
    writeSession(join(project, '.test-product', 'sessions'), 'session_1781000001000_aaa', project);

    await run([]);

    expect(exitCode).toBeUndefined(); // no exit() on success
    const out = stdout.join('');
    expect(out).toContain('session_1781000001000_aaa');
    expect(out).toMatch(/Timing|LLM|Tool|Slow/i);
  });

  it('--last aggregates multiple sessions (flag is delivered, not rejected)', async () => {
    const dir = join(project, '.test-product', 'sessions');
    writeSession(dir, 'session_1781000001000_aaa', project);
    writeSession(dir, 'session_1781000002000_bbb', project);

    await run(['--last', '10']);

    const out = stdout.join('');
    expect(out).toMatch(/Analyzed 2 session|sessions/i);
    expect(stderr.join('')).not.toContain('Unknown option');
  });

  it('no sessions in either location → stderr error + exit 1', async () => {
    await run([]);

    expect(exitCode).toBe(1);
    const err = stderr.join('');
    expect(err).toContain('No session files found');
    expect(err).toContain('configured user or authorized project session stores');
  });

  it('--session <prefix> selects a specific session', async () => {
    const dir = join(project, '.test-product', 'sessions');
    writeSession(dir, 'session_1781000001000_aaa', project);
    writeSession(dir, 'session_1781000002000_bbb', project);
    const store = createNodeHostSessionStore(dir, {
      sealing: 'plain',
    }) as Required<IInteractiveSessionStore>;
    // One pass gives both the readable records and how many sealed ones were left out.
    const scan = vi.spyOn(store, 'scan');

    await run(['--session', '1781000002000'], store);

    const out = stdout.join('');
    expect(scan).toHaveBeenCalledOnce();
    expect(out).toContain('session_1781000002000_bbb');
    expect(out).not.toContain('session_1781000001000_aaa');
  });

  it('loads an exact session id without enumerating the project store', async () => {
    const id = 'session_1781000002000_bbb';
    const dir = join(project, '.test-product', 'sessions');
    writeSession(join(home, '.test-product', 'sessions'), id, home);
    writeSession(dir, id, project);
    const store = createNodeHostSessionStore(dir, {
      sealing: 'plain',
    }) as Required<IInteractiveSessionStore>;
    const list = vi.spyOn(store, 'list').mockImplementation(() => {
      throw new Error('exact session lookup enumerated the store');
    });
    const scan = vi.spyOn(store, 'scan').mockImplementation(() => {
      throw new Error('exact session lookup enumerated the store');
    });

    await run(['--session', id], store);

    expect(list).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(stdout.join('')).toContain(id);
    expect(stdout.join('')).toContain(`cwd: ${project}`);
    expect(stdout.join('')).not.toContain(`cwd: ${home}`);
  });

  it('loads an exact session from the injected user store without enumerating either store', async () => {
    const id = 'session_1781000002000_user';
    const userDirectory = join(home, '.test-product', 'sessions');
    writeSession(userDirectory, id, home);
    const userStore = createNodeHostSessionStore(userDirectory, { sealing: 'plain' });
    const projectStore = createNodeHostSessionStore(join(project, '.test-product', 'sessions'), {
      sealing: 'plain',
    });
    const userList = vi.spyOn(userStore, 'list').mockImplementation(() => {
      throw new Error('exact lookup enumerated the injected user store');
    });
    const projectList = vi.spyOn(projectStore, 'list').mockImplementation(() => {
      throw new Error('exact lookup enumerated the project store');
    });

    await run(['--session', id], projectStore, userStore);

    expect(exitCode).toBeUndefined();
    expect(userList).not.toHaveBeenCalled();
    expect(projectList).not.toHaveBeenCalled();
    expect(stdout.join('')).toContain(id);
    expect(stdout.join('')).toContain(`cwd: ${home}`);
  });

  it('--session with an unknown id → error + exit 1', async () => {
    writeSession(join(project, '.test-product', 'sessions'), 'session_1781000001000_aaa', project);

    await run(['--session', 'doesnotexist']);

    expect(exitCode).toBe(1);
    expect(stderr.join('')).toContain('Session not found');
  });

  it('does not send an unsafe session selector to an exact store lookup', async () => {
    const dir = join(project, '.test-product', 'sessions');
    writeSession(dir, 'session_1781000001000_aaa', project);
    const store = createNodeHostSessionStore(dir, { sealing: 'plain' });
    const load = vi.spyOn(store, 'load');

    await run(['--session', '../outside'], store);

    expect(load).not.toHaveBeenCalledWith('../outside');
    expect(exitCode).toBe(1);
    expect(stderr.join('')).toContain('Session not found');
  });

  it('retains the configured-store error when exact and prefix lookup both have no records', async () => {
    await run(['--session', 'session_missing']);

    expect(exitCode).toBe(1);
    expect(stderr.join('')).toContain(
      'No session files found in configured user or authorized project session stores.',
    );
  });

  it('merges user-level and project-level sessions (project wins on id collision)', async () => {
    writeSession(join(home, '.test-product', 'sessions'), 'session_1781000000500_user', project);
    writeSession(join(project, '.test-product', 'sessions'), 'session_1781000003000_proj', project);

    await run(['--last', '10']);

    const out = stdout.join('');
    expect(out).toMatch(/Analyzed 2 session/i);
  });

  // --usage reports token usage broken down by source.
  it('--usage reports per-source token usage with a top consumer', async () => {
    const id = 'session_1781000005000_use';
    const observation = (
      observationId: string,
      total: number,
      source?: Record<string, unknown>,
    ): Record<string, unknown> => ({
      usageObservationId: observationId,
      outcome: 'success',
      usage: {
        kind: 'exact',
        scope: 'turn',
        totalTokens: total,
        promptTokens: Math.round(total * 0.6),
        completionTokens: total - Math.round(total * 0.6),
        contextUsedTokens: total,
        contextMaxTokens: 200_000,
        contextUsedPercentage: 0,
        cost: { status: 'billed', amountMicroUsd: total * 10 },
      },
      ...(source ? { source } : {}),
    });
    const record = {
      id,
      cwd: project,
      createdAt: new Date(1_781_000_005_000).toISOString(),
      updatedAt: new Date(1_781_000_006_000).toISOString(),
      messages: [],
      history: [
        {
          id: 'u1',
          timestamp: new Date(1).toISOString(),
          category: 'event',
          type: 'usage-observation',
          data: observation('u1', 100),
        },
        {
          id: 'u2',
          timestamp: new Date(2).toISOString(),
          category: 'event',
          type: 'usage-observation',
          data: observation('u2', 400, {
            scope: 'background',
            id: 'bg-1',
            label: 'HARNESS-AND-CI',
          }),
        },
      ],
    };
    const dir = join(project, '.test-product', 'sessions');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.json`), JSON.stringify({ schemaVersion: 1, record }), 'utf8');
    const store = createNodeHostSessionStore(dir, { sealing: 'plain' });
    const list = vi.spyOn(store, 'list').mockImplementation(() => {
      throw new Error('exact usage lookup enumerated the store');
    });

    await run(['--usage', '--session', id], store);

    const out = stdout.join('');
    expect(list).not.toHaveBeenCalled();
    expect(out).toContain('Token usage');
    expect(out).toContain('HARNESS-AND-CI');
    expect(out).toContain('main thread');
    expect(out).toMatch(/top consumer: HARNESS-AND-CI/);
  });
});
