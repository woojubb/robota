import type { IProviderDefinition } from '@robota-sdk/agent-core';
import { describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createUserSessionStore } from '@robota-sdk/agent-framework/node';
import type { IInProcessSubagentRunnerDeps } from '@robota-sdk/agent-framework';
import type {
  ISubagentJobStart,
  ISubagentWorktreeAdapter,
  TBackgroundTaskRunnerEvent,
} from '@robota-sdk/agent-executor';
import {
  ChildProcessSubagentRunner,
  isSubagentWorkerChildMessage,
  isSubagentWorkerParentMessage,
} from '../index.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

/** Every child the runner spawns, so a test can ask whether one is still running. */
const spawned = vi.hoisted(() => ({ children: [] as import('node:child_process').ChildProcess[] }));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args);
      spawned.children.push(child);
      return child;
    },
  };
});

// The fixture stands in for the composition root's own entry — the runner now spawns
// `execPath args… --flag`, so a test worker is named the same way the real one is.
const FIXTURE_WORKER_ENTRY = {
  execPath: process.execPath,
  args: [fileURLToPath(new URL('./fixtures/subagent-worker-fixture.mjs', import.meta.url))],
  execArgv: [] as readonly string[],
};
const FORK_PERSISTENCE_WORKER_ENTRY = {
  execPath: process.execPath,
  args: [fileURLToPath(new URL('./fixtures/fork-persistence-worker-entry.mjs', import.meta.url))],
  execArgv: [] as readonly string[],
};
const TEST_TIMEOUT_MS = 20_000;
/** The parent's registry: the runner refuses a provider it has no definition for. */
const TEST_PROVIDER_DEFINITIONS: readonly IProviderDefinition[] = [
  { type: 'openai', destinationEnvironment: [], createProvider: () => ({}) as never },
];

// The direct-constructor path never enables worktree isolation (that wrapping lives in the factory),
// so a no-op adapter satisfies the now-required option without affecting behavior.
const STUB_WORKTREE_ADAPTER: ISubagentWorktreeAdapter = {
  prepare: () => {
    throw new Error('not used');
  },
  isClean: () => true,
  remove: () => {},
};

function createDeps(): IInProcessSubagentRunnerDeps {
  return {
    model: 'test-model',
    host: testHost,
    config: {
      defaultTrustLevel: 'moderate',
      currentProvider: 'openai',
      provider: {
        name: 'openai',
        model: 'test-model',
        apiKey: 'test-key',
        baseURL: 'http://localhost:1234/v1',
      },
      permissions: { allow: [], deny: [] },
      env: {},
    },
    context: { agentsMd: 'agents', projectNotesMd: 'claude' },
    tools: [],
    terminal: {
      write: () => {},
      writeLine: () => {},
      writeMarkdown: () => {},
      writeError: () => {},
      prompt: () => Promise.resolve(''),
      select: () => Promise.resolve(0),
      spinner: () => ({ stop: () => {}, update: () => {} }),
    },
    provider: {
      name: 'mock',
      chat: async () => ({
        role: 'assistant',
        content: 'unused',
        timestamp: new Date(),
      }),
    } as never,
    customAgentRegistry: () => ({
      name: 'tester',
      description: 'Test subagent',
      systemPrompt: 'Run test tasks.',
    }),
  };
}

function createJob(): ISubagentJobStart {
  return {
    taskId: 'agent_1',
    request: {
      permissionPolicy: 'inherit-allowlist' as const,
      agentType: 'tester',
      label: 'Tester',
      parentSessionId: 'session_1',
      mode: 'background',
      depth: 1,
      cwd: process.cwd(),
      prompt: 'do work',
    },
  };
}

function createJobWithEvents(events: TBackgroundTaskRunnerEvent[]): ISubagentJobStart {
  return {
    ...createJob(),
    emit: (event: TBackgroundTaskRunnerEvent) => events.push(event),
  };
}

