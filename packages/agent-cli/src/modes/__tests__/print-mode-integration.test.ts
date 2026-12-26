import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
/**
 * Print mode integration tests.
 *
 * Drives runPrintMode with a real file-backed session store and a stub provider
 * to verify session resume/fork semantics that the TUI already has.
 */

import { mkdirSync, mkdtempSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { createNodeHostSessionStore, loadOrgPolicy } from '@robota-sdk/agent-framework/node';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CORE_HARNESS_PROMPT } from '../../harness/core-harness.js';
import { runPrintMode } from '../print-mode.js';
import { buildServeSessionOptions } from '../serve-mode.js';
import { presetSessionFields } from '../../startup/preset-session-fields.js';
import {
  buildPresetSurfaceOptions,
  toSessionOptions,
} from '../../startup/preset-surface-options.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IPrintModeSessionResolution } from '../print-mode.js';
import type { IParsedCliArgs } from '../../utils/cli-args.js';
import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';
import { scriptedReplies } from '../../__tests__/helpers/scripted-replies.js';
import type { IOrgPolicy } from '@robota-sdk/agent-framework';

const testHost = createTestFrameworkHost();

const policyHome = vi.hoisted(() => ({ value: '' }));

// Linux can cache homedir() before a test stubs HOME. Point the real policy loader at this
// test's temporary home without relying on that platform-dependent cache behavior.
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: (): string => policyHome.value || actual.homedir() };
});

class ExitSentinel extends Error {
  constructor(public readonly code: number) {
    super(`process.exit(${code})`);
  }
}

interface IRecordingProvider {
  provider: IAIProvider;
  /** Messages of the most recent chat() call. */
  lastMessages(): TUniversalMessage[];
}

function createRecordingProvider(response: string): IRecordingProvider {
  const { provider, requests } = scriptedReplies(response);
  return { provider, lastMessages: () => requests.at(-1) ?? [] };
}

function systemTextOf(messages: TUniversalMessage[]): string {
  return messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content ?? '')
    .join('\n');
}

function makeArgs(overrides: Partial<IParsedCliArgs> = {}): IParsedCliArgs {
  return {
    positional: [],
    help: false,
    printMode: true,
    serve: false,
    open: false,
    continueMode: false,
    resumeId: undefined,
    language: undefined,
    permissionMode: undefined,
    maxTurns: 1,
    goal: undefined,
    goalMaxIterations: undefined,
    forkSession: false,
    sessionName: undefined,
    outputFormat: 'text',
    format: undefined,
    summary: undefined,
    source: undefined,
    systemPrompt: undefined,
    appendSystemPrompt: undefined,
    taskFile: undefined,
    version: false,
    reset: false,
    bare: false,
    safeMode: false,
    allowedTools: undefined,
    deniedTools: undefined,
    model: undefined,
    preset: undefined,
    noSessionPersistence: false,
    jsonSchema: undefined,
    configure: false,
    configureProvider: undefined,
    provider: undefined,
    sessionLog: undefined,
    providerType: undefined,
    baseURL: undefined,
    apiKey: undefined,
    apiKeyEnv: undefined,
    setCurrent: false,
    settingsScope: undefined,
    checkUpdate: false,
    disableUpdateCheck: false,
    dryRun: false,
    yes: false,
    memory: undefined,
    memoryAutoSave: false,
    screenReader: undefined,
    reducedMotion: undefined,
    ...overrides,
  };
}

async function runPrint(
  cwd: string,
  prompt: string,
  provider: IAIProvider,
  sessionResolution: IPrintModeSessionResolution = {},
  beforeExit?: () => Promise<void>,
  orgPolicy?: IOrgPolicy,
  args: Partial<IParsedCliArgs> = {},
): Promise<number> {
  const sessionStore = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
    sealing: 'plain',
  });
  try {
    await runPrintMode(
      createTestProductRuntime(), testHost, cwd,
      makeArgs({ positional: [prompt], ...args }),
      { provider },
      sessionStore,
      [],
      (() => {
        throw new Error('subagent runner not used in print-mode resume tests');
      }) as never,
      [],
      {},
      [],
      {} as never,
      sessionResolution,
      { model: 'test-model' },
      {},
      undefined,
      beforeExit,
      orgPolicy,
    );
  } catch (error) {
    if (error instanceof ExitSentinel) {
      return error.code;
    }
    throw error;
  }
  throw new Error('runPrintMode returned without calling process.exit');
}

