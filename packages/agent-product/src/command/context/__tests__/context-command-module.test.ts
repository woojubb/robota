import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  createAssistantMessage,
  createToolMessage,
  createUserMessage,
  messageToHistoryEntry,
} from '@robota-sdk/agent-core';
import type { IHistoryEntry, IToolSchema } from '@robota-sdk/agent-core';
import type {
  ICommandHostContext,
  ICommandSessionRuntime,
  IContextReferenceAddResult,
  IContextReferenceClearResult,
  IContextReferenceRemoveResult,
  TAutoCompactThresholdSource,
} from '@robota-sdk/agent-framework';
import type {
  IContextReferenceItem,
  ISystemPromptManifest,
} from '@robota-sdk/agent-interface/session';
import { CommandRegistry, SystemCommandExecutor } from '@robota-sdk/agent-framework';
import { createContextCommandModule } from '../context-command-module.js';
import type { ICommandHostContextWindow } from '@robota-sdk/agent-framework';
import {
  createTestCommandHost,
  createTestSessionRuntime,
} from '@robota-sdk/agent-framework/testing';

type TContextWindowState = ReturnType<ICommandHostContextWindow['getContextState']>;
type TPermissionMode = ReturnType<ICommandSessionRuntime['getPermissionMode']>;

const CONTEXT_STATE: TContextWindowState = {
  usedTokens: 5000,
  maxTokens: 200000,
  usedPercentage: 2.5,
  remainingPercentage: 97.5,
};

const MANUAL_REFERENCE: IContextReferenceItem = {
  id: 'manual:AGENTS.md',
  sourcePath: '/workspace/AGENTS.md',
  relativePath: 'AGENTS.md',
  originalReference: '@AGENTS.md',
  loadType: 'manual',
  status: 'active',
  byteLength: 42,
  loadedAt: '2026-05-05T00:00:00.000Z',
  lastUsedAt: '2026-05-05T00:00:00.000Z',
};

const PROMPT_REFERENCE: IContextReferenceItem = {
  id: 'prompt-reference:packages/agent-sdk/docs/SPEC.md',
  sourcePath: '/workspace/packages/agent-sdk/docs/SPEC.md',
  relativePath: 'packages/agent-sdk/docs/SPEC.md',
  originalReference: '@packages/agent-sdk/docs/SPEC.md',
  loadType: 'prompt-reference',
  status: 'observed',
  byteLength: 200,
  loadedAt: '2026-05-05T00:00:01.000Z',
  lastUsedAt: '2026-05-05T00:00:01.000Z',
};

const SYSTEM_REFERENCE: IContextReferenceItem = {
  id: 'system:AGENTS.md',
  sourcePath: '/workspace/AGENTS.md',
  relativePath: 'AGENTS.md',
  originalReference: 'AGENTS.md',
  loadType: 'system',
  status: 'active',
  byteLength: 1024,
  loadedAt: '2026-05-05T00:00:00.000Z',
  lastUsedAt: '2026-05-05T00:00:00.000Z',
};

function createRuntime(state: { threshold: number | false }, history: IHistoryEntry[] = []) {
  let mode: TPermissionMode = 'default';
  return createTestSessionRuntime({
    clearHistory: vi.fn(),
    compact: vi.fn().mockResolvedValue(undefined),
    getContextState: () => CONTEXT_STATE,
    getPermissionMode: () => mode,
    setPermissionMode: (nextMode) => {
      mode = nextMode;
    },
    getSessionId: () => 'session_1',
    getMessageCount: () => 1,
    getSessionAllowedTools: () => [],
    getAutoCompactThreshold: () => state.threshold,
    getFullHistory: () => history,
    getHistory: () => [],
    setAutoCompactThreshold: (threshold) => {
      state.threshold = threshold;
    },
  });
}

function createCommandHostContext(threshold: number | false = 0.835): ReturnType<
  typeof createTestCommandHost