describe('ChildProcessSubagentRunner', () => {
  it(
    'resolves with the child worker result and exposes the child pid',
    async () => {
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const result = await handle.result;

      expect(handle.pid).toBeGreaterThan(0);
      expect(result).toEqual({ taskId: 'agent_1', output: 'completed:agent_1' });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'persists a resumed fork turn into the copied record',
    async () => {
      const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-child-fork-')));
      const resumeSessionId = 'session_child-fork';
      const record = {
        id: resumeSessionId,
        name: 'parent (fork)',
        cwd,
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:00:00.000Z',
        messages: [
          {
            id: 'm-1',
            role: 'user' as const,
            content: 'Remember the child record.',
            timestamp: new Date('2026-08-01T00:00:00.000Z'),
            state: 'complete' as const,
          },
        ],
        systemPrompt: 'The copied parent prompt.',
      };
      // The parent's own store over the same records: it keeps the fork record and lends it.
      const parentStore = createUserSessionStore(join(cwd, 'sessions'), { sealing: 'plain' });
      parentStore.save(record, { handoff: true });

      try {
        const runner = new ChildProcessSubagentRunner(
          { ...createDeps(), resumeSessionStore: parentStore },
          {
            logSealing: 'plain',
            workerEntry: FORK_PERSISTENCE_WORKER_ENTRY,
            worktreeAdapter: STUB_WORKTREE_ADAPTER,
            providerDefinitions: TEST_PROVIDER_DEFINITIONS,
          },
        );
        const result = await runner.start({
          ...createJob(),
          request: {
            ...createJob().request,
            cwd,
            prompt: 'Continue the child record.',
            resumeSessionId,
          },
        }).result;
        // The lease ends once the child has exited and disconnected; the record is free again.
        await vi.waitFor(() => expect(parentStore.hasWriter(resumeSessionId)).toBe(false));

        expect(result.output).toBe('the child process answers');
        const loaded = parentStore.load(resumeSessionId);
        const messages =
          loaded.status === 'valid'
            ? loaded.record.messages.map((message) => String(message.content))
            : [];
        expect(messages).toContain('Continue the child record.');
        expect(messages).toContain('the child process answers');
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reports why a worker died instead of only its exit code',
    async () => {
      // This is the defect's own diagnosability. A dead worker presents as
      // `Subagent worker exited before result: exit code 1` because stderr was `'ignore'`, so the
      // real cause — `Cannot find module …` — went to a stream nothing read, and the failure had
      // to be bisected by hand. Pointing the entry at a module that does not exist reproduces
      // exactly that shape.
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: {
          execPath: process.execPath,
          args: [join(tmpdir(), 'agent-dist-006-no-such-worker.mjs')],
          execArgv: [],
        },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());

      await expect(handle.result).rejects.toThrow(/Cannot find module|MODULE_NOT_FOUND/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "keeps the END of a noisy child's stderr, not its beginning",
    async () => {
      // The tail is bounded, so which END it keeps is the whole question: a subagent worker is
      // routinely noisy (the CLI installs a `[agent]` stderr sink in it), and the cause of a death
      // is the LAST thing written, never the first. This child writes ~240 KB of noise before the
      // line that matters, so a tail that kept the head would hold only warmup.
      //
      // Review proposed deferring the read to `'close'` to beat a drain race. Measured, that is not
      // the mechanism — see the comment at the read site — so this pins the bound's direction
      // rather than a wait.
      const noisyWorker = join(
        realpathSync(mkdtempSync(join(tmpdir(), 'agent-dist-006-noisy-'))),
        'noisy.mjs',
      );
      writeFileSync(
        noisyWorker,
        [
          // `process.exit()` truncates pending pipe writes, so the fixture sets `exitCode` and lets
          // the process end naturally — otherwise the child never writes its last line and the test
          // measures the fixture rather than the runner.
          "process.stderr.write('warmup line\\n'.repeat(20000));",
          "process.stderr.write('FATAL: the cause is the LAST thing written\\n');",
          'process.exitCode = 1;',
        ].join('\n'),
        'utf8',
      );

      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: { execPath: process.execPath, args: [noisyWorker], execArgv: [] },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());

      await expect(handle.result).rejects.toThrow(/FATAL: the cause is the LAST thing written/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses an entry that never enters worker mode instead of waiting forever',
    async () => {
      // `startCli` is a public export and the SPEC advertises alternate embeddings, so an embedder
      // can wire `workerEntry` to an entry that does NOT dispatch worker mode. Self-fork then starts
      // a second copy of THEIR app with an IPC channel and no `ready`. `request.timeoutMs` is
      // optional, so without a handshake deadline the parent waits forever — a silent hang, where
      // the seam this replaced failed loudly.
      const silentEntry = join(
        realpathSync(mkdtempSync(join(tmpdir(), 'agent-dist-006-silent-'))),
        'silent.mjs',
      );
      writeFileSync(silentEntry, 'setTimeout(() => {}, 60_000);\n', 'utf8');

      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: { execPath: process.execPath, args: [silentEntry], execArgv: [] },
        // The production budget is 30s — longer than this file's own test timeout, so a test that
        // relied on it could only ever pass through the REQUEST timeout instead, leaving this
        // branch shipped untested. Injecting the budget is what makes the assertion reach it.
        handshakeBudgetMs: 300,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      // Deliberately NO `request.timeoutMs`: that is the other path, and it would mask this one.
      const handle = runner.start(createJob());

      await expect(handle.result).rejects.toThrow(/never signalled ready/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'forks the child into the job worktree, not the request cwd',
    async () => {
      // The worktree runner does not rewrite `request.cwd` to the worktree path; the worktree rides
      // on the job envelope — and this asserts the fork followed it. `request.cwd` stays at the parent
      // checkout on purpose: it is the value the child must NOT land in.
      const worktreePath = realpathSync(mkdtempSync(join(tmpdir(), 'subagent-worktree-')));
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'cwd' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start({
        ...createJob(),
        worktree: { path: worktreePath, branch: 'subagent/worktree-branch' },
      });
      const result = await handle.result;

      expect(result.output).toBe(worktreePath);
      expect(result.output).not.toBe(process.cwd());
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'propagates the child worker token usage into the subagent result',
    async () => {
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'usage' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const result = await handle.result;

      // The worker forwards sumHistoryUsage(...) over IPC; the runner must carry it onto the result
      // so the background-task tracker can attribute those tokens to this subagent's source.
      expect(result.usage).toEqual({ promptTokens: 300, completionTokens: 120, totalTokens: 420 });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'carries what the child spent, by model, across the process boundary onto the result',
    async () => {
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'spend' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const result = await runner.start(createJob()).result;

      expect(result.usage).toEqual({ promptTokens: 300, completionTokens: 120, totalTokens: 420 });
      expect(result.spendByModel).toEqual([
        expect.objectContaining({
          providerId: 'vendor',
          modelId: 'child-model',
          calls: 3,
          cost: { status: 'billed', amountMicroUsd: 900, unpriced: 1 },
        }),
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'emits text and tool progress messages from the child worker',
    async () => {
      const events: TBackgroundTaskRunnerEvent[] = [];
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'progress' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJobWithEvents(events));
      await handle.result;

      expect(events).toContainEqual({
        type: 'background_task_tool_start',
        toolName: 'Read',
        firstArg: 'file.ts',
      });
      expect(events).toContainEqual({ type: 'background_task_text_delta', delta: 'partial ' });
      expect(events).toContainEqual({
        type: 'background_task_tool_end',
        toolName: 'Read',
        success: true,
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'exposes a deterministic transcript path and reads transcript pages',
    async () => {
      const logsDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-subagent-logs-')));
      const transcriptDir = join(logsDir, 'session_1', 'subagents');
      mkdirSync(transcriptDir, { recursive: true });
      writeFileSync(join(transcriptDir, 'agent_1.jsonl'), 'line1\nline2\n', 'utf8');
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        logsDir,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const page = await handle.readLog?.({ offset: 0 });
      await handle.result;

      expect(handle.transcriptPath).toBe(join(transcriptDir, 'agent_1.jsonl'));
      expect(handle.logPath).toBe(join(transcriptDir, 'agent_1.jsonl'));
      expect(page?.lines).toEqual(['line1', 'line2']);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'forwards follow-up prompts through IPC',
    async () => {
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'wait' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      await handle.send?.('continue');
      const result = await handle.result;

      expect(result.output).toBe('sent:continue');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'rejects the result when the child worker acknowledges cancellation',
    async () => {
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'wait' },
        killGraceMs: 1_000,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      await handle.cancel('stop requested');

      await expect(handle.result).rejects.toThrow('stop requested');
    },
    TEST_TIMEOUT_MS,
  );
});

// A background agent's permission requests reach the person. Before this change
// `deps.permissionHandler` was never read here at all, so every one of the child's asks failed
// closed silently — these pin the forwarding, the fail-closed regression, and the cancellation path.
describe('ChildProcessSubagentRunner forwards a child permission request to the parent approver', () => {
  it(
    'an allow from the parent approver lets the tool proceed, and names this task as the requester',
    async () => {
      const requesters: unknown[] = [];
      const deps: IInProcessSubagentRunnerDeps = {
        ...createDeps(),
        permissionHandler: async (toolName, toolArgs, context) => {
          expect(toolName).toBe('Glob');
          expect(toolArgs).toEqual({ pattern: '**/*' });
          requesters.push(context?.requester);
          return true;
        },
      };
      const runner = new ChildProcessSubagentRunner(deps, {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'permission-request' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const result = await handle.result;

      expect(result.output).toBe('permission:r1:true');
      expect(requesters).toEqual([
        { kind: 'background-agent', label: 'tester', taskId: 'agent_1' },
      ]);
      expect(result.deniedToolCalls).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'a deny from the parent approver reaches the child, and the result records the denial',
    async () => {
      const deps: IInProcessSubagentRunnerDeps = {
        ...createDeps(),
        permissionHandler: async () => false,
      };
      const runner = new ChildProcessSubagentRunner(deps, {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'permission-request' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const result = await handle.result;

      expect(result.output).toBe('permission:r1:false');
      expect(result.deniedToolCalls).toEqual({
        total: 1,
        byReason: {
          'denied-by-person': 1,
          'no-approver': 0,
          'approver-error': 0,
          cancelled: 0,
        },
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'regression guard: with no approver attached the request is denied immediately, fail-closed',
    async () => {
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'permission-request' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const result = await handle.result;

      expect(result.output).toBe('permission:r1:false');
      expect(result.deniedToolCalls).toEqual({
        total: 1,
        byReason: {
          'denied-by-person': 0,
          'no-approver': 1,
          'approver-error': 0,
          cancelled: 0,
        },
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'cancelling the job while a request is pending denies it via the abort signal — never left hanging',
    async () => {
      let requestSeen: (() => void) | undefined;
      const seenPromise = new Promise<void>((resolve) => {
        requestSeen = resolve;
      });
      let capturedSignal: AbortSignal | undefined;
      const deps: IInProcessSubagentRunnerDeps = {
        ...createDeps(),
        permissionHandler: (_toolName, _toolArgs, context) => {
          capturedSignal = context?.signal;
          requestSeen?.();
          // Never resolves on its own — only settling via the abort signal proves cancellation
          // reaches the still-parked ask instead of leaving it hanging forever.
          return new Promise((resolve) => {
            context?.signal?.addEventListener('abort', () => resolve(false));
          });
        },
      };
      const runner = new ChildProcessSubagentRunner(deps, {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'permission-request-wait' },
        killGraceMs: 1_000,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      await seenPromise;
      expect(capturedSignal?.aborted).toBe(false);

      await handle.cancel('stop requested');

      await expect(handle.result).rejects.toThrow('stop requested');
      expect(capturedSignal?.aborted).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'an approver that throws denies the call rather than hanging it, and is counted separately (review item 2)',
    async () => {
      const deps: IInProcessSubagentRunnerDeps = {
        ...createDeps(),
        permissionHandler: async () => {
          throw new Error('approver is broken');
        },
      };
      const runner = new ChildProcessSubagentRunner(deps, {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'permission-request' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      const result = await handle.result;

      // The child still gets an answer — denied, not left waiting forever on a broken approver.
      expect(result.output).toBe('permission:r1:false');
      expect(result.deniedToolCalls).toEqual({
        total: 1,
        byReason: {
          'denied-by-person': 0,
          'no-approver': 0,
          'approver-error': 1,
          cancelled: 0,
        },
      });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'a request still pending when the child reports its result is counted before the result is built (review item 3)',
    async () => {
      let requestSeen: (() => void) | undefined;
      const seenPromise = new Promise<void>((resolve) => {
        requestSeen = resolve;
      });
      const deps: IInProcessSubagentRunnerDeps = {
        ...createDeps(),
        permissionHandler: (_toolName, _toolArgs, context) => {
          requestSeen?.();
          // Never resolves on its own: the only way this settles is the runner's OWN abort, fired
          // when the child's `result` arrives while this request is still outstanding — exactly the
          // race the result-controller must wait out before reading `deniedToolCalls`.
          return new Promise((resolve) => {
            context?.signal?.addEventListener('abort', () => resolve(false));
          });
        },
      };
      const runner = new ChildProcessSubagentRunner(deps, {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        env: { AGENT_FIXTURE_MODE: 'permission-request-then-result' },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
      });

      const handle = runner.start(createJob());
      await seenPromise;
      const result = await handle.result;

      expect(result.output).toBe('raced');
      // Denied because the TASK ended while this was still parked — never a person's own answer, and
      // never silently dropped from the count either.
      expect(result.deniedToolCalls).toEqual({
        total: 1,
        byReason: {
          'denied-by-person': 0,
          'no-approver': 0,
          'approver-error': 0,
          cancelled: 1,
        },
      });
    },
    TEST_TIMEOUT_MS,
  );
});

describe('subagent worker IPC guards', () => {
  it('accepts a well-formed start message and rejects malformed child messages', () => {
    expect(
      isSubagentWorkerParentMessage({
        type: 'start',
        payload: {
          taskId: 'agent_1',
          request: createJob().request,
          agentDefinition: {
            name: 'tester',
            description: 'Test subagent',
            systemPrompt: 'Run test tasks.',
          },
          parentConfig: createDeps().config,
          parentContext: createDeps().context,
          providerProfile: { type: 'openai', model: 'test-model', apiKey: 'test-key' },
          connectionCheck: { names: [], nonce: 'n', digest: 'd' },
        },
      }),
    ).toBe(true);
    expect(isSubagentWorkerChildMessage({ type: 'result' })).toBe(false);
  });
});

describe('ChildProcessSubagentRunner — injected built-in agents', () => {
  // An injected `builtInAgents` set REPLACES the module built-ins, and an empty array
  // remove them entirely. The in-process sibling honoured it; this runner read only
  // `customAgentRegistry`, so the composition root's choice reached one runner and not the other.
  // Every case here drives the real runner, because the defect was that a field on the shared deps
  // type was never read — an assertion on a helper would not have caught it either.
  const jobFor = (agentType: string): ISubagentJobStart => ({
    ...createJob(),
    request: { ...createJob().request, agentType },
  });

  const depsWithBuiltIns = (
    builtInAgents: IInProcessSubagentRunnerDeps['builtInAgents'],
  ): IInProcessSubagentRunnerDeps => ({
    ...createDeps(),
    customAgentRegistry: () => undefined,
    ...(builtInAgents === undefined ? {} : { builtInAgents }),
  });

  const startWith = (deps: IInProcessSubagentRunnerDeps, agentType: string) => {
    const runner = new ChildProcessSubagentRunner(deps, {
      logSealing: 'plain',
      workerEntry: FIXTURE_WORKER_ENTRY,
      worktreeAdapter: STUB_WORKTREE_ADAPTER,
      providerDefinitions: TEST_PROVIDER_DEFINITIONS,
    });
    return runner.start(jobFor(agentType));
  };

  it('an empty injected set removes the module built-ins', () => {
    expect(() => startWith(depsWithBuiltIns([]), 'general-purpose')).toThrow(
      /Unknown agent type: general-purpose/,
    );
  });

  it('an injected set REPLACES the module built-ins rather than extending them', () => {
    const injected = [
      {
        name: 'only-this-one',
        description: 'the sole agent this composition root offers',
        prompt: 'do the one thing',
      },
    ] as unknown as IInProcessSubagentRunnerDeps['builtInAgents'];

    expect(() => startWith(depsWithBuiltIns(injected), 'general-purpose')).toThrow(
      /Unknown agent type: general-purpose/,
    );
    expect(() => startWith(depsWithBuiltIns(injected), 'only-this-one')).not.toThrow();
  });

  it('resolves from the PARENT’s roster when nothing is injected', () => {
    // This used to fall back to `getBuiltInAgent` imported from `agent-framework`'s barrel — the
    // "compose from imported defaults instead of from the product" shape already closed on the
    // provider axis and on the tool axis. The parent already computes its roster
    // (`buildAgentRuntime` sets `agentDefinitions`), so the child reads THAT.
    const roster = [
      { name: 'general-purpose', description: 'the parent’s own', systemPrompt: 'do the thing' },
    ] as unknown as IInProcessSubagentRunnerDeps['agentDefinitions'];
    expect(() =>
      startWith({ ...depsWithBuiltIns(undefined), agentDefinitions: roster }, 'general-purpose'),
    ).not.toThrow();
  });

  it('fails CLOSED when neither an injection nor a roster names the type', () => {
    // The behaviour change, stated rather than absorbed: with no import to fall back on, a
    // composition root that offers nothing gets an error instead of a set it never chose. Silently
    // supplying the framework's built-ins is exactly what made the runner's surface differ from the
    // product's.
    expect(() => startWith(depsWithBuiltIns(undefined), 'general-purpose')).toThrow(
      /Unknown agent type: general-purpose/,
    );
  });
});

describe('ChildProcessSubagentRunner — what the parent PROJECTS onto the wire', () => {
  // Review of the change that added these two fields found them declared on the payload type and
  // read by the worker while NOTHING ever set them: every spawned child got `sessionTiers:
  // undefined` and no sandbox. The tests missed it because they exercised the worker's half —
  // `composition.createTools()` — and `createStartPayload` is the only production producer.
  //
  // Asserted on what the CHILD received, for the reason given one describe below: a
  // parent-side assertion on the builder would still pass if the value never reached `send`.
  const projectionSeenByChild = async (
    extra: Partial<IInProcessSubagentRunnerDeps>,
    runner = new ChildProcessSubagentRunner(
      { ...createDeps(), ...extra },
      {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
        env: { AGENT_FIXTURE_MODE: 'echo-projection' },
      },
    ),
  ): Promise<{
    sessionTiers: { includeGoalTool?: boolean } | null;
    sandboxProjection: { type: string; snapshotId: string } | null;
    parentSandboxSettings: Record<string, unknown> | null;
  }> => {
    const result = await runner.start(createJob()).result;
    return JSON.parse((result as { output: string }).output);
  };

  /** A sandbox whose only interesting property is that it can name a resumable reference. */
  const snapshottingSandbox = (snapshotId: string) =>
    ({
      snapshot: async () => snapshotId,
    }) as unknown as IInProcessSubagentRunnerDeps['sandboxClient'];

  it(
    'carries the parent’s session tiers, so the child assembles the same surface',
    async () => {
      const seen = await projectionSeenByChild({ sessionTiers: { includeGoalTool: true } });
      expect(seen.sessionTiers).toEqual({ includeGoalTool: true });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'carries `false` as a real answer, not as an absence',
    async () => {
      // `includeGoalTool: false` and "the parent said nothing" are different states, and a producer
      // that folded them together would make the tier unreadable in exactly the case a product
      // turns it OFF deliberately.
      const seen = await projectionSeenByChild({ sessionTiers: { includeGoalTool: false } });
      expect(seen.sessionTiers).toEqual({ includeGoalTool: false });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'projects the sandbox as (type, snapshotId) once BOTH halves are present',
    async () => {
      const seen = await projectionSeenByChild({
        sandboxClient: snapshottingSandbox('snap-42'),
        sandboxType: 'e2b',
      });
      expect(seen.sandboxProjection).toEqual({ type: 'e2b', snapshotId: 'snap-42' });
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    ['a client with no registered type', { sandboxClient: snapshottingSandbox('snap-42') }],
    ['a type with no client', { sandboxType: 'e2b' }],
    ['a client that cannot snapshot', { sandboxClient: {} as never, sandboxType: 'e2b' }],
  ])(
    'projects NOTHING for %s',
    async (_name, extra) => {
      // Half a projection is worse than none: a snapshot with no registered type is a reference
      // nothing opens, and a type with no snapshot rebuilds an EMPTY sandbox — a child that looks
      // sandboxed while sharing none of the parent's state.
      const seen = await projectionSeenByChild(extra as Partial<IInProcessSubagentRunnerDeps>);
      expect(seen.sandboxProjection).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'carries the parent’s sandbox settings as they stand at each spawn',
    async () => {
      // `/sandbox` changes the parent's live client between spawns; a value read once, or never
      // sent, leaves the child on the settings files the user just overrode.
      let live = { autoAllowBashIfSandboxed: true };
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
        env: { AGENT_FIXTURE_MODE: 'echo-projection' },
        parentSandboxSettings: () => live,
      });

      const first = await projectionSeenByChild({}, runner);
      live = { autoAllowBashIfSandboxed: false };
      const second = await projectionSeenByChild({}, runner);

      expect(first.parentSandboxSettings).toEqual({ autoAllowBashIfSandboxed: true });
      expect(second.parentSandboxSettings).toEqual({ autoAllowBashIfSandboxed: false });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'forwards each later change to the running child, one made during startup included',
    async () => {
      let live: Record<string, unknown> = { autoAllowBashIfSandboxed: true };
      const listeners = new Set<(settings: Record<string, unknown>) => void>();
      const change = (settings: Record<string, unknown>): void => {
        live = settings;
        for (const listener of listeners) listener(settings);
      };
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
        env: { AGENT_FIXTURE_MODE: 'echo-sandbox-updates' },
        parentSandboxSettings: () => live,
        watchParentSandboxSettings: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      });

      const handle = runner.start(createJob());
      // Before the child has even been sent its start: a change here must not fall between the two.
      change({ autoAllowBashIfSandboxed: false });
      setTimeout(() => change({ autoAllowBashIfSandboxed: true, enabled: false }), 200);
      const result = await handle.result;

      expect(JSON.parse((result as { output: string }).output)).toEqual({
        payloadSettings: { autoAllowBashIfSandboxed: true },
        updates: [
          { autoAllowBashIfSandboxed: false },
          { autoAllowBashIfSandboxed: true, enabled: false },
        ],
      });
      // The child is gone, so nothing is left watching the parent's sandbox.
      await vi.waitFor(() => expect(listeners.size).toBe(0));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'stops watching the parent’s sandbox when the child never starts',
    async () => {
      const listeners = new Set<() => void>();
      const runner = new ChildProcessSubagentRunner(createDeps(), {
        logSealing: 'plain',
        workerEntry: { execPath: join(tmpdir(), 'agent-no-such-worker-binary'), args: [] },
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
        watchParentSandboxSettings: (listener) => {
          const entry = (): void => listener({});
          listeners.add(entry);
          return () => listeners.delete(entry);
        },
      });

      // A failed spawn emits `error` and never `exit`; the watch must end on it all the same.
      await runner.start(createJob()).result.catch(() => undefined);

      await vi.waitFor(() => expect(listeners.size).toBe(0));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'carries no sandbox settings when the parent has none to send',
    async () => {
      const seen = await projectionSeenByChild({});
      expect(seen.parentSandboxSettings).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'fails the job when the parent’s sandbox cannot produce a snapshot',
    async () => {
      // The alternative is a child that starts with no sandbox after the parent was asked for one,
      // which is the silent half-capability this whole item exists to prevent.
      const runner = new ChildProcessSubagentRunner(
        {
          ...createDeps(),
          sandboxClient: {
            snapshot: async () => {
              throw new Error('snapshot unavailable');
            },
          } as unknown as IInProcessSubagentRunnerDeps['sandboxClient'],
          sandboxType: 'e2b',
        },
        {
          logSealing: 'plain',
          workerEntry: FIXTURE_WORKER_ENTRY,
          worktreeAdapter: STUB_WORKTREE_ADAPTER,
          providerDefinitions: TEST_PROVIDER_DEFINITIONS,
        },
      );
      await expect(runner.start(createJob()).result).rejects.toThrow(/snapshot unavailable/);
    },
    TEST_TIMEOUT_MS,
  );
});

describe('ChildProcessSubagentRunner — a payload that cannot be built after the spawn', () => {
  // The child is spawned before its payload is built, and waits for a `start` that never comes; left
  // alone it would outlive the job until the parent itself exits.
  const exited = (child: import('node:child_process').ChildProcess | undefined): boolean =>
    child !== undefined && (child.exitCode !== null || child.signalCode !== null);
  const unsnapshottable = {
    snapshot: async () => {
      throw new Error('snapshot unavailable');
    },
  } as unknown as IInProcessSubagentRunnerDeps['sandboxClient'];

  it(
    'cancels the child before the job rejects',
    async () => {
      spawned.children.length = 0;
      const runner = new ChildProcessSubagentRunner(
        { ...createDeps(), sandboxClient: unsnapshottable, sandboxType: 'e2b' },
        {
          logSealing: 'plain',
          workerEntry: FIXTURE_WORKER_ENTRY,
          worktreeAdapter: STUB_WORKTREE_ADAPTER,
          providerDefinitions: TEST_PROVIDER_DEFINITIONS,
          killGraceMs: 200,
        },
      );

      await expect(runner.start(createJob()).result).rejects.toThrow(/snapshot unavailable/);
      expect(spawned.children).toHaveLength(1);
      expect(exited(spawned.children[0])).toBe(true);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'cancels the child when start itself throws for it',
    async () => {
      spawned.children.length = 0;
      const runner = new ChildProcessSubagentRunner(
        { ...createDeps(), customAgentRegistry: () => undefined },
        {
          logSealing: 'plain',
          workerEntry: FIXTURE_WORKER_ENTRY,
          worktreeAdapter: STUB_WORKTREE_ADAPTER,
          providerDefinitions: TEST_PROVIDER_DEFINITIONS,
          killGraceMs: 200,
        },
      );

      expect(() => runner.start(createJob())).toThrow(/Unknown agent type: tester/);
      expect(spawned.children).toHaveLength(1);
      await vi.waitFor(() => expect(exited(spawned.children[0])).toBe(true), { timeout: 10_000 });
    },
    TEST_TIMEOUT_MS,
  );
});

describe('ChildProcessSubagentRunner — credential on the wire', () => {
  // Config loading resolves a `$ENV:` reference into the secret itself, which is right for an
  // in-process provider and wrong for anything that SERIALIZES the config. Copying the resolved
  // `apiKey` here put plaintext into a structured-clone IPC message on EVERY configuration —
  // including the ones whose owner deliberately stored a reference. These assert on what the child
  // actually received, because a parent-side assertion would still pass if the value were
  // re-resolved just before `send`.
  const SECRET = 'sk-secret-that-must-not-cross';
  const VAR = 'TEST_PROVIDER_KEY';

  const runWith = async (
    provider: Partial<NonNullable<IInProcessSubagentRunnerDeps['config']['provider']>>,
  ): Promise<Record<string, unknown>> => {
    const base = createDeps();
    const runner = new ChildProcessSubagentRunner(
      { ...base, config: { ...base.config, provider: { ...base.config.provider!, ...provider } } },
      {
        logSealing: 'plain',
        workerEntry: FIXTURE_WORKER_ENTRY,
        worktreeAdapter: STUB_WORKTREE_ADAPTER,
        providerDefinitions: TEST_PROVIDER_DEFINITIONS,
        env: { AGENT_FIXTURE_MODE: 'echo-profile' },
      },
    );
    const result = await runner.start(createJob()).result;
    return JSON.parse((result as { output: string }).output) as Record<string, unknown>;
  };

  it(
    'sends the environment-variable REFERENCE, never the resolved secret',
    async () => {
      const profile = await runWith({ apiKey: SECRET, apiKeyEnv: VAR });

      expect(profile.apiKeyEnv).toBe(VAR);
      expect(profile.apiKey).toBeUndefined();
      expect(JSON.stringify(profile)).not.toContain(SECRET);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'still carries a literal when the profile genuinely holds one and no reference was recorded',
    async () => {
      const profile = await runWith({ apiKey: SECRET, apiKeyEnv: undefined });

      // The declared fallback: there is no reference to carry. `requireApiKeyFromEnv` is the
      // documented way to forbid this storage form.
      expect(profile.apiKey).toBe(SECRET);
      expect(profile.apiKeyEnv).toBeUndefined();
    },
    TEST_TIMEOUT_MS,
  );
});