describe('print mode session resume integration', () => {
  let cwd: string;
  let stdoutWriteCount = 0;
  let stdoutChunks: string[] = [];
  /** Stands for the stdout of this process, which says itself whether it is a terminal. */
  let stdout: Writable & { isTTY: boolean };

  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-print-resume-')));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitSentinel(code ?? 0);
    }) as never);
    stdoutWriteCount = 0;
    stdoutChunks = [];
    const held = new Writable({
      decodeStrings: false,
      write: (chunk: string, _encoding, taken) => {
        stdoutWriteCount += 1;
        stdoutChunks.push(chunk);
        taken();
      },
    });
    stdout = Object.assign(held, { isTTY: false });
    vi.spyOn(process, 'stdout', 'get').mockReturnValue(stdout as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('runs spill cleanup before print mode exits after a provider failure', async () => {
    const { provider } = createRecordingProvider('unused');
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const failingProvider: IAIProvider = {
      ...provider,
      chat: async () => {
        throw new Error('controlled provider failure');
      },
    };
    expect(await runPrint(cwd, 'hello', failingProvider, {}, cleanup)).toBe(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('gives stdout the answer as the model wrote it, and the end of its line', async () => {
    const answer = 'all:\n\tcc \u001b[31mmain.c\u001b[0m\t\u009b2K# done';
    const { provider } = createRecordingProvider(answer);
    // A bare run adds no line of its own about the effort.
    const run = runPrint(cwd, 'Write a Makefile', provider, {}, undefined, undefined, { bare: true });
    expect(await run).toBe(0);
    expect(stdoutChunks.join('')).toBe(`${answer}\n`);
  });

  it.each([
    ['asked for as text', 'text'],
    ['with no format named', undefined],
  ] as const)('shows a person at a terminal the answer %s', async (_how, outputFormat) => {
    stdout.isTTY = true;
    const answer = 'all:\n\tcc \u001b[31mmain.c\u001b[0m \u009b2K# done\n\n  \u001b[1Aend';
    const { provider } = createRecordingProvider(answer);
    const args = { bare: true, outputFormat };
    expect(await runPrint(cwd, 'Write', provider, {}, undefined, undefined, args)).toBe(0);
    expect(stdoutChunks.join('')).toBe('all:\n\tcc main.c # done\n\n  end\n');
  });

  it.each([
    ['json', 'a pipe', false],
    ['stream-json', 'a pipe', false],
    ['json', 'a terminal', true],
    ['stream-json', 'a terminal', true],
  ] as const)(
    'gives stdout the %s of a run as it is on %s, and the end of each line',
    async (outputFormat, _where, isTTY) => {
      stdout.isTTY = isTTY;
      // JSON leaves this character as it is, so nothing but the way out could take it away.
      const answer = 'cc \u009b2Kmain.c # done';
      const { provider } = createRecordingProvider(answer);
      const args = { bare: true, outputFormat };
      expect(await runPrint(cwd, 'Write', provider, {}, undefined, undefined, args)).toBe(0);

      const store = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
        sealing: 'plain',
      });
      const session_id = store.list()[0]?.id;
      const written = stdoutChunks.join('');
      const result = { type: 'result', result: answer, session_id, subtype: 'success' };
      const streamed = {
        type: 'stream_event',
        event: { type: 'content_block_delta', delta: { type: 'text_delta', text: answer } },
        session_id,
        // Made up for the event, so it is read from it.
        uuid: (JSON.parse(written.split('\n')[0]!) as { uuid?: string }).uuid,
      };
      const events = outputFormat === 'json' ? [result] : [streamed, result];
      expect(written).toBe(events.map((event) => `${JSON.stringify(event)}\n`).join(''));
    },
  );

  it('starts exactly one new session when no resume id is given (continue-or-start)', async () => {
    const { provider } = createRecordingProvider('first answer');
    const exitCode = await runPrint(cwd, 'Remember this number: 42', provider);

    expect(exitCode).toBe(0);
    const store = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    });
    expect(store.list()).toHaveLength(1);
  });

  it('resume loads prior messages into the provider request and creates no extra session', async () => {
    const first = createRecordingProvider('first answer');
    await runPrint(cwd, 'Remember this number: 42', first.provider);

    const store = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    });
    const priorId = store.list()[0]?.id;
    expect(priorId).toBeDefined();

    const second = createRecordingProvider('it was 42');
    const exitCode = await runPrint(
      cwd,
      'What number did I ask you to remember?',
      second.provider,
      {
        resumeSessionId: priorId,
      },
    );

    expect(exitCode).toBe(0);
    const contents = second
      .lastMessages()
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n');
    expect(contents).toContain('Remember this number: 42');
    expect(contents).toContain('first answer');
    expect(contents).toContain('What number did I ask you to remember?');

    const ids = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    })
      .list()
      .map((record) => record.id);
    expect(ids).toEqual([priorId]);
  });

  it('fork creates a new independent session with restored context, original untouched', async () => {
    const first = createRecordingProvider('first answer');
    await runPrint(cwd, 'Remember this number: 42', first.provider);

    const store = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    });
    const priorEntry = store.list()[0];
    if (priorEntry?.outcome.status !== 'valid') {
      throw new Error(
        `expected a readable prior session, store reported ${priorEntry?.outcome.status}`,
      );
    }
    const priorRecord = priorEntry.outcome.record;
    expect(priorRecord).toBeDefined();
    const priorMessageCount = priorRecord.messages.length;

    const forked = createRecordingProvider('forked answer');
    const exitCode = await runPrint(cwd, 'And in the fork?', forked.provider, {
      resumeSessionId: priorRecord.id,
      forkSession: true,
    });

    expect(exitCode).toBe(0);
    // Framework fork semantics (SPEC-conform): a fork is a fresh UUID WITH
    // the source conversation restored — prior messages ARE injected, same as resume.
    const contents = forked
      .lastMessages()
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n');
    expect(contents).toContain('And in the fork?');
    expect(contents).toContain('Remember this number: 42');

    const afterEntries = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    }).list();
    const after = afterEntries.flatMap((e) =>
      e.outcome.status === 'valid' ? [e.outcome.record] : [],
    );
    expect(after).toHaveLength(2);
    const original = after.find((record) => record.id === priorRecord.id);
    expect(original).toBeDefined();
    expect(original?.messages).toHaveLength(priorMessageCount);
    expect(stdoutWriteCount).toBeGreaterThan(0);
  });

  it('rejects a blocked slash command with a policy loaded from disk', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-print-policy-')));
    try {
      mkdirSync(join(home, '.test-product'));
      writeFileSync(
        join(home, '.test-product', 'org-policy.json'),
        JSON.stringify({ blockedCommands: ['clear'], adminContact: 'ops@example.test' }),
      );
      policyHome.value = home;
      const orgPolicy = loadOrgPolicy(join(home, '.test-product', 'org-policy.json'));
      expect(orgPolicy).not.toBeNull();

      const { provider, lastMessages } = createRecordingProvider('unexpected provider reply');
      const exitCode = await runPrint(cwd, '/clear', provider, {}, undefined, orgPolicy ?? undefined);

      expect(exitCode).toBe(1);
      expect(stdoutChunks.join('')).toContain('Command /clear is blocked');
      expect(stdoutChunks.join('')).toContain('ops@example.test');
      expect(lastMessages()).toEqual([]);
    } finally {
      policyHome.value = '';
      rmSync(home, { recursive: true, force: true });
    }
  });
});

