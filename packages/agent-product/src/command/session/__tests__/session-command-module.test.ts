import { describe, expect, it, vi } from 'vitest';
import { ArtifactLockedError } from '@robota-sdk/agent-core';
import type { IHistoryEntry } from '@robota-sdk/agent-core';
import type { ICommandHostContext, ICommandSessionRuntime } from '@robota-sdk/agent-framework';
import type { IUsageSource, TUsageCost } from '@robota-sdk/agent-interface/analytics';
import { InteractiveSession, SystemCommandExecutor } from '@robota-sdk/agent-framework';
import { formatUsageReport, summarizeUsageBySource } from '@robota-sdk/agent-session-analytics';
import { createSessionCommandModule } from '../session-command-module.js';
import {
  createTestCommandHost,
  createTestSessionRuntime,
  createTestFrameworkHost,
} from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

function createRuntime() {
  return createTestSessionRuntime({
    clearHistory: vi.fn(),
    compact: async () => undefined,
    getContextState: () => ({
      maxTokens: 100,
      usedTokens: 0,
      usedPercentage: 0,
      remainingPercentage: 100,
    }),
    getPermissionMode: () => 'default',
    setPermissionMode: () => undefined,
    getSessionId: () => 'session_1',
    getMessageCount: () => 5,
    getSessionAllowedTools: () => [],
    getAutoCompactThreshold: () => false,
    getFullHistory: () => [],
    getHistory: () => [],
  });
}

function createCommandContext() {
  const runtime = createRuntime();
  return createTestCommandHost({
    overrides: {
      getSession: () => runtime,
      getContextState: () => runtime.getContextState(),
      getAutoCompactThreshold: () => 0.835,
      compactContext: async () => undefined,
      getCwd: () => '/workspace',
      listEditCheckpoints: () => [],
      restoreEditCheckpoint: async () => {
        throw new Error('not used');
      },
      rollbackEditCheckpoint: async () => {
        throw new Error('not used');
      },
      getUsedMemoryReferences: () => [],
      recordMemoryEvent: () => undefined,
      listBackgroundTasks: () => [],
      readBackgroundTaskLog: async (taskId) => ({ taskId, lines: [] }),
      cancelBackgroundTask: async () => undefined,
      closeBackgroundTask: async () => undefined,
    },
  });
}

