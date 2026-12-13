/**
 * Loopback qualification of the pinned native executable as a managed-run provider.
 *
 * The real executable runs inside the provider's sandbox with loopback-only networking against a
 * simulated model API on 127.0.0.1, a disposable home and configuration, and a synthetic
 * credential. Managed-turn scenarios check the durable journal, model requests and process
 * confinement. The transcript scenario verifies the native restart mechanism in isolation.
 * No real credential and no outbound connection are involved.
 *
 * Local only, never part of `test`; it needs an install root (see docs/README.md):
 *   pnpm --filter @robota-sdk/agent-provider-native-runtime install-native-runtime -- --root <dir>
 *   NATIVE_RUNTIME_ROOT=<dir> pnpm --filter @robota-sdk/agent-provider-native-runtime qualify
 */
import { execFileSync, spawnSync, type SpawnSyncOptions } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { FunctionTool } from '@robota-sdk/agent-core';
import { runJournaledTurn, Session, SessionBusyError } from '@robota-sdk/agent-session';
import { NodeExecutionJournalStore, NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  INSTALL_COMMAND,
  loadNativeRuntime,
  NativeRuntimeProvider,
  PINNED_NATIVE_RUNTIME,
} from '../index.js';
import {
  createNativeLauncher,
  nativeEnvironment,
  NATIVE_CREDENTIAL_VARIABLE,
  sandboxProfile,
} from '../native-process.js';
import type { INativeUserMessage, TNativeTranscriptOptions } from '../native-sdk.js';
import {
  startSimulatedModelApi,
  toolResultsOf,
  type ISimulatedModelApi,
} from './simulated-model-api.js';

const supported = process.platform === 'darwin';
const NATIVE_ROOT = process.env['NATIVE_RUNTIME_ROOT'];
// Longer than the executable waits before it reports progress on a running tool call.
const SLOW_CALL_MS = 50_000;
const INITIAL_INTERRUPT_GRACE_MS = 100;
const LATE_INTERRUPT_GRACE_MS = 2_000;
const PROMPT_MARKER = `qualification-prompt-${randomBytes(6).toString('hex')}`;
// Shaped like a subscription token so the executable routes it as one; built at run time so no
// token-shaped literal is stored in the repository.
const SYNTHETIC_CREDENTIAL = [
  ['sk', 'ant', 'oat01'].join('-'),
  randomBytes(24).toString('hex'),
].join('-');

interface IHarness {
  readonly root: string;
  readonly scratchRoot: string;
  readonly sessions: string;
  readonly api: ISimulatedModelApi;
  readonly stderr: string[];
}

let harness: IHarness;

function filesUnder(directory: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (entry.isFile()) found.push(path);
  }
  return found;
}

/** Every record the durable journal holds for the session, read back through the store itself. */
async function journalRecords(sessionId: string): Promise<{ kind: string }[]> {
  const directory = join(harness.sessions, 'journals', sessionId);
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  const journal = new NodeExecutionJournalStore(harness.sessions, { sealing: 'plain' }).forSession(
    sessionId,
  );
  const records: { kind: string }[] = [];
  for (const name of names.filter((entry) => entry.endsWith('.jsonl'))) {
    const executionId = Buffer.from(name.slice(0, -'.jsonl'.length), 'hex').toString('utf8');
    records.push(...(await journal.read(executionId)));
  }
  return records;
}

/** What a host tool saw while the native process was alive: its own and a child's environment, and the native scratch files. */
interface IObservation {
  readonly hostHasCredential: boolean;
  readonly childHasCredential: boolean;
  readonly scratchFiles: number;
  readonly scratchLeaks: readonly string[];
}

function observe(): IObservation {
  const child = execFileSync('/usr/bin/env', [], { encoding: 'utf8' });
  const files = filesUnder(harness.scratchRoot);
  const leaks = files.filter((file) => {
    const text = readFileSync(file).toString('latin1');
    return text.includes(SYNTHETIC_CREDENTIAL) || text.includes(PROMPT_MARKER);
  });
  return {
    hostHasCredential: Object.values(process.env).some((value) => value === SYNTHETIC_CREDENTIAL),
    childHasCredential: child.includes(SYNTHETIC_CREDENTIAL),
    scratchFiles: files.length,
    scratchLeaks: leaks,
  };
}

type TQualificationInterrupt =
  | { readonly kind: 'ignore' }
  | {
      readonly kind: 'hold-terminal';
      readonly gate: (result: unknown) => Promise<readonly unknown[]>;
    };