> & {
  settings: Record<string, number | false>;
  source: TAutoCompactThresholdSource;
  references: IContextReferenceItem[];
} {
  const state = {
    threshold,
    source: 'settings' as TAutoCompactThresholdSource,
    settings: {} as Record<string, number | false>,
    references: [] as IContextReferenceItem[],
  };
  const runtime = createRuntime(state);
  return {
    ...createTestCommandHost({
      overrides: {
        getSession: () => runtime,
        getContextState: () => CONTEXT_STATE,
        getAutoCompactThreshold: () => state.threshold,
        getAutoCompactThresholdSource: () => state.source,
        setAutoCompactThreshold: (nextThreshold, source = 'session') => {
          state.threshold = nextThreshold;
          state.source = source;
        },
        getCommandHostAdapters: () => ({
          settings: {
            read: () => state.settings,
            write: (settings) => {
              const value = settings.autoCompactThreshold;
              state.settings =
                typeof value === 'number' || value === false ? { autoCompactThreshold: value } : {};
            },
          },
        }),
        compactContext: vi.fn(),
        listContextReferences: () => [...state.references],
        addContextReference: async (path): Promise<IContextReferenceAddResult> => {
          const reference = {
            ...MANUAL_REFERENCE,
            relativePath: path,
            sourcePath: `/workspace/${path}`,
            originalReference: `@${path}`,
          };
          state.references = [...state.references, reference];
          return { reference, evicted: [], diagnostics: [] };
        },
        removeContextReference: (path): IContextReferenceRemoveResult => {
          const removed = state.references.find((reference) => reference.relativePath === path);
          state.references = state.references.filter(
            (reference) => reference.relativePath !== path,
          );
          return removed ? { removed } : {};
        },
        clearContextReferences: (): IContextReferenceClearResult => {
          const removed = [...state.references];
          state.references = [];
          return { removed };
        },
        getCwd: () => '/workspace',
        listCommands: () => [],
        listEditCheckpoints: () => [],
        restoreEditCheckpoint: vi.fn(),
        rollbackEditCheckpoint: vi.fn(),
        getUsedMemoryReferences: () => [],
        recordMemoryEvent: vi.fn(),
        listBackgroundTasks: () => [],
        readBackgroundTaskLog: vi.fn().mockResolvedValue({ taskId: 'task_1', lines: [] }),
        cancelBackgroundTask: vi.fn(),
        closeBackgroundTask: vi.fn(),
      },
    }),
    get settings() {
      return state.settings;
    },
    get source() {
      return state.source;
    },
    get references() {
      return state.references;
    },
  };
}

function createExecutor(): SystemCommandExecutor {
  return new SystemCommandExecutor([...(createContextCommandModule().systemCommands ?? [])]);
}

