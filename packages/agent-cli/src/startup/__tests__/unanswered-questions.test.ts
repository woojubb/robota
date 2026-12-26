/**
 * A question of a command that nobody answers ends the command there, through the entry of the CLI,
 * with exit code 1 and one line on stderr. The line says that the question was not answered, and then
 * what the command did and what it did not, which each case holds against what the command leaves.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { createRestrictedWorkspaceProjectAccess } from '@robota-sdk/agent-framework';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  HeldTerminal,
  WITHOUT_AN_ANSWER,
  type TWithoutAnAnswer,
} from '../../__tests__/helpers/held-terminal.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import {
  enableSecureConversations,
  resolveRuntimeAgain,
} from '../../__tests__/helpers/secure-product-state.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';

const { start, trust } = vi.hoisted(() => ({
  start: vi.fn(),
  trust: { prepare: vi.fn(), inspect: vi.fn(), grant: vi.fn(), release: vi.fn() },
}));
vi.mock('../../cli.js', () => ({ startCli: start }));
vi.mock('../../bootstrap-diagnostics.js', () => ({ installCliDiagnostics: vi.fn() }));
vi.mock('../../cli-crash-policy.js', () => ({ installCliCrashPolicy: () => () => {} }));
vi.mock('../workspace-root-broker-composition.js', async (original) => ({
  ...(await original<object>()),
  createBrokeredWorkspaceTrust: async () => trust,
}));

import { startCliEntry } from '../../cli-entry.js';
import { PrintTerminal } from '../../print-terminal.js';
import { runSecureCommand } from '../../secure/secure-command.js';
import { runDoctorRoute } from '../doctor-route.js';
import { askServeOpenTrustQuestion } from '../headless-serve-trust-prompt.js';
import { askToTrustWorkspace } from '../interactive-trust-prompt.js';
import { runPreparsedCliCommand } from '../preparsed-command-routing.js';
import { runResetConfig } from '../reset-config.js';
import { confirmResumeOnTerminal, resolveStartupResume } from '../startup-resume.js';
import { runWorkspaceTrustCommand } from '../workspace-trust-command.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';

let home: string;
let runtime: ReturnType<typeof createTestProductRuntime>;
const restricted = () => createRestrictedWorkspaceProjectAccess('untrusted', home);

beforeEach(() => {
  vi.stubEnv('TERM', 'xterm');
  home = makeCanonicalTempDir('unanswered-question-');
  runtime = createTestProductRuntime('cedar', { HOME: home });
  trust.prepare.mockResolvedValue('the-candidate');
  trust.inspect.mockImplementation(async () => restricted());
  trust.release.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  rmSync(home, { recursive: true, force: true });
});

/** How a person leaves a question of a command, and what the command prints of it and exits with. */
async function unanswered(
  command: () => Promise<unknown>,
  question: string,
  [, leave, options]: TWithoutAnAnswer = WITHOUT_AN_ANSWER[0]!,
): Promise<{ readonly exitCode: unknown; readonly stdout: string; readonly stderr: string }> {
  const terminal = new HeldTerminal(options);
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  let returned: unknown;
  start.mockImplementation(async () => {
    returned = await command();
  });
  const run = startCliEntry({ productRuntime: runtime, commandModules: [] });
  await terminal.shows(question, run);
  leave(terminal);
  await run;
  return {
    exitCode: exit.mock.calls[0]?.[0] ?? returned,
    stdout: terminal.shown('stdout'),
    stderr: terminal.shown('stderr'),
  };
}

const NOT_ANSWERED = 'The question was not answered.';

