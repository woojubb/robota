/**
 * How long a subagent worker may take to report ready is the host's to say, once, for its whole process.
 * The command line builds one runner of such workers; it is asked for here with a limit of the host's own,
 * in every mode that is handed it, and one worker that never reports shows what the limit ends.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { TRANSPORT_ENVIRONMENT } from '@robota-sdk/agent-executor';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { createChildProcessSubagentRunnerFactory } from '@robota-sdk/agent-subagent-runner';
import {
  createDefaultTuiCliAdapter,
  createNodeKeybindingsSource,
} from '@robota-sdk/agent-ui-terminal';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { startCliCore } from '../cli-core.js';
import { deriveCliRuntimeContext } from '../product/runtime-context.js';
import { createProductSubagentRunnerFactory } from '../product/subagent-composition.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';
import { createThemeSurface } from '../startup/theme-surface.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { createTrustedWorkspaceProjectAccess } from './helpers/trusted-workspace-project-access.js';

import type { ISubagentJobHandle } from '@robota-sdk/agent-executor';
import type { IInProcessSubagentRunnerDeps } from '@robota-sdk/agent-framework';
import type { ICliRuntimeContext } from '../product/runtime-context.js';

// Every start of the command line adds listeners to this process, and this file starts it ten times.
process.setMaxListeners(process.getMaxListeners() + 20);

const LIMIT = 47_000;

/** What each mode was started with: the modes themselves do not run here. */
const started = vi.hoisted(() => ({ with: [] as unknown[] }));

vi.mock('@robota-sdk/agent-subagent-runner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-subagent-runner')>();
  return {
    ...actual,
    createChildProcessSubagentRunnerFactory: vi.fn(actual.createChildProcessSubagentRunnerFactory),
  };
});
vi.mock('../modes/print-mode.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modes/print-mode.js')>()),
  runPrintMode: async (...args: readonly unknown[]) => void started.with.push(...args),
}));
vi.mock('../modes/serve-mode.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modes/serve-mode.js')>()),
  runServeMode: async (options: { subagentRunnerFactory: unknown }) =>
    void started.with.push(options.subagentRunnerFactory),
}));
vi.mock('../modes/acp-mode.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modes/acp-mode.js')>()),
  runAcpMode: async (options: { sessionOptions: { subagentRunnerFactory: unknown } }) =>
    void started.with.push(options.sessionOptions.subagentRunnerFactory),
}));
vi.mock('../modes/mcp-serve-mode.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modes/mcp-serve-mode.js')>()),
  runMcpServeMode: async (_runtime: unknown, options: { subagentRunnerFactory: unknown }) =>
    void started.with.push(options.subagentRunnerFactory),
}));

let root: string;
let runtime: ICliRuntimeContext;
let worker: ISubagentJobHandle | undefined;