describe('createContextCommandModule', () => {
  it('preserves argument hints and specialized subcommands in both command projections', () => {
    const module = createContextCommandModule();
    const registry = new CommandRegistry();
    registry.addModule(module);
    const executor = new SystemCommandExecutor([...(module.systemCommands ?? [])]);
    const entry = registry.getCommands().find((command) => command.name === 'context');
    const command = executor.getCommand('context');
    expect(entry?.argumentHint).toBe(
      'list | prompt [<section-id>] | add <path> | remove <path> | clear | auto ...',
    );
    expect(command?.argumentHint).toBe(
      'list | prompt [<section-id>] | add <path> | remove <path> | clear | auto ...',
    );
    expect(command?.subcommands?.map((subcommand) => subcommand.name)).toEqual([
      'list',
      'prompt',
      'add',
      'remove',
      'clear',
      'auto',
    ]);
    expect(command?.subcommands).toEqual(registry.getSubcommands('context'));
    expect(command).toMatchObject({
      modelInvocable: true,
      userInvocable: true,
      requiresPermission: false,
    });
    expect(command?.lifecycle ?? 'inline').toBe('inline');
    expect(command?.description).toBe(entry?.description);
    expect(command?.modelDescription).toBe(entry?.modelDescription);
    expect(executor.isModelInvocable('context')).toBe(true);
  });

  it('provides context metadata and an executable command', () => {
    const module = createContextCommandModule();
    const command = module.systemCommands?.[0];
    const entry = module.commandSources?.[0]?.getCommands()[0];

    expect(module.name).toBe('agent-command-context');
    expect(entry).toEqual(
      expect.objectContaining({
        name: 'context',
        description: 'Context window info, reference inventory, and auto-compact controls',
      }),
    );
    expect(command).toEqual(
      expect.objectContaining({
        name: 'context',
        modelInvocable: true,
      }),
    );
  });

  it('formats context usage and enabled auto compact policy', async () => {
    const result = await createExecutor().execute('context', createCommandHostContext(0.75), '');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('Context: 5,000 / 200,000 tokens (3%)');
    expect(result?.message).toContain('Auto compact: 75% (settings)');
    expect(result?.message).toContain('References: 0 active, 0 observed');
    expect(result?.data).toEqual({
      usedTokens: 5000,
      maxTokens: 200000,
      percentage: 2.5,
      autoCompactThreshold: 0.75,
      autoCompactThresholdSource: 'settings',
      references: [],
    });
  });

  it('prints the used tokens alone when the session has no known window', async () => {
    const context = createCommandHostContext(0.75);
    context.getContextState = () => ({ usedTokens: 5000 });

    const result = await createExecutor().execute('context', context, '');
    const listed = await createExecutor().execute('context', context, 'list');

    expect(result?.message).toContain('Context: 5,000 tokens\n');
    expect(listed?.message).toContain('Context: 5,000 tokens\n');
    expect(`${result?.message}${listed?.message}`).not.toMatch(/NaN|undefined|\/ /);
    expect(result?.data).toEqual({
      usedTokens: 5000,
      autoCompactThreshold: 0.75,
      autoCompactThresholdSource: 'settings',
      references: [],
    });
  });

  it('lists active and observed context references', async () => {
    const context = createCommandHostContext();
    context.references.push(MANUAL_REFERENCE, PROMPT_REFERENCE);

    const result = await createExecutor().execute('context', context, 'list');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('AGENTS.md [manual, active] ~11 tokens');
    expect(result?.message).toContain(
      'packages/agent-sdk/docs/SPEC.md [prompt-reference, observed] ~50 tokens',
    );
    expect(result?.data?.references).toEqual([MANUAL_REFERENCE, PROMPT_REFERENCE]);
  });

  it('adds manual context references through the SDK command API', async () => {
    const context = createCommandHostContext();

    const result = await createExecutor().execute('context', context, 'add AGENTS.md');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain(
      'Context reference added: AGENTS.md [manual, active] ~11 tokens.',
    );
    expect(context.references[0]?.relativePath).toBe('AGENTS.md');
  });

  it('removes context references through the SDK command API', async () => {
    const context = createCommandHostContext();
    context.references.push(MANUAL_REFERENCE);

    const result = await createExecutor().execute('context', context, 'remove AGENTS.md');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe(
      'Context reference removed: AGENTS.md [manual, active] ~11 tokens.',
    );
    expect(context.references).toEqual([]);
  });

  it('clears context references through the SDK command API', async () => {
    const context = createCommandHostContext();
    context.references.push(MANUAL_REFERENCE, PROMPT_REFERENCE);

    const result = await createExecutor().execute('context', context, 'clear');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe('Context references cleared: 2 removed.');
    expect(context.references).toEqual([]);
  });

  it('formats disabled auto compact policy', async () => {
    const result = await createExecutor().execute('context', createCommandHostContext(false), '');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('Auto compact: disabled');
    expect(result?.data?.autoCompactThreshold).toBe(false);
  });

  it('sets auto compact threshold and persists the setting', async () => {
    const context = createCommandHostContext();
    const result = await createExecutor().execute('context', context, 'auto 85%');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe('Auto compact threshold set to 85% (settings).');
    expect(context.settings.autoCompactThreshold).toBe(0.85);
    expect(context.source).toBe('settings');
    expect(context.getAutoCompactThreshold()).toBe(0.85);
  });

  it('disables auto compact and persists false', async () => {
    const context = createCommandHostContext();
    const result = await createExecutor().execute('context', context, 'auto off');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe('Auto compact disabled (settings).');
    expect(context.settings.autoCompactThreshold).toBe(false);
    expect(context.getAutoCompactThreshold()).toBe(false);
  });

  it('enables auto compact at the documented default', async () => {
    const context = createCommandHostContext(false);
    const result = await createExecutor().execute('context', context, 'auto on');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe('Auto compact enabled at 84% (settings).');
    expect(context.settings.autoCompactThreshold).toBe(0.835);
    expect(context.getAutoCompactThreshold()).toBe(0.835);
  });

  it('resets auto compact to the documented default and removes persisted override', async () => {
    const context = createCommandHostContext(0.5);
    await createExecutor().execute('context', context, 'auto 70%');

    const result = await createExecutor().execute('context', context, 'auto reset');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe('Auto compact reset to default: 84% (settings).');
    expect(context.settings).toEqual({});
    expect(context.source).toBe('default');
    expect(context.getAutoCompactThreshold()).toBe(0.835);
  });

  it('rejects invalid auto compact thresholds', async () => {
    const result = await createExecutor().execute(
      'context',
      createCommandHostContext(),
      'auto 150%',
    );

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('greater than 0% and at most 100%');
  });

  it('lists system context references with [system, active] label', async () => {
    const context = createCommandHostContext();
    context.references.push(SYSTEM_REFERENCE);

    const result = await createExecutor().execute('context', context, 'list');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('AGENTS.md [system, active] ~256 tokens');
    expect(result?.data?.references).toEqual([SYSTEM_REFERENCE]);
  });

  it('includes system references in context summary active count', async () => {
    const context = createCommandHostContext();
    context.references.push(SYSTEM_REFERENCE, MANUAL_REFERENCE);

    const result = await createExecutor().execute('context', context, '');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('References: 2 active, 0 observed');
  });

  it('lists only the tool results still in context, not turns compaction summarized away', async () => {
    const call = (id: string, name: string, arg: string) =>
      createAssistantMessage(null, {
        toolCalls: [
          { id, type: 'function', function: { name, arguments: JSON.stringify({ path: arg }) } },
        ],
      });
    const compacted = [
      createUserMessage('old task'),
      call('old-1', 'Read', 'compacted-away.ts'),
      createToolMessage('old result', { toolCallId: 'old-1' }),
    ];
    const live = [
      createUserMessage('new task'),
      call('new-1', 'Read', 'still-live.ts'),
      createToolMessage('new result', { toolCallId: 'new-1' }),
    ];
    const runtime = createTestSessionRuntime({
      getContextState: () => CONTEXT_STATE,
      getFullHistory: () => [...compacted, ...live].map(messageToHistoryEntry),
      getHistory: () => live,
    });
    const context = createTestCommandHost({
      overrides: { getSession: () => runtime, getContextState: () => CONTEXT_STATE },
    });

    const result = await createExecutor().execute('context', context, 'list');

    expect(result?.message).toContain('still-live.ts');
    expect(result?.message).not.toContain('compacted-away.ts');
    expect(result?.message).toContain('Conversation history — 1 turn |');
  });

  it('lists a tool that was called without arguments', async () => {
    const history = [
      createUserMessage('what is left?'),
      createAssistantMessage(null, {
        toolCalls: [
          { id: 'call-1', type: 'function', function: { name: 'ListTasks', arguments: '{}' } },
        ],
      }),
      createToolMessage('none', { toolCallId: 'call-1' }),
    ];
    const runtime = createTestSessionRuntime({
      getContextState: () => CONTEXT_STATE,
      getFullHistory: () => history.map(messageToHistoryEntry),
      getHistory: () => history,
    });
    const context = createTestCommandHost({
      overrides: { getSession: () => runtime, getContextState: () => CONTEXT_STATE },
    });

    const result = await createExecutor().execute('context', context, 'list');

    expect(result?.success).toBe(true);
    expect(result?.message).toMatch(/^ *ListTasks$/m);
  });

  it('shows full context breakdown with empty sections when no references', async () => {
    const context = createCommandHostContext();

    const result = await createExecutor().execute('context', context, 'list');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('System prompt (active every turn):');
    expect(result?.message).toContain('Conversation history — 0 turns:');
    expect(result?.message).toContain('Manually added:');
    expect(result?.message).toContain('Prompt references (@-syntax):');
    // All sections empty
    expect(result?.message).not.toContain('~');
  });
});