describe('a question of a command that nobody answers', () => {
  it.each(WITHOUT_AN_ANSWER)('of `doctor --repair`, writes nothing: %s', async (...way) => {
    const ended = await unanswered(
      () =>
        runDoctorRoute(
          {
            version: '0.0.0-test',
            terminal: new PrintTerminal(),
            cwd: home,
            options: { productRuntime: runtime, projectAccess: restricted() },
            isTTY: true,
            env: {},
            userHome: home,
          },
          ['--repair', 'storage.user'],
        ),
      '? [y/N] ',
      way,
    );

    expect(ended.exitCode).toBe(1);
    expect(ended.stdout).toMatch(/^Repair storage\.user [^\n]*\? \[y\/N\] \n$/u);
    expect(ended.stderr).toBe(`${NOT_ANSWERED} Nothing was written.\n`);
    expect(readdirSync(home)).toEqual([]);
  });

  it('of `--reset`, deletes nothing', async () => {
    const settings = runtime.layout.userPaths.settings;
    mkdirSync(dirname(settings), { recursive: true });
    writeFileSync(settings, '{}');

    const ended = await unanswered(
      () =>
        runResetConfig(new PrintTerminal(), { productRuntime: runtime, yes: false, isTTY: true }),
      `Delete ${settings}? [y/N] `,
    );

    expect(ended).toEqual({
      exitCode: 1,
      stdout: `Delete ${settings}? [y/N] \n`,
      stderr: `${NOT_ANSWERED} Nothing was deleted.\n`,
    });
    expect(readFileSync(settings, 'utf8')).toBe('{}');
  });

  it.each<[of: string, command: () => Promise<unknown>, question: string, holds: string]>([
    [
      '`trust grant`',
      () => runWorkspaceTrustCommand(['grant'], home, runtime, []),
      'Trust this exact folder? [y/N] ',
      'Workspace trust was not granted.',
    ],
    [
      'an interactive start',
      () =>
        askToTrustWorkspace(restricted(), home, {
          productRuntime: runtime,
          interactive: true,
          accessFixed: false,
        }),
      'Trust this folder? [y/N] ',
      'The folder was not trusted.',
    ],
    [
      'a served start',
      () => askServeOpenTrustQuestion(restricted(), home, { productRuntime: runtime }),
      'Trust this folder? [y] trust and start / [r] start Restricted / [N] quit: ',
      'The folder was not trusted.',
    ],
  ])(
    'of %s, trusts nothing and lets the prepared candidate go',
    async (_of, command, question, holds) => {
      const ended = await unanswered(command, question);

      expect(ended.exitCode).toBe(1);
      expect(ended.stdout.endsWith(`\n${question}\n`)).toBe(true);
      expect(ended.stderr).toBe(`${NOT_ANSWERED} ${holds}\n`);
      expect(trust.grant).not.toHaveBeenCalled();
      expect(trust.release).toHaveBeenCalledExactlyOnceWith('the-candidate');
    },
  );

  it('of `trust grant` in a pipeline that the same Ctrl-C ends, exits with 1 all the same', async () => {
    const { exitCode } = process;
    onTestFinished(() => void (process.exitCode = exitCode));
    const terminal = new HeldTerminal({ tty: ['stdin'] });
    const run = runPreparsedCliCommand(
      { productRuntime: runtime, providerDefinitions: [] },
      ['node', 'cedar', 'trust', 'grant'],
      home,
    );
    await terminal.shows('Trust this exact folder? [y/N] ', run);
    terminal.interruptsThePipeline();

    expect(await run).toBe(true);
    // The route only sets the code, so the process is still there when the writes of the command fail.
    expect(await terminal.failsWrites()).toEqual({ stdout: 'EPIPE', stderr: 'EPIPE' });
    expect(process.exitCode).toBe(1);
    expect(trust.grant).not.toHaveBeenCalled();
    expect(trust.release).toHaveBeenCalledExactlyOnceWith('the-candidate');
  });

  it('of `trust grant` on an output nobody reads any more, exits with 1 and says so on stderr', async () => {
    const { exitCode } = process;
    onTestFinished(() => void (process.exitCode = exitCode));
    const terminal = new HeldTerminal({ tty: ['stdin'] });
    terminal.losesReaders(['stdout']);
    const run = runPreparsedCliCommand(
      { productRuntime: runtime, providerDefinitions: [] },
      ['node', 'cedar', 'trust', 'grant'],
      home,
    );
    // What the command says before the question fails only once the question waits.
    await terminal.isRead(run);
    expect(await terminal.failsWrites()).toEqual({ stdout: 'EPIPE' });
    // Nobody can answer any more: this line only ends the wait where it still goes on.
    terminal.types('yes\n');

    expect(await run).toBe(true);
    expect(process.exitCode).toBe(1);
    expect(terminal.shown('stderr')).toBe(`${NOT_ANSWERED} Workspace trust was not granted.\n`);
    expect(trust.grant).not.toHaveBeenCalled();
    expect(trust.release).toHaveBeenCalledExactlyOnceWith('the-candidate');
  });

  it.each([
    ['of `-r` on an unverified session', { resumeId: 'planted' }, 'mark it as yours? [y/N] '],
    ['of `-c` past a newer unverified one', { continueMode: true }, 'to review it. [y/N] '],
  ])('%s, resumes and changes none', async (_of, asked, question) => {
    const sessions = {
      planted: { updatedAt: '2099-01-01T00:00:00.000Z', authorship: 'unverified' },
      mine: { updatedAt: '2026-11-01T00:00:00.000Z', authorship: 'verified' },
    } as const;
    const load = (id: string) => {
      const { updatedAt, authorship } = sessions[id as keyof typeof sessions];
      const record: IInteractiveSessionRecord = {
        id,
        cwd: home,
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt,
        messages: [],
      };
      return { status: 'valid', record, authorship, digest: `digest-of-${id}` } as const;
    };
    const save = vi.fn();
    const remove = vi.fn();
    const store: IInteractiveSessionStore = withHoldReadClaim({
      list: () => Object.keys(sessions).map((id) => ({ id, outcome: load(id) })),
      load,
      save,
      delete: remove,
    });

    const ended = await unanswered(
      () =>
        resolveStartupResume(
          {
            store,
            cwd: home,
            continueMode: false,
            resumeId: undefined,
            reuseEmptySession: false,
            interactive: true,
            confirm: confirmResumeOnTerminal,
            write: () => undefined,
            ...asked,
          },
          (id) => `Session not found: ${id}`,
        ),
      question,
    );

    expect(ended.exitCode).toBe(1);
    expect(ended.stdout).toBe('');
    expect(ended.stderr.split('\n').slice(1)).toEqual([
      `${NOT_ANSWERED} No session was resumed or changed.`,
      '',
    ]);
    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it('of `secure disable`, leaves secure conversations on', async () => {
    await enableSecureConversations(runtime, { keyring: false });
    const productRuntime = resolveRuntimeAgain(runtime);
    const written: string[] = [];

    const ended = await unanswered(
      () =>
        runSecureCommand(['disable'], {
          productRuntime,
          stdout: (text) => written.push(text),
          stderr: (text) => written.push(text),
          stdinIsTTY: true,
        }),
      'will be saved in plaintext. [y/N] ',
    );

    expect(ended.exitCode).toBe(1);
    expect(written).toEqual([`${NOT_ANSWERED} Secure conversations remain on.\n`]);
    expect(resolveRuntimeAgain(runtime).conversationMode).toBe('secure');
  });

  it('of a list on a plain terminal, chooses nothing', async () => {
    const ended = await unanswered(
      () => new PrintTerminal().select(['first', 'second']),
      'Choose [1-2] (default: first): ',
      ['Ctrl-C at a terminal that sends whole lines', (terminal) => terminal.interrupts(), {}],
    );
    expect(ended.exitCode).toBe(1);
    expect(ended.stderr).toBe(`${NOT_ANSWERED} Nothing was chosen.\n`);
  });
});