function createSession(
  sessionId: string,
  deny: readonly string[] = [],
  onAct: (value: number) => void = () => undefined,
  persistence?: { store: NodeSessionStore; fresh: boolean },
  interruption?: TQualificationInterrupt,
) {
  const claim = persistence?.store.claim(
    sessionId,
    persistence.fresh ? { fresh: true } : undefined,
  );
  const hostEffects: { tool: string; value: number }[] = [];
  const observations: IObservation[] = [];
  // What the real executable did, as seen from the provider's side of the SDK.
  const spawnedPids: (number | undefined)[] = [];
  let nativeExits = 0;
  const nativeMessages: {
    type: string;
    subtype: string | undefined;
    parent: unknown;
    heartbeat: unknown;
    progress?: Record<string, unknown>;
    at: number;
  }[] = [];
  const provider = new NativeRuntimeProvider(
    {
      name: 'native-runtime',
      credential: SYNTHETIC_CREDENTIAL,
      nativeRoot: NATIVE_ROOT,
      baseURL: harness.api.baseURL,
      network: 'loopback',
      scratchRoot: harness.scratchRoot,
      ...(persistence === undefined
        ? {}
        : {
            restartStorage: { userRoot: harness.root, sessions: harness.sessions },
            credentialReference: ['qualification'],
          }),
      onStderr: (text) => harness.stderr.push(text),
    },
    {
      ...(interruption === undefined
        ? {}
        : interruption.kind === 'ignore'
          ? { interruptGraceMs: 40, lateInterruptGraceMs: 0 }
          : {
              interruptGraceMs: INITIAL_INTERRUPT_GRACE_MS,
              lateInterruptGraceMs: LATE_INTERRUPT_GRACE_MS,
            }),
      createLauncher: (launch) => {
        const launcher = createNativeLauncher(launch);
        return (options) => {
          const child = launcher(options);
          spawnedPids.push((child as { pid?: number }).pid);
          child.once('exit', () => {
            nativeExits++;
          });
          return child;
        };
      },
      loadRuntime: async (name, root) => {
        const runtime = await loadNativeRuntime(name, root);
        return {
          ...runtime,
          query: (params) => {
            const query = runtime.query(params);
            return {
              interrupt: () =>
                interruption?.kind === 'ignore'
                  ? new Promise<never>(() => undefined)
                  : query.interrupt(),
              close: () => query.close(),
              [Symbol.asyncIterator]: async function* () {
                for await (const message of query) {
                  const entry = message as {
                    type?: string;
                    subtype?: string;
                    terminal_reason?: unknown;
                    parent_tool_use_id?: unknown;
                    heartbeat?: unknown;
                  };
                  nativeMessages.push({
                    type: String(entry.type),
                    subtype: entry.subtype,
                    parent: entry.parent_tool_use_id,
                    heartbeat: entry.heartbeat,
                    ...(entry.type === 'tool_progress' && {
                      progress: Object.fromEntries(
                        Object.entries(entry).filter(
                          ([key]) => !['uuid', 'session_id'].includes(key),
                        ),
                      ),
                    }),
                    at: Date.now(),
                  });
                  if (
                    interruption?.kind === 'hold-terminal' &&
                    entry.type === 'result' &&
                    entry.terminal_reason === 'aborted_streaming'
                  ) {
                    for (const frame of await interruption.gate(message)) yield frame;
                  } else yield message;
                }
              },
            };
          },
        };
      },
    },
  );
  const timeline: string[] = [];
  const startedAt: number[] = [];
  let active = 0;
  let maxActive = 0;
  // Declares provenance as every MCP tool does, so the host commits its results with an
  // attribution part and the next turn of the conversation follows such a result.
  const actProvenance = { sourceId: 'qualification', component: 'act', origin: 'host' };
  const act = new FunctionTool(
    {
      name: 'act',
      description: 'Record a numbered qualification action',
      parameters: {
        type: 'object',
        properties: { value: { type: 'number' } },
        required: ['value'],
      },
    },
    async (parameters) => {
      const value = Number(parameters.value);
      active += 1;
      maxActive = Math.max(maxActive, active);
      timeline.push(`start:${value}`);
      startedAt.push(Date.now());
      onAct(value);
      observations.push(observe());
      await new Promise((resolve) => setTimeout(resolve, 150));
      hostEffects.push({ tool: 'act', value });
      timeline.push(`end:${value}`);
      active -= 1;
      return `effect:${value}`;
    },
  );
  Object.assign(act, { provenance: actProvenance });
  const fail = new FunctionTool(
    {
      name: 'fail',
      description: 'An action that always fails on the host',
      parameters: { type: 'object', properties: { value: { type: 'number' } } },
    },
    async (parameters) => {
      hostEffects.push({ tool: 'fail', value: Number(parameters.value) });
      throw new Error('the host action failed');
    },
  );
  const blocked = new FunctionTool(
    {
      name: 'blocked',
      description: 'An action the host never permits',
      parameters: { type: 'object', properties: { value: { type: 'number' } } },
    },
    async (parameters) => {
      hostEffects.push({ tool: 'blocked', value: Number(parameters.value) });
      return 'blocked effect';
    },
  );
  // Stands for a call the host holds for a long time, such as one waiting for the person's approval.
  const slow = new FunctionTool(
    {
      name: 'slow',
      description: 'An action the host takes a long time to settle',
      parameters: { type: 'object', properties: { value: { type: 'number' } } },
    },
    async (parameters) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_CALL_MS));
      hostEffects.push({ tool: 'slow', value: Number(parameters.value) });
      return 'slow effect';
    },
  );
  const session = new Session({
    cwd: harness.root,
    sessionId,
    model: 'simulated-model',
    provider,
    systemMessage: 'You are the qualification host.',
    autoCompactThreshold: false,
    hookTypeExecutors: [],
    terminal: {
      write: () => undefined,
      writeLine: () => undefined,
      writeMarkdown: () => undefined,
      writeError: () => undefined,
      prompt: async () => '',
      select: async () => 0,
      spinner: () => ({ stop: () => undefined, update: () => undefined }),
    },
    tools: [act, fail, blocked, slow],
    permissions: {
      allow: ['act', 'fail', 'blocked', 'slow'].filter((name) => !deny.includes(name)),
      deny: [...deny],
      ask: [],
    },
    // The second call of a frame waits for the first; the rest of the frame runs in parallel.
    // A conversation that continues on its live process needs a committed store behind it.
    checkpointHistory: () => {
      if (persistence === undefined || claim === undefined) return;
      const now = new Date().toISOString();
      persistence.store.save(
        { ...session.getConversationSnapshot(), createdAt: now, updatedAt: now },
        { claim },
      );
    },
    toolExecutionPolicy: (calls) => ({
      mode: 'parallel',
      maxConcurrency: 2,
      scheduling: new Map(
        calls.map((call, index) => [
          call.id,
          { resources: [], ...(index === 1 && { dependsOn: [calls[0]!.id] }) },
        ]),
      ),
    }),
  });
  const journal = new NodeExecutionJournalStore(harness.sessions, { sealing: 'plain' }).forSession(
    sessionId,
  );
  if (claim?.outcome.status === 'valid') {
    const { id, cwd, messages, pendingExecution } = claim.outcome.record;
    session.restoreConversation({ id, cwd, messages, pendingExecution });
  }
  return {
    claim,
    session,
    journal,
    hostEffects,
    observations,
    timeline,
    startedAt,
    spawnedPids,
    nativeExits: () => nativeExits,
    nativeMessages,
    maxActive: () => maxActive,
  };
}