/**
 * `/context` reports what the TOOL SCHEMAS cost.
 *
 * Before this, no surface separated the tool schemas from the system prompt they are billed
 * alongside: `estimateSerializedContextTokens` covered messages only, and the tool line in the
 * breakdown counted tool RESULTS. So the saving deferral exists to produce had no observable at all.
 * These cases pin the figure and, crucially, that it FALLS when tools are deferred — a smaller
 * offered set is a smaller request, which is the whole claim.
 */
function toolSchema(name: string): IToolSchema {
  return {
    name,
    description: `the ${name} tool, described at a realistic length for a request`,
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'what to operate on' } },
    },
  };
}

function createHostWithTools(schemas: IToolSchema[]) {
  const runtime = createTestSessionRuntime({
    getContextState: () => CONTEXT_STATE,
    getOfferedToolSchemas: () => schemas,
  });
  return createTestCommandHost({
    overrides: {
      getSession: () => runtime,
      getContextState: () => CONTEXT_STATE,
      listContextReferences: () => [],
    },
  });
}

describe('/context reports toolSchemaTokens', () => {
  it('reports a figure greater than zero for a session with tools', async () => {
    const context = createHostWithTools([toolSchema('Read'), toolSchema('Write')]);

    const result = await createExecutor().execute('context', context, 'list');

    expect(result?.success).toBe(true);
    const tokens = (result?.data as { toolSchemaTokens: number }).toolSchemaTokens;
    expect(tokens).toBeGreaterThan(0);
    expect(result?.message).toContain('Tool schemas (sent every turn)');
    expect(result?.message).toContain('Read');
    expect(result?.message).toContain('Write');
  });

  it('reports a SMALLER figure when tools are deferred — the saving, made observable', async () => {
    const all = [toolSchema('Read'), toolSchema('Write'), toolSchema('Grep')];
    const full = await createExecutor().execute('context', createHostWithTools(all), 'list');
    // With deferral engaged the withheld schemas are not in the offered set, so they are not sent.
    const deferred = await createExecutor().execute(
      'context',
      createHostWithTools(all.slice(0, 1)),
      'list',
    );

    const fullTokens = (full?.data as { toolSchemaTokens: number }).toolSchemaTokens;
    const deferredTokens = (deferred?.data as { toolSchemaTokens: number }).toolSchemaTokens;
    expect(deferredTokens).toBeGreaterThan(0);
    expect(deferredTokens).toBeLessThan(fullTokens);
  });

  it('reports zero, and no token label, for a session offering no tools', async () => {
    const context = createHostWithTools([]);

    const result = await createExecutor().execute('context', context, 'list');

    expect((result?.data as { toolSchemaTokens: number }).toolSchemaTokens).toBe(0);
    expect(result?.message).toContain('Tool schemas (sent every turn):\n  (none)');
  });
});