/**
 * The CLI-sourced prompt flags must reach the surface, not just the helper.
 *
 * A mode that does not forward them parses `--append-system-prompt` and `--task-file` and then
 * drops them. A test of the helper passes in that state, which is why the print case asserts what
 * the PROVIDER received: the system message is the only place their effect is observable.
 */
describe('CLI-sourced prompt flags reach the session', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-append-prompt-')));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitSentinel(code ?? 0);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('print mode: the composed addition arrives on the projection, not from a second helper call', async () => {
    const { provider, lastMessages } = createRecordingProvider('ok');
    const sessionStore = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    });
    try {
      await runPrintMode(
        createTestProductRuntime(), testHost, cwd,
        makeArgs({ positional: ['hello'] }),
        { provider },
        sessionStore,
        [],
        (() => {
          throw new Error('subagent runner not used here');
        }) as never,
        [],
        {},
        [],
        {} as never,
        {},
        { model: 'test-model', cliAppendSystemPrompt: 'REMEMBER-THE-PASSPHRASE' },
      );
    } catch (error) {
      if (!(error instanceof ExitSentinel)) throw error;
    }
    expect(systemTextOf(lastMessages())).toContain('REMEMBER-THE-PASSPHRASE');
  });

  it('serve mode: the served session receives the same addition', () => {
    // Asserted on the OPTIONS the served runtime starts with, not on the helper — serve is the
    // surface where a missing forward is least visible, because nothing there prints the prompt.
    // `TInteractiveSessionOptions` is a union, and the injected member has no `appendSystemPrompt`
    // because it takes an already-built session. Serve always builds the standard member, so the
    // read is narrowed here rather than by widening the framework's public surface for a test.
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd,
      args: makeArgs({}),
      preset: { cliAppendSystemPrompt: 'SERVED-ADDITION' },
    } as never) as { appendSystemPrompt?: string };
    expect(options.appendSystemPrompt).toBe('SERVED-ADDITION');
  });

  it('serve mode forwards the host live trace port to its session', () => {
    const livePromptTrace = { enqueue: vi.fn() };
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd, args: makeArgs({}), preset: {}, livePromptTrace,
    } as never);
    expect(options.livePromptTrace).toBe(livePromptTrace);
  });

  it('the shared mapper takes the tool lists from the PRESET SURFACE', () => {
    // The claim the projection test cannot make. It asserts the mode surfaces ACCEPT every field —
    // a compile-time property — and a mode can accept `allowedTools` while reading
    // `parseToolList(args.…)` instead. Accepting a field and reading it are different claims.
    expect(
      presetSessionFields({
        allowedTools: ['FromPreset'],
        deniedTools: ['DeniedByPreset'],
        cliAppendSystemPrompt: 'CLI-TEXT',
      }),
    ).toEqual({
      allowedTools: ['FromPreset'],
      deniedTools: ['DeniedByPreset'],
      appendSystemPrompt: 'CLI-TEXT',
    });
  });

  it('the mapper omits what the surface did not state, rather than emptying it', () => {
    // The guard: returning `allowedTools: []` for a surface that named none would read as "nothing is
    // permitted" at the session, which is the opposite of absent.
    expect(presetSessionFields({})).toEqual({});
  });

  it('serve mode reads the RESOLVED tool lists, not the raw flags', () => {
    // A served session has the raw flags at hand as well as the preset surface. Reading
    // `parseToolList(args.…)` here would apply a preset's lists in the TUI and silently ignore them
    // under `--serve`. A test that the surface ACCEPTS the field cannot catch that, since accepting
    // it is a compile-time property; this one asserts that it is READ.
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd,
      args: makeArgs({ allowedTools: 'FromFlag', deniedTools: 'FromFlag' }),
      preset: { allowedTools: ['FromPreset'], deniedTools: ['DeniedByPreset'] },
    } as never) as { allowedTools?: readonly string[]; deniedTools?: readonly string[] };

    expect(options.allowedTools).toEqual(['FromPreset']);
    expect(options.deniedTools).toEqual(['DeniedByPreset']);
  });

  it('the projection carries what the flags compose, so every surface reads one value', () => {
    // Composed BY the projection, from the raw flags — not handed in already composed. A helper
    // that each shell has to call for itself works and still leaves out the shell that does not
    // call it.
    const surface = buildPresetSurfaceOptions(createTestProductRuntime(), {} as never, 'acme', 'default', {
      cwd,
      args: makeArgs({ appendSystemPrompt: 'FROM-FLAG' }),
    });
    expect(surface.cliAppendSystemPrompt).toBe('FROM-FLAG');
    // interactive receives it through this hop and no other, renamed onto the session's own key —
    // and kept off the preset's `appendSystemPrompt` until here, so the merge order stays open.
    expect(toSessionOptions(surface).appendSystemPrompt).toBe('FROM-FLAG');
  });
});