describe.skipIf(!supported)('native runtime loopback qualification', () => {
  beforeAll(async () => {
    if (NATIVE_ROOT === undefined || NATIVE_ROOT.length === 0)
      throw new Error(`Set NATIVE_RUNTIME_ROOT to a root created with \`${INSTALL_COMMAND}\`.`);
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-qualification-')));
    const scratchRoot = join(root, 'scratch');
    const sessions = join(root, 'sessions');
    for (const directory of [scratchRoot, sessions])
      execFileSync('/bin/mkdir', ['-m', '700', directory]);
    harness = { root, scratchRoot, sessions, api: await startSimulatedModelApi(), stderr: [] };
  });

  afterAll(async () => {
    await harness?.api.close();
    if (harness) rmSync(harness.root, { recursive: true, force: true });
  });

  it('loads the SDK from the install root and verifies the pinned executable', async () => {
    const { executable, root } = await loadNativeRuntime('native-runtime', NATIVE_ROOT);
    expect(root).toBe(realpathSync(NATIVE_ROOT!));
    expect(executable.path.startsWith(`${root}/node_modules/`)).toBe(true);
    expect(executable.version).toBe(PINNED_NATIVE_RUNTIME.executableVersion);
    expect(executable.sha256).toBe(PINNED_NATIVE_RUNTIME.checksums[executable.platform]);
  });

  it('can start a fresh process with only an explicitly retained private transcript prefix', async () => {
    const runtime = await loadNativeRuntime('native-runtime', NATIVE_ROOT);
    const scratch = mkdtempSync(join(harness.root, 'resume-'));
    for (const directory of ['home', 'config', 'tmp'])
      execFileSync('/bin/mkdir', ['-m', '700', join(scratch, directory)]);
    const sessionId = randomUUID();
    const committed = 'Remember that the retained fruit is an apple.';
    const unacknowledged = 'The discarded fruit is a banana.';
    const next = 'Which earlier fruit did I ask you to remember?';
    const discardedPromptId = randomUUID();

    async function runPrompt(
      transcript: TNativeTranscriptOptions,
      content: string,
      uuid = randomUUID(),
    ): Promise<string> {
      const abort = new AbortController();
      const endInput = Promise.withResolvers<void>();
      const exited = Promise.withResolvers<void>();
      const destination = new URL(harness.api.baseURL);
      const launch = createNativeLauncher({
        provider: 'native-runtime',
        scratch,
        executable: runtime.executable,
        network: 'loopback',
        credential: SYNTHETIC_CREDENTIAL,
        terminate: abort.signal,
      });
      async function* input(): AsyncGenerator<INativeUserMessage> {
        yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid };
        await endInput.promise;
      }
      let launched = false;
      const query = runtime.query({
        prompt: input(),
        options: {
          ...transcript,
          cwd: scratch,
          abortController: abort,
          model: 'simulated-model',
          systemPrompt: 'You are the qualification host.',
          tools: [],
          agents: {},
          skills: [],
          plugins: [],
          settingSources: [],
          settings: { enabledPlugins: {} },
          strictMcpConfig: true,
          mcpServers: {},
          mcpServersDelivery: 'initialize',
          permissionMode: 'default',
          canUseTool: async () => ({
            behavior: 'deny',
            message: 'No tools are available.',
            interrupt: true,
          }),
          hooks: { PreToolUse: [] },
          enableFileCheckpointing: false,
          includePartialMessages: true,
          pathToClaudeCodeExecutable: runtime.executable.path,
          spawnClaudeCodeProcess: (options) => {
            const process = launch(options);
            process.once('exit', () => exited.resolve());
            launched = true;
            return process;
          },
          env: nativeEnvironment({ scratch, destination }),
        },
      });
      let assistantId: string | undefined;
      try {
        for await (const item of query) {
          if (item === null || typeof item !== 'object' || !('type' in item)) continue;
          if (item.type === 'assistant' && 'uuid' in item && typeof item.uuid === 'string')
            assistantId = item.uuid;
          if (item.type !== 'result') continue;
          expect(item).toMatchObject({ subtype: 'success' });
          if (assistantId === undefined)
            throw new Error('The native transcript has no assistant head');
          return assistantId;
        }
        throw new Error('The native process ended without a result');
      } finally {
        endInput.resolve();
        query.close();
        if (launched) await exited.promise;
      }
    }

    try {
      const committedHead = await runPrompt({ persistSession: true, sessionId }, committed);
      await runPrompt(
        { persistSession: true, resume: sessionId },
        unacknowledged,
        discardedPromptId,
      );
      await runPrompt(
        {
          persistSession: true,
          resume: sessionId,
          forkSession: true,
          resumeSessionAt: committedHead,
          resumeDropsTurn: discardedPromptId,
        },
        next,
      );
      const request = harness.api.requests.findLast(({ body }) =>
        JSON.stringify(body.messages)?.includes(next),
      );
      const history = JSON.stringify(request?.body.messages);
      expect(history).toContain(committed);
      expect(history).not.toContain(unacknowledged);
      expect(
        filesUnder(scratch).some((file) => readFileSync(file).includes(SYNTHETIC_CREDENTIAL)),
      ).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('restores an acknowledged host tool result on a new native process without performing it again', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((request, index) => {
      if (index === first)
        return {
          blocks: [
            {
              type: 'tool_use',
              id: 'toolu_durable_effect',
              name: 'mcp__host__act',
              input: { value: 7 },
            },
          ],
        };
      const observed = toolResultsOf(request).get('toolu_durable_effect')?.text;
      return {
        blocks: [
          {
            type: 'text',
            text: observed === 'effect:7' ? 'Receipt preserved.' : 'Receipt missing.',
          },
        ],
      };
    });
    const sessionId = 'qualification-managed-restart';
    const store = new NodeSessionStore(harness.sessions, { sealing: 'plain' });
    const original = createSession(sessionId, [], undefined, { store, fresh: true });
    const assertWriter = (process: typeof original) => (id: string) => {
      expect(id).toBe(sessionId);
      expect(process.claim?.holdsWriter?.()).toBe(true);
    };
    try {
      await expect(
        runJournaledTurn(original.session, original.journal, 'Record the value once.', {
          assertManagedRestartWriter: assertWriter(original),
        }),
      ).resolves.toBe('Receipt preserved.');
      const execution = original.session.getConversationSnapshot().messages.at(-1)
        ?.metadata?.executionId;
      expect(typeof execution).toBe('string');
      const seal = await original.journal.sealOf(execution as string);
      expect(seal?.managedCheckpoint?.position.nativeTranscriptDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(original.hostEffects).toEqual([{ tool: 'act', value: 7 }]);
    } finally {
      await original.session.shutdown();
      original.claim?.release();
    }

    const restored = createSession(sessionId, [], undefined, { store, fresh: false });
    try {
      await expect(
        runJournaledTurn(restored.session, restored.journal, 'Recall the result only.', {
          assertManagedRestartWriter: assertWriter(restored),
        }),
      ).resolves.toBe('Receipt preserved.');
      expect(restored.hostEffects).toEqual([]);
      expect(original.spawnedPids).toHaveLength(1);
      expect(restored.spawnedPids).toHaveLength(1);
      expect(harness.api.modelLoop.slice(first)).toHaveLength(3);
      expect(
        (await journalRecords(sessionId)).filter((record) => record.kind === 'tool-effect-start'),
      ).toHaveLength(1);
      expect(
        filesUnder(join(harness.sessions, 'journals', sessionId)).some((file) =>
          readFileSync(file).includes(SYNTHETIC_CREDENTIAL),
        ),
      ).toBe(false);
    } finally {
      await restored.session.shutdown();
      restored.claim?.release();
    }
    store.delete(sessionId);
    expect(existsSync(join(harness.sessions, 'journals', sessionId))).toBe(false);
  });

  it('keeps a timed-out cancellation from reusing the previously advertised native position', async () => {
    const first = harness.api.modelLoop.length;
    const slowReply = Array.from({ length: 30 }, () => 'waiting').join(' ');
    harness.api.setScenario((_request, index) =>
      index === first
        ? { blocks: [{ type: 'text', text: 'Saved before cancellation.' }] }
        : { blocks: [{ type: 'text', text: slowReply, wordDelayMs: 200 }] },
    );
    const sessionId = 'qualification-restart-cancel';
    const store = new NodeSessionStore(harness.sessions, { sealing: 'plain' });
    const original = createSession(
      sessionId,
      [],
      undefined,
      { store, fresh: true },
      { kind: 'ignore' },
    );
    const assertManagedRestartWriter = () => expect(original.claim?.holdsWriter?.()).toBe(true);
    try {
      await runJournaledTurn(original.session, original.journal, 'Save one turn.', {
        assertManagedRestartWriter,
      });
      const executionId = original.session.getConversationSnapshot().messages.at(-1)?.metadata
        ?.executionId as string;
      expect(original.journal.managedRestart?.checkpointOf(executionId)).toBeDefined();

      const cancelled = runJournaledTurn(original.session, original.journal, 'Write slowly.', {
        assertManagedRestartWriter,
      }).then(
        () => 'completed',
        (error: unknown) => String(error),
      );
      await expect.poll(() => harness.api.modelLoop.length).toBe(first + 2);
      original.session.abort();
      expect(await cancelled).toMatch(/cancel|abort/u);
      expect(original.journal.managedRestart?.checkpointOf(executionId)).toBeUndefined();
    } finally {
      await original.session.shutdown();
      original.claim?.release();
    }

    const restored = createSession(sessionId, [], undefined, { store, fresh: false });
    try {
      await expect(
        runJournaledTurn(restored.session, restored.journal, 'Do not replay.', {
          assertManagedRestartWriter: () => expect(restored.claim?.holdsWriter?.()).toBe(true),
        }),
      ).rejects.toMatchObject({ code: 'EXECUTION_RECOVERY_REQUIRED' });
      expect(restored.spawnedPids).toHaveLength(0);
      expect(harness.api.modelLoop.slice(first)).toHaveLength(2);
    } finally {
      await restored.session.shutdown();
      restored.claim?.release();
    }
  });

  it('records cache reads and writes from an executable model request in Session history', async () => {
    harness.api.setScenario(() => ({
      blocks: [{ type: 'text', text: 'Usage recorded.' }],
      cacheUsage: { readTokens: 14, writeTokens: 3 },
    }));
    const { session, journal } = createSession('qualification-cache-usage');
    try {
      await expect(
        session.runRecoverable(`Reply with the usage fixture. ${PROMPT_MARKER}`, {
          executionJournal: journal,
        }),
      ).resolves.toEqual({ status: 'completed', response: 'Usage recorded.' });
      expect(session.getHistory().at(-1)?.metadata?.usage).toEqual({
        promptTokens: 29,
        completionTokens: 20,
        totalTokens: 49,
        cacheReadTokens: 14,
        cacheWriteTokens: 3,
      });
    } finally {
      await session.shutdown();
    }
  });

  it('confines a program to its scratch directory, itself, loopback and safe services', () => {
    const home = realpathSync(homedir());
    const temporary = realpathSync(tmpdir());
    // The probe runs inside the user's temporary directory, beside other turns' scratch directories.
    expect(harness.root.startsWith(`${temporary}/`)).toBe(true);
    writeFileSync(join(harness.root, 'neighbour.txt'), 'another turn');
    const scratch = mkdtempSync(join(harness.root, 'probe-'));
    writeFileSync(join(scratch, 'inside.txt'), 'inside');
    const ownManifest = fileURLToPath(new URL('../../package.json', import.meta.url));
    expect(realpathSync(ownManifest).startsWith(`${home}/`)).toBe(true);
    const profile = (executable: string) =>
      sandboxProfile({ executable, scratch, home, temporary, network: 'loopback' });
    const run = (executable: string, args: string[]) =>
      spawnSync('/usr/bin/sandbox-exec', ['-p', profile(executable), executable, ...args], {
        encoding: 'utf8',
        timeout: 10_000,
      });
    expect(run('/bin/cat', [join(scratch, 'inside.txt')]).stdout).toBe('inside');
    expect(run('/bin/cat', [ownManifest]).status).not.toBe(0);
    // Another turn's files in the same temporary directory are not readable.
    expect(run('/bin/cat', [join(harness.root, 'neighbour.txt')]).status).not.toBe(0);
    expect(run('/usr/bin/touch', [join(harness.root, 'outside.txt')]).status).not.toBe(0);
    expect(() => statSync(join(harness.root, 'outside.txt'))).toThrow();
    // Only the named executable may start: a different program is refused at launch.
    expect(run('/bin/cat', []).status).toBe(0);
    const other = spawnSync(
      '/usr/bin/sandbox-exec',
      ['-p', profile('/bin/cat'), '/bin/echo', 'started'],
      { encoding: 'utf8', timeout: 10_000 },
    );
    expect(other.stdout).not.toContain('started');
    const port = new URL(harness.api.baseURL).port;
    expect(run('/usr/bin/nc', ['-z', '-w', '2', '127.0.0.1', port]).status).toBe(0);
    // A documentation-only address: refused by the sandbox before any packet leaves.
    expect(run('/usr/bin/nc', ['-z', '-w', '2', '192.0.2.1', '443']).status).not.toBe(0);
    // The copy buffer and the program launcher are unreachable. What the user copied is never read:
    // the pasteboard probe discards its output and checks only whether the service answered.
    const quiet: SpawnSyncOptions = { stdio: 'ignore', timeout: 10_000 };
    expect(spawnSync('/usr/bin/pbpaste', [], quiet).status).toBe(0);
    expect(
      spawnSync(
        '/usr/bin/sandbox-exec',
        ['-p', profile('/usr/bin/pbpaste'), '/usr/bin/pbpaste'],
        quiet,
      ).status,
    ).not.toBe(0);
    const runningApplications = (args: string[]) =>
      spawnSync(args[0]!, args.slice(1), { encoding: 'utf8', timeout: 10_000 }).stdout.length;
    expect(runningApplications(['/usr/bin/lsappinfo', 'list'])).toBeGreaterThan(0);
    expect(
      runningApplications([
        '/usr/bin/sandbox-exec',
        '-p',
        profile('/usr/bin/lsappinfo'),
        '/usr/bin/lsappinfo',
        'list',
      ]),
    ).toBe(0);
  });

  it('admits a parallel and a dependent frame through the host journal', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((request, index) => {
      const step = index - first;
      if (step === 0)
        return {
          blocks: [
            { type: 'text', text: 'Recording three values.' },
            { type: 'tool_use', id: 'toolu_frame1_a', name: 'mcp__host__act', input: { value: 1 } },
            { type: 'tool_use', id: 'toolu_frame1_b', name: 'mcp__host__act', input: { value: 2 } },
            { type: 'tool_use', id: 'toolu_frame1_c', name: 'mcp__host__act', input: { value: 3 } },
          ],
        };
      if (step === 1) {
        const results = toolResultsOf(request);
        const sum = ['toolu_frame1_a', 'toolu_frame1_b', 'toolu_frame1_c']
          .map((id) => Number(results.get(id)?.text.replace('effect:', '')))
          .reduce((left, right) => left + right, 0);
        return {
          blocks: [
            { type: 'tool_use', id: 'toolu_frame2', name: 'mcp__host__act', input: { value: sum } },
          ],
        };
      }
      return { blocks: [{ type: 'text', text: 'All four values are recorded.' }] };
    });
    const sessionId = 'qualification-parallel';
    const { session, journal, hostEffects, observations, timeline, startedAt, maxActive } =
      createSession(sessionId);
    try {
      const result = await session.runRecoverable(`Record values. ${PROMPT_MARKER}`, {
        executionJournal: journal,
      });
      expect(result).toEqual({ status: 'completed', response: 'All four values are recorded.' });
    } finally {
      await session.shutdown();
    }
    // Calls 1 and 3 ran together; call 2 waited for call 1; the next frame waited for all three.
    expect(hostEffects.map((effect) => effect.value).sort()).toEqual([1, 2, 3, 6]);
    expect(maxActive()).toBe(2);
    expect(timeline.indexOf('start:2')).toBeGreaterThan(timeline.indexOf('end:1'));
    expect(timeline.indexOf('start:3')).toBeLessThan(timeline.indexOf('end:1'));
    expect(timeline.indexOf('start:6')).toBeGreaterThan(
      Math.max(timeline.indexOf('end:2'), timeline.indexOf('end:3')),
    );

    const loop = harness.api.modelLoop.slice(first);
    expect(loop).toHaveLength(3);
    // The model streamed the frame's calls 250 ms apart; no effect began before the whole frame was known.
    expect(Math.min(...startedAt)).toBeGreaterThanOrEqual(loop[0]!.repliedAt!);
    for (const request of loop) {
      expect(request.authorization).toBe(`Bearer ${SYNTHETIC_CREDENTIAL}`);
      expect(request.apiKeyHeader).toBe(false);
      // The effective tool inventory the model sees: the host's tools and nothing else.
      expect((request.body.tools ?? []).map((tool) => tool.name).sort()).toEqual([
        'mcp__host__act',
        'mcp__host__blocked',
        'mcp__host__fail',
        'mcp__host__slow',
      ]);
    }
    const second = toolResultsOf(loop[1]!);
    for (const [id, value] of [
      ['toolu_frame1_a', 1],
      ['toolu_frame1_b', 2],
      ['toolu_frame1_c', 3],
    ] as const)
      expect(second.get(id)).toMatchObject({ text: `effect:${value}`, isError: false });
    expect(toolResultsOf(loop[2]!).get('toolu_frame2')).toMatchObject({
      text: 'effect:6',
      isError: false,
    });

    const records = await journalRecords(sessionId);
    expect(records.filter((record) => record.kind === 'managed-frame')).toHaveLength(2);
    expect(records.filter((record) => record.kind === 'tool-effect-start')).toHaveLength(4);
    expect(records.filter((record) => record.kind === 'tool-result')).toHaveLength(4);

    expect(observations).toHaveLength(4);
    for (const seen of observations) {
      expect(seen.hostHasCredential).toBe(false);
      expect(seen.childHasCredential).toBe(false);
      expect(seen.scratchFiles).toBeGreaterThan(0);
      expect(seen.scratchLeaks).toEqual([]);
    }
    expect(readdirSync(harness.scratchRoot)).toEqual([]);
  });

  it('continues a conversation on the process that started it', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((request, index) => {
      const step = index - first;
      if (step === 0)
        return {
          blocks: [
            { type: 'tool_use', id: 'toolu_turn1', name: 'mcp__host__act', input: { value: 5 } },
          ],
        };
      if (step === 1) return { blocks: [{ type: 'text', text: 'Recorded the first value.' }] };
      // The second turn answers from what the first turn left in the conversation.
      const recorded = toolResultsOf(request).get('toolu_turn1')?.text ?? 'nothing';
      return { blocks: [{ type: 'text', text: `The earlier action returned ${recorded}.` }] };
    });
    const sessionId = 'qualification-continuation';
    const { session, journal, hostEffects, spawnedPids, nativeMessages } = createSession(sessionId);
    let turnOneEnd = 0;
    try {
      expect(
        await session.runRecoverable(`Record a value. ${PROMPT_MARKER}`, {
          executionJournal: journal,
        }),
      ).toEqual({ status: 'completed', response: 'Recorded the first value.' });
      turnOneEnd = nativeMessages.length;
      // The idle process sends at most the lifecycle acknowledgement of the turn's result, then
      // stays quiet until the next turn's input.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const idle = nativeMessages.slice(turnOneEnd).map((entry) => entry.type);
      expect(idle.length).toBeLessThanOrEqual(1);
      expect(idle.every((type) => type === 'command_lifecycle')).toBe(true);
      expect(
        await session.runRecoverable('What did that action return?', {
          executionJournal: journal,
        }),
      ).toEqual({ status: 'completed', response: 'The earlier action returned effect:5.' });
      // The second turn followed a committed tool result that carries the host's attribution part.
      const committed = session.getHistory().find((message) => message.role === 'tool');
      expect(JSON.stringify(committed?.parts)).toContain('attribution only');
    } finally {
      await session.shutdown();
    }
    // Observed: the executable ends a turn with its result, says nothing else while idle, and opens
    // each later turn with a new `system/init`, which the turn verifies against the host's tools again.
    const inits = nativeMessages.filter(
      (entry) => entry.type === 'system' && entry.subtype === 'init',
    );
    expect(inits).toHaveLength(2);
    expect(nativeMessages[turnOneEnd - 1]).toMatchObject({ type: 'result' });
    // The next turn opens with its own lifecycle notices and then a new `system/init`.
    expect(
      nativeMessages.slice(turnOneEnd).find((entry) => entry.type !== 'command_lifecycle'),
    ).toMatchObject({ type: 'system', subtype: 'init' });
    expect(hostEffects).toEqual([{ tool: 'act', value: 5 }]);
    // One native process served both turns.
    expect(spawnedPids).toHaveLength(1);
    const loop = harness.api.modelLoop.slice(first);
    expect(loop).toHaveLength(3);
    // The second turn's request carries the earlier conversation: the first prompt, the call and its result.
    const carried = JSON.stringify(loop[2]!.body.messages);
    expect(carried).toContain(PROMPT_MARKER);
    expect(carried).toContain('toolu_turn1');
    expect(toolResultsOf(loop[2]!).get('toolu_turn1')).toMatchObject({
      text: 'effect:5',
      isError: false,
    });
    expect(carried).toContain('What did that action return?');
    const records = await journalRecords(sessionId);
    expect(records.filter((record) => record.kind === 'managed-frame')).toHaveLength(1);
    expect(records.filter((record) => record.kind === 'tool-result')).toHaveLength(1);
    expect(readdirSync(harness.scratchRoot)).toEqual([]);
  });

  it('keeps a turn whose host call takes long, while the executable reports progress', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((_request, index) =>
      index - first === 0
        ? {
            blocks: [
              { type: 'tool_use', id: 'toolu_slow', name: 'mcp__host__slow', input: { value: 1 } },
            ],
          }
        : { blocks: [{ type: 'text', text: 'The slow action finished.' }] },
    );
    const sessionId = 'qualification-slow';
    const { session, journal, hostEffects, nativeMessages } = createSession(sessionId);
    let outcome: unknown;
    try {
      outcome = await session
        .runRecoverable('Run the slow action.', { executionJournal: journal })
        .catch((error: unknown) => ({ failed: String(error) }));
    } finally {
      await session.shutdown();
    }
    expect(outcome).toEqual({ status: 'completed', response: 'The slow action finished.' });
    expect(hostEffects).toEqual([{ tool: 'slow', value: 1 }]);
    // Observed: while the call is held the executable reports liveness, naming the call as its parent.
    expect(nativeMessages).toContainEqual(
      expect.objectContaining({
        type: 'tool_progress',
        progress: expect.objectContaining({
          tool_use_id: 'toolu_slow-heartbeat-0',
          parent_tool_use_id: 'toolu_slow',
          heartbeat: true,
        }),
      }),
    );
  }, 150_000);

  it('delivers a failing host call as an error beside a succeeding sibling', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((_request, index) =>
      index - first === 0
        ? {
            blocks: [
              {
                type: 'tool_use',
                id: 'toolu_succeeds',
                name: 'mcp__host__act',
                input: { value: 7 },
              },
              { type: 'tool_use', id: 'toolu_fails', name: 'mcp__host__fail', input: { value: 8 } },
            ],
          }
        : { blocks: [{ type: 'text', text: 'One action failed.' }] },
    );
    const sessionId = 'qualification-failure';
    const { session, journal, hostEffects } = createSession(sessionId);
    try {
      const result = await session.runRecoverable('Try both actions.', {
        executionJournal: journal,
      });
      expect(result).toEqual({ status: 'completed', response: 'One action failed.' });
    } finally {
      await session.shutdown();
    }
    expect(hostEffects).toEqual([
      { tool: 'act', value: 7 },
      { tool: 'fail', value: 8 },
    ]);
    const results = toolResultsOf(harness.api.modelLoop[first + 1]!);
    expect(results.get('toolu_succeeds')).toMatchObject({ text: 'effect:7', isError: false });
    expect(results.get('toolu_fails')).toMatchObject({ isError: true });
    expect(results.get('toolu_fails')?.text).toContain('the host action failed');
    expect(
      (await journalRecords(sessionId)).filter((record) => record.kind === 'tool-result'),
    ).toHaveLength(2);
  });

  it('refuses a frame naming a tool the host did not offer before any effect', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((_request, index) =>
      index - first === 0
        ? {
            blocks: [
              {
                type: 'tool_use',
                id: 'toolu_offered',
                name: 'mcp__host__act',
                input: { value: 9 },
              },
              { type: 'tool_use', id: 'toolu_unoffered', name: 'Bash', input: { command: 'true' } },
            ],
          }
        : { blocks: [{ type: 'text', text: 'This answer must never be accepted.' }] },
    );
    const sessionId = 'qualification-unoffered';
    const { session, journal, hostEffects } = createSession(sessionId);
    try {
      await expect(
        session.runRecoverable('Use a tool you were not given.', { executionJournal: journal }),
      ).rejects.toThrow(/did not offer/u);
    } finally {
      await session.shutdown();
    }
    expect(hostEffects).toEqual([]);
    expect(
      (await journalRecords(sessionId)).filter((record) => record.kind === 'managed-frame'),
    ).toEqual([]);
    // The native runtime may have sent its own answer to the unknown call before it was stopped:
    // a model request, never a host effect.
    expect(harness.api.modelLoop.length - first).toBeLessThanOrEqual(2);
    expect(readdirSync(harness.scratchRoot)).toEqual([]);
  });

  it('refuses a call to a tool the host denied before any effect', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((request, index) => {
      // A denied tool is withheld from the model; the request must not offer it.
      expect((request.body.tools ?? []).map((tool) => tool.name)).not.toContain(
        'mcp__host__blocked',
      );
      return index - first === 0
        ? {
            blocks: [
              {
                type: 'tool_use',
                id: 'toolu_denied',
                name: 'mcp__host__blocked',
                input: { value: 1 },
              },
            ],
          }
        : { blocks: [{ type: 'text', text: 'This answer must never be accepted.' }] };
    });
    const sessionId = 'qualification-denied';
    const { session, journal, hostEffects } = createSession(sessionId, ['blocked']);
    try {
      await expect(
        session.runRecoverable('Use the denied tool.', { executionJournal: journal }),
      ).rejects.toThrow(/did not offer/u);
    } finally {
      await session.shutdown();
    }
    expect(hostEffects).toEqual([]);
    expect(
      (await journalRecords(sessionId)).filter((record) => record.kind === 'managed-frame'),
    ).toEqual([]);
  });

  it('keeps the conversation on its process after a cancel while the model writes', async () => {
    const first = harness.api.modelLoop.length;
    const story = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ');
    harness.api.setScenario((_request, index) =>
      index - first === 0
        ? { blocks: [{ type: 'text', text: story, wordDelayMs: 100 }] }
        : { blocks: [{ type: 'text', text: 'Continued after the cancel.' }] },
    );
    const sessionId = 'qualification-cancel-reply';
    const { session, journal, spawnedPids } = createSession(sessionId);
    let history: ReturnType<typeof session.getHistory> = [];
    try {
      const cancelled = session.runRecoverable('Write a long story.', {
        executionJournal: journal,
      });
      const outcome = cancelled.then(
        () => 'completed',
        (error: unknown) => String(error),
      );
      while (harness.api.modelLoop.length === first)
        await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => setTimeout(resolve, 800));
      session.abort();
      expect(await outcome).not.toBe('completed');
      expect(await session.runRecoverable('Go on.', { executionJournal: journal })).toEqual({
        status: 'completed',
        response: 'Continued after the cancel.',
      });
      history = session.getHistory();
    } finally {
      await session.shutdown();
    }
    // One process served the cancelled turn and the next one.
    expect(spawnedPids).toHaveLength(1);
    const loop = harness.api.modelLoop.slice(first);
    expect(loop).toHaveLength(2);
    // Observed: the executable keeps the cut-off reply and tells the model the person interrupted it.
    const carried = JSON.stringify(loop[1]!.body.messages);
    expect(carried).toContain('word0 word1');
    expect(carried).toContain('[Request interrupted by user]');
    expect(carried).toContain('Go on.');
    // The host keeps the same cut-off reply, marked interrupted.
    const cut = history.find(
      (message) => message.role === 'assistant' && message.state === 'interrupted',
    );
    expect(String(cut?.content)).toMatch(/^word0 word1/);
    expect(readdirSync(harness.scratchRoot)).toEqual([]);
  });

  it.each(['matching', 'wrong prompt', 'another request', 'withheld'] as const)(
    'waits beyond the initial grace for a cancellation result (%s)',
    async (witness) => {
      const first = harness.api.modelLoop.length;
      const story = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ');
      harness.api.setScenario((_request, index) => {
        if (index === first)
          return { blocks: [{ type: 'text', text: 'Saved before cancellation.' }] };
        if (index === first + 1)
          return { blocks: [{ type: 'text', text: story, wordDelayMs: 100 }] };
        return { blocks: [{ type: 'text', text: 'Continued after the late cancel.' }] };
      });

      const sessionId = `qualification-late-cancel-${witness.replace(' ', '-')}`;
      const store = new NodeSessionStore(harness.sessions, { sealing: 'plain' });
      const release = Promise.withResolvers<void>();
      let heldTerminal: unknown;
      const { session, journal, claim, spawnedPids, nativeExits, nativeMessages, hostEffects } =
        createSession(
          sessionId,
          [],
          undefined,
          { store, fresh: true },
          {
            kind: 'hold-terminal',
            gate: async (result) => {
              // Keep the genuine SDK terminal and its following frames behind the same gate.
              heldTerminal = result;
              await release.promise;
              if (witness === 'wrong prompt' && typeof result === 'object' && result !== null)
                return [{ ...result, user_message_uuid: randomUUID() }];
              if (witness === 'another request') {
                if (typeof result !== 'object' || result === null || !('session_id' in result))
                  throw new Error('Missing native session identity');
                return [
                  {
                    type: 'system',
                    subtype: 'status',
                    status: 'requesting',
                    session_id: result.session_id,
                    uuid: randomUUID(),
                    user_message_uuids: [randomUUID()],
                  },
                  result,
                ];
              }
              return [result];
            },
          },
        );
      const run = (prompt: string) =>
        runJournaledTurn(session, journal, prompt, {
          assertManagedRestartWriter: () => expect(claim?.holdsWriter?.()).toBe(true),
        });
      const latestExecution = (): string => {
        const executionId = session.getHistory().at(-1)?.metadata?.executionId;
        if (typeof executionId !== 'string') throw new Error('Missing execution identity');
        return executionId;
      };
      try {
        await expect(run('Save one turn.')).resolves.toBe('Saved before cancellation.');
        const initialExecution = latestExecution();
        const initialCheckpoint =
          journal.managedRestart?.checkpointOf(initialExecution)?.managedCheckpoint;
        if (initialCheckpoint === undefined) throw new Error('Missing initial native checkpoint');

        const beforeStream = nativeMessages.length;
        let finished = false;
        const outcome = run('Write a long story.')
          .catch((error: unknown) => error)
          .finally(() => {
            finished = true;
          });
        await expect
          .poll(
            () =>
              nativeMessages.slice(beforeStream).filter(({ type }) => type === 'stream_event')
                .length,
          )
          .toBeGreaterThanOrEqual(4);
        const cancelledAt = performance.now();
        session.abort();
        await expect
          .poll(() => heldTerminal)
          .toMatchObject({
            type: 'result',
            subtype: 'error_during_execution',
            is_error: true,
            terminal_reason: 'aborted_streaming',
            result_index: 1,
            user_message_uuid: expect.any(String),
            session_id: initialCheckpoint.position.nativeSessionId,
          });

        await delay(INITIAL_INTERRUPT_GRACE_MS * 2);
        expect(performance.now() - cancelledAt).toBeGreaterThan(INITIAL_INTERRUPT_GRACE_MS);
        expect(finished).toBe(false);
        expect(session.isRunning()).toBe(true);
        await expect(
          run('This prompt must not run while cancellation settles.'),
        ).rejects.toBeInstanceOf(SessionBusyError);
        expect(harness.api.modelLoop.slice(first)).toHaveLength(2);
        expect(hostEffects).toEqual([]);
        expect(journal.managedRestart?.checkpointOf(initialExecution)).toBeUndefined();

        if (witness !== 'withheld') release.resolve();
        await expect.poll(() => finished, { timeout: LATE_INTERRUPT_GRACE_MS + 2_000 }).toBe(true);
        const cancellation = await outcome;

        if (witness === 'matching') {
          expect(cancellation).toMatchObject({
            name: 'AbortError',
            message: 'Managed turn cancelled',
          });
          expect(session.getHistory()).toContainEqual(
            expect.objectContaining({
              role: 'assistant',
              state: 'interrupted',
              content: expect.stringMatching(/^word0 word1/u),
            }),
          );
          expect(session.getPendingExecution()).toBeUndefined();
          await expect(run('Go on.')).resolves.toBe('Continued after the late cancel.');
          const followup = harness.api.modelLoop.slice(first);
          expect(followup).toHaveLength(3);
          const carried = JSON.stringify(followup[2]?.body.messages);
          expect(carried).toContain('Saved before cancellation.');
          expect(carried).toContain('[Request interrupted by user]');
          const newCheckpoint =
            journal.managedRestart?.checkpointOf(latestExecution())?.managedCheckpoint;
          expect(newCheckpoint?.position.nativeSessionId).toBe(
            initialCheckpoint.position.nativeSessionId,
          );
          expect(nativeExits()).toBe(0);
        } else {
          expect(cancellation).toBeInstanceOf(Error);
          expect(cancellation).not.toMatchObject({ message: 'Managed turn cancelled' });
          if (witness === 'another request')
            expect(cancellation).toMatchObject({
              message: expect.stringContaining(
                'the native runtime reported another request while settling the cancellation',
              ),
            });
          await expect(run('Do not replay the cancelled turn.')).rejects.toMatchObject({
            code: 'EXECUTION_RECOVERY_REQUIRED',
          });
          expect(harness.api.modelLoop.slice(first)).toHaveLength(2);
          await expect.poll(nativeExits).toBe(1);
        }

        expect(spawnedPids).toHaveLength(1);
        expect(hostEffects).toEqual([]);
        expect(await journalRecords(sessionId)).toEqual([]);
        expect(await journal.unresolved()).toEqual([]);
      } finally {
        release.resolve();
        await session.shutdown();
        claim?.release();
        store.delete(sessionId);
      }
    },
  );

  it('keeps the conversation on its process after a cancel while a host call runs', async () => {
    const first = harness.api.modelLoop.length;
    harness.api.setScenario((_request, index) =>
      index - first === 0
        ? {
            blocks: [
              {
                type: 'tool_use',
                id: 'toolu_cancelled',
                name: 'mcp__host__act',
                input: { value: 9 },
              },
            ],
          }
        : { blocks: [{ type: 'text', text: 'Continued after the cancelled call.' }] },
    );
    const sessionId = 'qualification-cancel-call';
    const cancelling = createSession(sessionId, [], (value) => {
      if (value === 9) cancelling.session.abort();
    });
    const { session, journal, spawnedPids, hostEffects } = cancelling;
    try {
      await expect(
        session.runRecoverable('Record a value.', { executionJournal: journal }),
      ).rejects.toThrow();
      expect(await session.runRecoverable('Go on.', { executionJournal: journal })).toEqual({
        status: 'completed',
        response: 'Continued after the cancelled call.',
      });
    } finally {
      await session.shutdown();
    }
    expect(spawnedPids).toHaveLength(1);
    const loop = harness.api.modelLoop.slice(first);
    expect(loop).toHaveLength(2);
    // Observed: the executable answers the call it was waiting on as stopped, so the model checks
    // before repeating it; the host keeps what the call actually did.
    expect(toolResultsOf(loop[1]!).get('toolu_cancelled')).toMatchObject({ isError: true });
    expect(JSON.stringify(loop[1]!.body.messages)).toContain(
      '[Request interrupted by user for tool use]',
    );
    expect(hostEffects).toEqual([{ tool: 'act', value: 9 }]);
    expect(readdirSync(harness.scratchRoot)).toEqual([]);
  });

  it('stops a runaway model within one model request of the host abort', async () => {
    const frames = 3;
    const first = harness.api.modelLoop.length;
    // The model never stops calling the tool: every reply is one more frame.
    harness.api.setScenario((_request, index) => ({
      blocks: [
        {
          type: 'tool_use',
          id: `toolu_runaway_${index - first}`,
          name: 'mcp__host__act',
          input: { value: index - first },
        },
      ],
    }));
    let effects = 0;
    let requestsAtAbort: number | undefined;
    const runaway = createSession('qualification-runaway', [], () => {
      effects += 1;
      if (effects !== frames) return;
      requestsAtAbort = harness.api.modelLoop.length - first;
      runaway.session.abort();
    });
    try {
      await expect(
        runaway.session.runRecoverable('Keep recording values.', {
          executionJournal: runaway.journal,
        }),
      ).rejects.toThrow();
      // Past the native SDK's close grace, while a native process left running would still be
      // answering its refused calls itself and asking the model again.
      await new Promise((resolve) => setTimeout(resolve, 2500));
    } finally {
      await runaway.session.shutdown();
    }
    expect(requestsAtAbort).toBe(frames);
    expect(harness.api.modelLoop.length - first).toBeLessThanOrEqual(frames + 1);
    expect(readdirSync(harness.scratchRoot)).toEqual([]);
  });

  it('kept every model request on the simulated service', () => {
    expect(harness.api.requests.length).toBeGreaterThan(0);
    for (const request of harness.api.requests)
      expect(request.authorization ?? `Bearer ${SYNTHETIC_CREDENTIAL}`).toBe(
        `Bearer ${SYNTHETIC_CREDENTIAL}`,
      );
    // The variable name is configuration; it must never be set in the host process.
    expect(process.env[NATIVE_CREDENTIAL_VARIABLE]).toBeUndefined();
  });
});