describe('/context prompt', () => {
  const PROMPT = 'You build things.\n\n## Working Directory\n`/work`';
  const MANIFEST: ISystemPromptManifest = {
    harnessVersion: 'sha256:0123456789ab',
    sections: [
      { id: 'preset-persona', source: 'persona', characters: 'You build things.'.length },
      {
        id: 'runtime-cwd',
        source: 'runtime',
        characters: '## Working Directory\n`/work`'.length,
      },
    ],
  };

  function createHostWithPrompt(
    message: string,
    manifest: ISystemPromptManifest | undefined,
  ): ReturnType<typeof createTestCommandHost> {
    const runtime = createTestSessionRuntime({
      getSystemMessage: () => message,
      getSystemPromptManifest: () => manifest,
    });
    return createTestCommandHost({ overrides: { getSession: () => runtime } });
  }

  it('lists the sections, the harness version and the total the model receives', async () => {
    const result = await createExecutor().execute(
      'context',
      createHostWithPrompt(PROMPT, MANIFEST),
      'prompt',
    );

    expect(result?.success).toBe(true);
    expect(result?.message).toContain(`System prompt: ${PROMPT.length} characters`);
    expect(result?.message).toContain('Harness version: sha256:0123456789ab');
    expect(result?.message).toContain('preset-persona [persona] — 17 characters');
    expect(result?.message).toContain(
      `runtime-cwd [runtime] — ${'## Working Directory\n`/work`'.length} characters`,
    );
    expect(result?.data).toMatchObject({ characters: PROMPT.length, sections: MANIFEST.sections });
  });

  it('prints one section exactly as it stands in the prompt', async () => {
    const context = createHostWithPrompt(PROMPT, MANIFEST);

    const persona = await createExecutor().execute('context', context, 'prompt preset-persona');
    const cwd = await createExecutor().execute('context', context, 'prompt runtime-cwd');

    expect(persona?.message).toBe('You build things.');
    expect(cwd?.message).toBe('## Working Directory\n`/work`');
    // The sections printed one after another are the prompt, byte for byte.
    expect([persona?.message, cwd?.message].join('\n\n')).toBe(PROMPT);
  });

  it('names the sections that exist when asked for one that does not', async () => {
    const result = await createExecutor().execute(
      'context',
      createHostWithPrompt(PROMPT, MANIFEST),
      'prompt nonsense',
    );

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('No system prompt section named "nonsense".');
    expect(result?.message).toContain('Sections: preset-persona, runtime-cwd');
  });

  it('says the composition is unknown for a prompt that was supplied whole', async () => {
    const result = await createExecutor().execute(
      'context',
      createHostWithPrompt('supplied whole', undefined),
      'prompt',
    );

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('not composed from sections');
  });

  it('does not label a prompt with the sections of a different one', async () => {
    const result = await createExecutor().execute(
      'context',
      createHostWithPrompt('a prompt the manifest does not describe', MANIFEST),
      'prompt',
    );

    expect(result?.message).toContain('not composed from sections');
    expect(result?.message).not.toContain('preset-persona');
  });

  it('refuses extra arguments', async () => {
    const result = await createExecutor().execute(
      'context',
      createHostWithPrompt(PROMPT, MANIFEST),
      'prompt preset-persona extra',
    );
    expect(result?.success).toBe(false);
    expect(result?.message).toContain('Usage: /context');
  });

  it('is for the person reading the prompt: the model is not offered it', () => {
    const command = createExecutor().getCommand('context');
    expect(command?.subcommands?.find((subcommand) => subcommand.name === 'prompt')).toMatchObject({
      modelInvocable: false,
    });
  });
});