beforeEach(() => {
  vi.mocked(createChildProcessSubagentRunnerFactory).mockClear();
  started.with.length = 0;
  root = realpathSync(mkdtempSync(join(tmpdir(), 'subagent-ready-limit-')));
  mkdirSync(join(root, 'project'));
  runtime = createTestProductRuntime('test-product', {
    // A worker is only chosen for a provider it reaches the way this process does.
    ...Object.fromEntries(TRANSPORT_ENVIRONMENT.map((name) => [name, process.env[name]])),
    HOME: join(root, 'home'),
    SYNTHETIC_REF_KEY: 'synthetic-key',
  });
});
afterEach(async () => {
  await worker?.cancel();
  await worker?.released;
  worker = undefined;
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const runnerLimits = (): unknown[] =>
  vi
    .mocked(createChildProcessSubagentRunnerFactory)
    .mock.calls.map(([options]) => options.handshakeBudgetMs);

describe('the context of a host', () => {
  it('has no limit unless the host gives one, and keeps the ones it was given', () => {
    expect(resolveCliRuntimeContext({ productRuntime: runtime })).toBe(runtime);
    expect(runtime).not.toHaveProperty('subagentReadyTimeoutMs');

    const limited = resolveCliRuntimeContext({
      productRuntime: runtime,
      subagentReadyTimeoutMs: LIMIT,
    });
    expect(limited.subagentReadyTimeoutMs).toBe(LIMIT);
    expect(limited.brokerTimeoutMs).toBe(runtime.brokerTimeoutMs);
    expect(resolveCliRuntimeContext({ productRuntime: limited })).toBe(limited);
  });

  it('keeps it in a context derived from it', () => {
    const limited = resolveCliRuntimeContext({
      productRuntime: runtime,
      subagentReadyTimeoutMs: LIMIT,
    });
    const derived = deriveCliRuntimeContext(limited, { conversationMode: 'secure' });
    expect(derived.subagentReadyTimeoutMs).toBe(LIMIT);
    expect(derived.brokerTimeoutMs).toBe(runtime.brokerTimeoutMs);
  });
});

describe.each<[string, readonly string[]]>([
  ['the terminal', []],
  ['print', ['-p', 'hello']],
  ['--serve', ['--serve']],
  ['acp', ['acp']],
  ['mcp serve', ['mcp', 'serve']],
])('%s', (_mode, argv) => {
  it.each([{ limit: LIMIT }, { limit: undefined }])(
    'is handed the one runner of workers, with the limit of its host ($limit)',
    async ({ limit }) => {
      const settings = runtime.layout.userPaths.settings;
      mkdirSync(dirname(settings), { recursive: true });
      writeFileSync(
        settings,
        JSON.stringify({
          currentProvider: 'main',
          providers: {
            main: { type: 'openai', model: 'fixture-model', apiKey: '$ENV:SYNTHETIC_REF_KEY' },
          },
        }),
      );
      const project = join(root, 'project');
      const { argv: originalArgv, exitCode } = process;
      onTestFinished(() => {
        process.argv = originalArgv;
        process.exitCode = exitCode;
      });
      process.argv = ['node', 'test-product', ...argv];
      vi.spyOn(process, 'cwd').mockReturnValue(project);
      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`process.exit:${String(code ?? 0)}`);
      }) as never);
      vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

      const ended = await startCliCore(
        {
          productRuntime: runtime,
          projectAccess: await createTrustedWorkspaceProjectAccess(project, runtime),
          ...(limit === undefined ? {} : { subagentReadyTimeoutMs: limit }),
        },
        createTestFrameworkHost(),
        () => [],
        {
          createThemeSurface,
          createNodeKeybindingsSource,
          createDefaultTuiCliAdapter,
          renderApp: async (options: { subagentRunnerFactory: unknown }) =>
            void started.with.push(options.subagentRunnerFactory),
          renderSupervisedSessionView: vi.fn(),
          renderAttachedApp: vi.fn(),
          installTuiProcessGuards: vi.fn(),
          setLiveChannel: vi.fn(),
        } as never,
      ).then(
        () => 'returned',
        (error: Error) => error.message,
      );

      expect(['returned', 'process.exit:0'], stderr.mock.calls.join('')).toContain(ended);
      expect(runnerLimits()).toEqual([limit]);
      const [runner] = vi.mocked(createChildProcessSubagentRunnerFactory).mock.results;
      expect(started.with).toContain(runner!.value);
    },
  );
});

it('ends a worker that never reports ready at the limit of the host', async () => {
  // Node runs this and says nothing over the channel; it ends when its parent does.
  const silent = join(root, 'silent-entry.mjs');
  writeFileSync(silent, "process.on('disconnect', () => process.exit()); setInterval(() => {}, 60_000);\n");
  const originalArgv = process.argv;
  onTestFinished(() => {
    process.argv = originalArgv;
  });
  // A worker is this process's own entry started again.
  process.argv = [process.execPath, silent];
  const limited = resolveCliRuntimeContext({ productRuntime: runtime, subagentReadyTimeoutMs: 50 });
  const definition = { type: 'openai', destinationEnvironment: [], createProvider: () => ({}) as never };
  const connection = { name: 'openai', model: 'fixture-model', apiKey: 'synthetic-key', apiKeyEnv: 'SYNTHETIC_REF_KEY' };
  const runner = createProductSubagentRunnerFactory({
    productRuntime: limited,
    packContext: { cwd: join(root, 'project') },
    providerConfig: connection,
    providerDefinitions: [definition],
    reproduction: { callerSuppliedDefinitions: false, replayProvider: false },
    notice: () => undefined,
    persistTranscripts: false,
  })({
    host: createTestFrameworkHost(),
    config: { provider: connection, permissions: { allow: [], deny: [] } },
    context: { agentsMd: '', claudeMd: '' },
    tools: [],
    terminal: {} as never,
    provider: {} as never,
    customAgentRegistry: () => ({ name: 'tester', description: 'Test subagent', systemPrompt: 'Run.' }),
  } as unknown as IInProcessSubagentRunnerDeps);

  worker = runner.start({
    taskId: 'agent_1',
    request: {
      permissionPolicy: 'inherit-allowlist',
      agentType: 'tester',
      label: 'Tester',
      parentSessionId: 'session_parent',
      mode: 'background',
      depth: 1,
      cwd: join(root, 'project'),
      prompt: 'Report.',
    },
  });

  await expect(worker.result).rejects.toThrow('never signalled ready within 50ms');
  expect(worker.released).toBeDefined();
  await worker.released;
  worker = undefined;
});