describe('createSessionCommandModule', () => {
  it('provides clear metadata and user-only executable command from one module owner', () => {
    const module = createSessionCommandModule();
    const command = module.systemCommands?.find((item) => item.name === 'clear');
    const entry = module.commandSources?.[0]?.getCommands().find((item) => item.name === 'clear');

    expect(module.name).toBe('agent-command-session');
    expect(entry).toEqual(
      expect.objectContaining({
        name: 'clear',
        description: 'Clear conversation history',
        source: 'session',
        modelInvocable: false,
      }),
    );
    expect(command).toEqual(
      expect.objectContaining({
        name: 'clear',
        lifecycle: 'inline',
        userInvocable: true,
        modelInvocable: false,
      }),
    );
  });

  it('provides rename metadata and user-only executable command from the same module owner', () => {
    const module = createSessionCommandModule();
    const command = module.systemCommands?.find((item) => item.name === 'rename');
    const entry = module.commandSources?.[0]?.getCommands().find((item) => item.name === 'rename');

    expect(module.commandSources?.[0]?.getCommands().map((item) => item.name)).toEqual([
      'clear',
      'abandon-execution',
      'rename',
      'cd',
      'resume',
      'cost',
      'validate-session',
    ]);
    expect(module.systemCommands?.map((item) => item.name)).toEqual([
      'clear',
      'abandon-execution',
      'rename',
      'cd',
      'resume',
      'cost',
      'validate-session',
    ]);
    expect(entry).toEqual(
      expect.objectContaining({
        name: 'rename',
        description: 'Rename the current session',
        source: 'session',
        modelInvocable: false,
      }),
    );
    expect(command).toEqual(
      expect.objectContaining({
        name: 'rename',
        lifecycle: 'inline',
        userInvocable: true,
        modelInvocable: false,
      }),
    );
    expect(entry?.argumentHint).toBe('<name>');
    expect(command?.argumentHint).toBe(entry?.argumentHint);
  });

  it('provides resume metadata and user-only executable command from the same module owner', () => {
    const module = createSessionCommandModule();
    const command = module.systemCommands?.find((item) => item.name === 'resume');
    const entry = module.commandSources?.[0]?.getCommands().find((item) => item.name === 'resume');

    expect(entry).toEqual(
      expect.objectContaining({
        name: 'resume',
        description: 'Resume a previous session',
        source: 'session',
        modelInvocable: false,
      }),
    );
    expect(command).toEqual(
      expect.objectContaining({
        name: 'resume',
        lifecycle: 'inline',
        userInvocable: true,
        modelInvocable: false,
      }),
    );
  });

  it('provides cost metadata and a model-invocable report from the same module owner', () => {
    const module = createSessionCommandModule();
    const command = module.systemCommands?.find((item) => item.name === 'cost');
    const entry = module.commandSources?.[0]?.getCommands().find((item) => item.name === 'cost');

    expect(entry).toEqual(
      expect.objectContaining({
        name: 'cost',
        description: expect.stringContaining('token usage'),
        source: 'session',
        modelInvocable: true,
      }),
    );
    expect(command).toEqual(
      expect.objectContaining({
        name: 'cost',
        lifecycle: 'inline',
        userInvocable: true,
        modelInvocable: true,
      }),
    );
    expect(entry?.argumentHint).toBeUndefined();
    expect(entry?.subcommands).toBeUndefined();
    expect(command?.subcommands).toBeUndefined();
  });

  it('provides validate-session metadata and user-only executable command from the same module owner', () => {
    const module = createSessionCommandModule();
    const command = module.systemCommands?.find((item) => item.name === 'validate-session');
    const entry = module.commandSources?.[0]
      ?.getCommands()
      .find((item) => item.name === 'validate-session');

    expect(entry).toEqual(
      expect.objectContaining({
        name: 'validate-session',
        description: 'Validate current session replay log',
        source: 'session',
        modelInvocable: false,
      }),
    );
    expect(command).toEqual(
      expect.objectContaining({
        name: 'validate-session',
        lifecycle: 'inline',
        userInvocable: true,
        modelInvocable: false,
      }),
    );
  });

  it('/abandon-execution is described for the model and deliberately never model-invocable', () => {
    const module = createSessionCommandModule();
    const entry = module.commandSources?.[0]
      ?.getCommands()
      .find((item) => item.name === 'abandon-execution');
    const command = module.systemCommands?.find((item) => item.name === 'abandon-execution');

    expect(entry).toEqual(
      expect.objectContaining({ source: 'session', modelInvocable: false, userInvocable: true }),
    );
    expect(entry?.description).toMatch(/unresolved/);
    expect(entry?.description).toMatch(/may already have changed files/);
    expect(entry?.description).toMatch(/Only the user runs it/);
    expect(command).toEqual(
      expect.objectContaining({ lifecycle: 'inline', userInvocable: true, modelInvocable: false }),
    );
    const executor = new SystemCommandExecutor([...(module.systemCommands ?? [])]);
    expect(executor.isModelInvocable('abandon-execution')).toBe(false);
    expect(executor.listModelInvocableCommands().map((item) => item.name)).not.toContain(
      'abandon-execution',
    );
  });

  it('/abandon-execution reports what the host abandoned, and asks first where a human is attached', async () => {
    const abandonUnresolvedExecutions = vi.fn(async () => ({
      executionIds: ['exec_1'],
      message: 'Abandoned managed execution exec_1.',
    }));
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    const declined = {
      ...createCommandContext(),
      abandonUnresolvedExecutions,
      getUserInteraction: () => ({
        ask: async () => ({ type: 'answer' as const, values: ['no'] }),
      }),
    };
    expect((await executor.execute('abandon-execution', declined, ''))?.message).toBe(
      'Abandon cancelled.',
    );
    expect(abandonUnresolvedExecutions).not.toHaveBeenCalled();

    const confirmed = {
      ...createCommandContext(),
      abandonUnresolvedExecutions,
      getUserInteraction: () => ({
        ask: async () => ({ type: 'answer' as const, values: ['yes'] }),
      }),
    };
    expect(await executor.execute('abandon-execution', confirmed, '')).toEqual({
      success: true,
      message: 'Abandoned managed execution exec_1.',
    });
    const headless = { ...createCommandContext(), abandonUnresolvedExecutions };
    await executor.execute('abandon-execution', headless, '');
    expect(abandonUnresolvedExecutions).toHaveBeenCalledTimes(2);
  });

  it('clears conversation history through the session command API', async () => {
    const clearConversationHistory = vi.fn();
    const context = {
      ...createCommandContext(),
      clearConversationHistory,
    };
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('clear', context, '');

    expect(clearConversationHistory).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      success: true,
      message: 'Conversation cleared.',
    });
  });

  it('confirms before clearing and proceeds on yes', async () => {
    const clearConversationHistory = vi.fn();
    const context = {
      ...createCommandContext(),
      clearConversationHistory,
      getUserInteraction: () => ({
        ask: async () => ({ type: 'answer' as const, values: ['yes'] }),
      }),
    };
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('clear', context, '');

    expect(clearConversationHistory).toHaveBeenCalledTimes(1);
    expect(result?.success).toBe(true);
  });

  it('cancels the clear when the user declines', async () => {
    const clearConversationHistory = vi.fn();
    const context = {
      ...createCommandContext(),
      clearConversationHistory,
      getUserInteraction: () => ({
        ask: async () => ({ type: 'answer' as const, values: ['no'] }),
      }),
    };
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('clear', context, '');

    expect(clearConversationHistory).not.toHaveBeenCalled();
    expect(result?.message).toBe('Clear cancelled.');
  });

  it('/clear takes the host path only — it never reaches past it into the runtime', async () => {
    // The deleted fallback called `getSession().clearHistory()` when the host member was absent.
    // Those are not the same operation: the host's clear also broadcasts `history_cleared` to
    // every attached surface, so the fallback cleared ONE surface and left the
    // others still showing the transcript. With the member required there is one path, and this
    // pins that the runtime is not reached behind the host's back.
    const runtime = createRuntime();
    const clearConversationHistory = vi.fn();
    const context = {
      ...createCommandContext(),
      getSession: () => runtime,
      clearConversationHistory,
    };
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('clear', context, '');

    expect(clearConversationHistory).toHaveBeenCalledTimes(1);
    expect(runtime.clearHistory).not.toHaveBeenCalled();
    expect(result?.success).toBe(true);
  });

  it('clears InteractiveSession history when executed through a composed session', async () => {
    const clearHistory = vi.fn();
    const runtime = {
      ...createRuntime(),
      clearHistory,
      run: vi.fn().mockResolvedValue('answer'),
      abort: vi.fn(),
      assertInputAllowed: vi.fn(),
      getHistory: vi.fn().mockReturnValue([]),
      injectMessage: vi.fn(),
      getSystemMessage: vi.fn().mockReturnValue('system'),
      getToolSchemas: vi.fn().mockReturnValue([]),
      // The span collector subscribes to the session bus each turn.
      getEventService: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
    };
    const session = new InteractiveSession({
      host: testHost,
      cwd: process.cwd(),
      session: runtime as never,
      commandModules: [createSessionCommandModule()],
    });
    await session.submit('hello');
    expect(session.getFullHistory().length).toBeGreaterThan(0);

    const result = await session.executeCommand('clear', '');

    expect(result).toEqual({
      success: true,
      message: 'Conversation cleared.',
    });
    expect(clearHistory).toHaveBeenCalledTimes(1);
    expect(session.getFullHistory()).toEqual([]);
  });

  it('renames the current session through a typed host effect', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('rename', createCommandContext(), ' my-session ');

    expect(result).toEqual({
      success: true,
      message: 'Session renamed to "my-session".',
      data: { name: 'my-session' },
      hostActions: [{ type: 'session-rename', name: 'my-session' }],
    });
  });

  it('returns usage when rename is missing a session name', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('rename', createCommandContext(), '  ');

    expect(result).toEqual({
      success: false,
      message: 'Usage: rename <name>',
    });
  });

  it('requests the host session picker through a typed effect', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('resume', createCommandContext(), '');

    expect(result).toEqual({
      success: true,
      message: 'Opening session picker...',
      data: { triggerResumePicker: true },
      uiIntents: [{ type: 'show-session-picker' }],
    });
  });

  it('shows session info through the session command API (no token data yet)', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    const result = await executor.execute('cost', createCommandContext(), '');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('session_1');
    expect(result?.message).toContain('Messages: 5');
    expect(result?.message).toContain('not yet available');
  });

  /** One recorded unit of usage, as the session writes it: an observation naming its source. */
  interface IRecord {
    readonly promptTokens: number;
    readonly completionTokens: number;
    readonly cost: TUsageCost;
    readonly source?: IUsageSource;
  }

  let recorded = 0;
  function historyOf(records: readonly IRecord[]): IHistoryEntry[] {
    return records.map((record) => {
      recorded += 1;
      return {
        id: `usage-observation_${recorded}`,
        timestamp: new Date(1_700_000_000_000 + recorded),
        category: 'event' as const,
        type: 'usage-observation',
        data: {
          usageObservationId: `unit_${recorded}`,
          outcome: 'success',
          source: record.source ?? { scope: 'main', label: 'main thread' },
          usage: {
            kind: 'exact',
            scope: 'turn',
            totalTokens: record.promptTokens + record.completionTokens,
            promptTokens: record.promptTokens,
            completionTokens: record.completionTokens,
            contextUsedTokens: 0,
            cost: record.cost,
          },
        },
      } as IHistoryEntry;
    });
  }

  function costContext(records: readonly IRecord[]) {
    const history = historyOf(records);
    return { ...createCommandContext(), getFullHistory: () => history };
  }

  async function cost(records: readonly IRecord[]) {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    return executor.execute('cost', costContext(records), '');
  }

  const unpriced = { status: 'unknown', unpriced: 1 } as const;

  const advisorRecord: IRecord = {
    promptTokens: 5_000,
    completionTokens: 2_000,
    cost: { status: 'estimated', amountMicroUsd: 1_500_000 },
    source: { scope: 'side', id: 'advisor:big-model', label: 'Advisor (big-model)' },
  };

  it('shows token counts and the recorded cost when session has usage data', async () => {
    const result = await cost([
      {
        promptTokens: 45_000,
        completionTokens: 12_000,
        cost: { status: 'estimated', amountMicroUsd: 500_000 },
      },
    ]);

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('45,000');
    expect(result?.message).toContain('12,000');
    expect(result?.message).toContain('Cost:     $0.5000 (estimated)');
    expect(result?.message).not.toContain('By source');
    expect((result?.data as Record<string, unknown>)?.inputTokens).toBe(45_000);
    expect((result?.data as Record<string, unknown>)?.outputTokens).toBe(12_000);
    expect((result?.data as Record<string, unknown>)?.cost).toEqual({
      status: 'estimated',
      amountMicroUsd: 500_000,
    });
  });

  it('totals the recorded costs of main and advisor usage and lists each under its source', async () => {
    const result = await cost([
      {
        promptTokens: 40_000,
        completionTokens: 10_000,
        cost: { status: 'estimated', amountMicroUsd: 250_000 },
      },
      advisorRecord,
    ]);
    const data = result?.data as Record<string, unknown>;

    expect(data.inputTokens).toBe(45_000);
    expect(data.outputTokens).toBe(12_000);
    expect(data.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_750_000 });
    expect(result?.message).toContain('By source:');
    expect(result?.message).toContain('main thread  50,000 tokens  $0.2500 (estimated)');
    expect(result?.message).toContain('Advisor (big-model)  7,000 tokens  $1.5000 (estimated)');
  });

  it('gives /cost and the usage report the same totals, with a priced title call under its own source', async () => {
    const title: IRecord = {
      promptTokens: 12,
      completionTokens: 4,
      cost: { status: 'estimated', amountMicroUsd: 150 },
      source: { scope: 'side', id: 'session-title', label: 'Session title' },
    };
    const records: IRecord[] = [
      {
        promptTokens: 1_000,
        completionTokens: 200,
        cost: { status: 'estimated', amountMicroUsd: 9_000 },
      },
      title,
    ];
    const result = await cost(records);
    const report = summarizeUsageBySource({ id: 'session_1', history: historyOf(records) });
    const data = result?.data as Record<string, unknown>;

    expect(data.inputTokens).toBe(report.promptTokens);
    expect(data.outputTokens).toBe(report.completionTokens);
    expect(data.cost).toEqual(report.cost);
    expect(report.bySource.map((source) => source.key)).toEqual(['main:', 'side:session-title']);
    expect(result?.message).toContain('Session title  16 tokens  $0.0001 (estimated)');
    expect(formatUsageReport(report)).toContain('Session title');
  });

  describe('usage recorded without a cost', () => {
    it('counts the unpriced record in the total', async () => {
      const result = await cost([
        { promptTokens: 40_000, completionTokens: 10_000, cost: unpriced },
        advisorRecord,
      ]);
      const data = result?.data as Record<string, unknown>;
      expect(data.cost).toEqual({ status: 'estimated', amountMicroUsd: 1_500_000, unpriced: 1 });
      expect(result?.message).toContain('Cost:     $1.5000 (estimated, 1 unpriced)');
    });
  });

  it('says the cost is unknown, and how many parts were left out, when nothing was priced', async () => {
    const result = await cost([{ promptTokens: 40_000, completionTokens: 10_000, cost: unpriced }]);
    const data = result?.data as Record<string, unknown>;
    expect(data.inputTokens).toBe(40_000);
    expect(data.cost).toEqual({ status: 'unknown', unpriced: 1 });
    expect(result?.message).toContain('Cost unknown: 1 unpriced');
    expect(result?.message).not.toContain('Cost:');
  });

  it('says billed when every priced record was billed', async () => {
    const result = await cost([
      {
        promptTokens: 1_000,
        completionTokens: 100,
        cost: { status: 'billed', amountMicroUsd: 2_000_000 },
      },
    ]);
    expect(result?.message).toContain('$2.0000 (billed)');
  });

  it('refuses any argument to /cost, including the retired budget subcommand', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);

    for (const args of ['budget', 'budget 5.00', 'notanumber']) {
      const result = await executor.execute('cost', createCommandContext(), args);
      expect(result?.success).toBe(false);
      expect(result?.message).toBe('Usage: /cost  (takes no arguments)');
    }
  });

  it('validates the current session replay log through the SDK common API', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    const context = {
      ...createCommandContext(),
      validateCurrentSessionReplayLog: () => ({
        logFile: '/workspace/.fixture-state/logs/session_1.jsonl',
        entryCount: 2,
        validation: {
          ok: false,
          issues: [
            {
              code: 'PROVIDER_NATIVE_RAW_PAYLOAD_MISSING' as const,
              message: 'Provider request exec-1:1 has no provider-native payload.',
              executionId: 'exec-1',
              round: 1,
            },
          ],
        },
      }),
    };

    const result = await executor.execute('validate-session', context, '');

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('PROVIDER_NATIVE_RAW_PAYLOAD_MISSING');
    expect(result?.data).toEqual({
      logFile: '/workspace/.fixture-state/logs/session_1.jsonl',
      entryCount: 2,
      issueCount: 1,
      ok: false,
    });
  });

  it('says a sealed session log cannot be validated, and names unlock only when the keys are locked', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    const validateWith = (reason: 'locked' | 'no-keys') => ({
      ...createCommandContext(),
      validateCurrentSessionReplayLog: () => {
        throw new ArtifactLockedError(reason);
      },
    });

    const locked = await executor.execute('validate-session', validateWith('locked'), '');
    expect(locked).toMatchObject({
      success: false,
      message: 'The session log is sealed and locked; unlock to validate it.',
    });

    const noKeys = await executor.execute('validate-session', validateWith('no-keys'), '');
    expect(noKeys?.success).toBe(false);
    expect(noKeys?.message).toBe(
      'The session log is sealed and this process has no keys to open it, so it cannot be validated here.',
    );
    expect(noKeys?.message).not.toMatch(/unlock/i);
  });

  it('names /unlock for a locked log where the session registered it', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    const context = {
      ...createCommandContext(),
      listCommands: () => [
        {
          name: 'unlock',
          description: 'Unlock',
          modelInvocable: false,
          runner: 'runtime' as const,
        },
      ],
      validateCurrentSessionReplayLog: () => {
        throw new ArtifactLockedError('locked');
      },
    };

    const locked = await executor.execute('validate-session', context, '');
    expect(locked).toMatchObject({
      success: false,
      message: 'The session log is sealed and locked; run `/unlock` to validate it.',
    });
  });

  it('keeps every other validation failure an error', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    const failure = new Error('the log is not JSON');
    const context = {
      ...createCommandContext(),
      validateCurrentSessionReplayLog: () => {
        throw failure;
      },
    };
    await expect(executor.execute('validate-session', context, '')).rejects.toBe(failure);
  });

  it('reports the replay validation data unchanged', async () => {
    const executor = new SystemCommandExecutor([
      ...(createSessionCommandModule().systemCommands ?? []),
    ]);
    const context = {
      ...createCommandContext(),
      validateCurrentSessionReplayLog: () => ({
        logFile: '/workspace/.fixture-state/logs/session_1.jsonl',
        entryCount: 2,
        validation: {
          ok: false,
          issues: [
            {
              code: 'PROVIDER_NATIVE_RAW_PAYLOAD_MISSING' as const,
              message: 'Provider request exec-1:1 has no provider-native payload.',
              executionId: 'exec-1',
              round: 1,
            },
          ],
        },
      }),
    };

    const result = await executor.execute('validate-session', context, '');
    expect(result?.data).toEqual({
      logFile: '/workspace/.fixture-state/logs/session_1.jsonl',
      entryCount: 2,
      issueCount: 1,
      ok: false,
    });
  });
});

describe('/cd', () => {
  it('requests the host-executed move with the path as typed, and is user-only', async () => {
    const module = createSessionCommandModule();
    const entry = module.commandSources?.[0]?.getCommands().find((item) => item.name === 'cd');
    const command = module.systemCommands?.find((item) => item.name === 'cd');
    expect(entry?.modelInvocable).toBe(false);
    expect(entry?.userInvocable).toBe(true);
    const result = await command!.execute({} as never, ' ../api ');
    expect(result.hostActions).toEqual([{ type: 'workspace-move', path: '../api' }]);
    const usage = await command!.execute({} as never, '   ');
    expect(usage.success).toBe(false);
  });
});

describe('a session command module limited to named commands', () => {
  it('offers and runs only those commands', () => {
    const module = createSessionCommandModule({ only: ['rename'] });
    expect(
      module.commandSources!.flatMap((source) => source.getCommands()).map((c) => c.name),
    ).toEqual(['rename']);
    expect(module.systemCommands!.map((command) => command.name)).toEqual(['rename']);
    const all = createSessionCommandModule();
    expect(all.systemCommands!.map((command) => command.name)).toContain('cd');
  });
});