describe('context figures', () => {
  /** What a number formatted without a locale looks like on a machine set to German. */
  function setMachineToGerman(): void {
    const format = Number.prototype.toLocaleString;
    const spy = vi.spyOn(Number.prototype, 'toLocaleString').mockImplementation(function (
      this: number,
      locales,
      options,
    ) {
      return format.call(this, locales ?? 'de-DE', options);
    });
    onTestFinished(() => spy.mockRestore());
  }

  it('are written the same whatever language the machine is set to', async () => {
    setMachineToGerman();
    const call = createAssistantMessage('b'.repeat(8_000), {
      toolCalls: [
        {
          id: 'call-1',
          type: 'function',
          function: { name: 'Read', arguments: '{"path":"a.ts"}' },
        },
      ],
    });
    const history = [
      createUserMessage('a'.repeat(4_800)),
      call,
      createToolMessage('c'.repeat(16_000), { toolCallId: 'call-1' }),
    ];
    const prompt = 'p'.repeat(12_000);
    const runtime = createTestSessionRuntime({
      getContextState: () => CONTEXT_STATE,
      getFullHistory: () => history.map(messageToHistoryEntry),
      getHistory: () => history,
      getSystemMessage: () => prompt,
      getSystemPromptManifest: () => ({
        harnessVersion: 'sha256:0123456789ab',
        sections: [{ id: 'preset-persona', source: 'persona', characters: prompt.length }],
      }),
    });
    const context = createTestCommandHost({
      overrides: {
        getSession: () => runtime,
        getContextState: () => CONTEXT_STATE,
        listContextReferences: () => [{ ...MANUAL_REFERENCE, byteLength: 24_000 }],
      },
    });

    const listed = (await createExecutor().execute('context', context, 'list'))?.message;
    const composed = (await createExecutor().execute('context', context, 'prompt'))?.message;

    expect(listed).toContain('5,000 / 200,000 tokens');
    expect(listed).toContain('AGENTS.md [manual, active] ~6,000 tokens');
    expect(listed).toMatch(/User \(1\): ~1,\d{3} tokens/);
    expect(listed).toMatch(/Assistant \(1\): ~2,\d{3} tokens/);
    expect(listed).toMatch(/Tool results \(1, ~4,\d{3} tokens\)/);
    expect(composed).toContain('System prompt: 12,000 characters, ~3,000 tokens');
    expect(composed).toContain('preset-persona [persona] — 12,000 characters, ~3,000 tokens');
    expect(`${listed}${composed}`).not.toMatch(/\d\.\d{3}/);
  });
});