/**
 * The core harness is composed once, in the projection, and every shell reads it from there.
 * Asserted against what the PROVIDER received for print mode, because the request is the only place
 * the text's arrival is observable; the other two shells are compared on the options they start with.
 */
describe('the core harness reaches the model on every surface', () => {
  let cwd: string;

  beforeEach(() => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-core-harness-')));
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new ExitSentinel(code ?? 0);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(cwd, { recursive: true, force: true });
  });

  it('print, serve and interactive start from one seed, and the provider gets the core once', async () => {
    const surface = buildPresetSurfaceOptions(
      createTestProductRuntime(),
      { systemPrompt: 'PRESET-GUIDANCE' } as never,
      'acme',
      'default',
    );
    const { provider, lastMessages } = createRecordingProvider('ok');
    const sessionStore = createNodeHostSessionStore(join(cwd, '.test-product', 'sessions'), {
      sealing: 'plain',
    });
    try {
      await runPrintMode(
        createTestProductRuntime(), testHost, cwd,
        makeArgs({ positional: ['hello'] }),
        { provider },
        sessionStore,
        [],
        (() => {
          throw new Error('subagent runner not used here');
        }) as never,
        [],
        {},
        [],
        {} as never,
        {},
        { model: 'test-model', ...surface },
      );
    } catch (error) {
      if (!(error instanceof ExitSentinel)) throw error;
    }
    const served = buildServeSessionOptions({ providerOptions: { provider: {} as never },
      host: testHost,
      productRuntime: createTestProductRuntime(),
      cwd,
      args: makeArgs({}),
      preset: surface,
    } as never) as { presetSystemPrompt?: string; productSections?: unknown };

    const core = [{ id: 'core-harness', content: CORE_HARNESS_PROMPT }];
    expect(surface.systemPrompt).toBe('PRESET-GUIDANCE');
    expect(surface.productSections).toEqual(core);
    expect(served.presetSystemPrompt).toBe('PRESET-GUIDANCE');
    expect(served.productSections).toEqual(core);
    expect(toSessionOptions(surface).presetSystemPrompt).toBe('PRESET-GUIDANCE');
    expect(toSessionOptions(surface).productSections).toEqual(core);

    const system = systemTextOf(lastMessages());
    expect(system.split(CORE_HARNESS_PROMPT)).toHaveLength(2);
    expect(system).toContain(`${CORE_HARNESS_PROMPT}\n\nPRESET-GUIDANCE`);
  });
});
