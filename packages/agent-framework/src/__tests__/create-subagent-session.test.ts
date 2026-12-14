/**
 * Tests for createSubagentSession — assembles an isolated child Session
 * for subagent execution with tool filtering, model resolution, and prompt assembly.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { ISubagentOptions } from '../assembly/create-subagent-session.js';
import type { TModelAliases } from '../assembly/model-aliases.js';
import type { ILoadedContext } from '../context/context-loader.js';
import type { IAIProvider, IToolWithEventService } from '@robota-sdk/agent-core';
import type { IBackgroundTaskManager } from '@robota-sdk/agent-executor';
import type { ITerminalOutput } from '@robota-sdk/agent-session';

// Mock Session to capture constructor args
const mockSessionConstructor = vi.fn();
vi.mock('@robota-sdk/agent-session', () => ({
  Session: class MockSession {
    constructor(options: unknown) {
      mockSessionConstructor(options);
    }
  },
}));

const mockProvider = {
  name: 'anthropic',
  generateResponse: vi.fn(),
} as unknown as IAIProvider;

import {
  DEFERRED_WITHOUT_LOADER_MESSAGE,
  TOOL_SEARCH_TOOL_NAME,
  registerToolPermissionProfile,
} from '@robota-sdk/agent-core';

import { createSubagentSession } from '../assembly/create-subagent-session.js';
import { DEFERRED_TOOL_ROSTER_HEADER } from '../assembly/deferred-tool-roster.js';
import { ToolCallHandoffTool, isToolCallHandoff } from '../assembly/tool-call-handoff.js';
import { createTestFrameworkHost } from '../testing/framework-host.js';

const testHost = createTestFrameworkHost();

function makeTool(name: string): IToolWithEventService {
  return {
    getName: () => name,
    getDescription: () => `Mock ${name} tool`,
    schema: {
      name,
      description: `Mock ${name} tool`,
      parameters: { type: 'object', properties: {} },
    },
    execute: vi.fn(),
    validate: vi.fn(() => true),
    validateParameters: vi.fn(() => ({ valid: true, errors: [] })),
    setEventService: vi.fn(),
  } as unknown as IToolWithEventService;
}

/**
 * `ISubagentOptions.cwd` is required — a subagent's execution root is passed in rather than
 * derived. `Session` is mocked here and every tool is a `makeTool` double, so this root arms no path
 * guard; it is the host process directory, which is what the assembly resolved on its own before.
 */
const SUBAGENT_ROOT = process.cwd();

function makeTerminal(): ITerminalOutput {
  return {
    write: vi.fn(),
    writeLine: vi.fn(),
    spinner: vi.fn(),
  } as unknown as ITerminalOutput;
}

function makeParentConfig(
  overrides?: Partial<ISubagentOptions['parentConfig']>,
): ISubagentOptions['parentConfig'] {
  return {
    defaultTrustLevel: 'moderate',
    provider: { model: 'claude-sonnet-4-6' },
    permissions: { allow: [], deny: [] },
    ...overrides,
  };
}

/** What a host that composes Anthropic injects; the framework itself knows no vendor's names. */
const MODEL_ALIASES: TModelAliases = {
  anthropic: {
    sonnet: 'claude-sonnet-4-6',
    haiku: 'claude-haiku-4-5',
    opus: 'claude-opus-4-6',
  },
};

function makeParentContext(overrides?: Partial<ILoadedContext>): ILoadedContext {
  return {
    agentsMd: '# AGENTS.md content',
    projectNotesMd: '# CLAUDE.md content',
    ...overrides,
  };
}

function makeAgentDef(overrides?: Partial<IAgentDefinition>): IAgentDefinition {
  return {
    name: 'TestAgent',
    description: 'A test agent',
    systemPrompt: 'You are a test agent.',
    ...overrides,
  };
}

describe('createSubagentSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should filter out disallowed tools', () => {
    const tools = [makeTool('Read'), makeTool('Write'), makeTool('Edit'), makeTool('Grep')];
    const agent = makeAgentDef({ disallowedTools: ['Write', 'Edit'] });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    expect(mockSessionConstructor).toHaveBeenCalledTimes(1);
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    const toolNames = passedTools.map((t) => t.getName());
    expect(toolNames).toEqual(['Read', 'Grep']);
  });

  it('withholds every alias of a disallowed tool', () => {
    registerToolPermissionProfile('Shell', { aliases: ['Bash'] });
    registerToolPermissionProfile('Bash', { aliases: ['Shell'] });
    const tools = [makeTool('Read'), makeTool('Shell'), makeTool('Bash')];
    const agent = makeAgentDef({ disallowedTools: ['Shell'] });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    expect(passedTools.map((t) => t.getName())).toEqual(['Read']);
  });

  it('should filter to allowlist when tools specified', () => {
    const tools = [makeTool('Read'), makeTool('Write'), makeTool('Edit'), makeTool('Grep')];
    const agent = makeAgentDef({ tools: ['Read', 'Grep'] });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    const toolNames = passedTools.map((t) => t.getName());
    expect(toolNames).toEqual(['Read', 'Grep']);
  });

  it('excludes the legacy Agent tool and an alternate semantic spawn-command tool', () => {
    const tools = [
      makeTool('Read'),
      makeTool('Agent'),
      makeTool('command_spawn-subagent-alt'),
      makeTool('Grep'),
    ];
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      commandSemanticRoles: { subagentSpawn: 'spawn-subagent-alt' },
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    const toolNames = passedTools.map((t) => t.getName());
    expect(toolNames).toEqual(['Read', 'Grep']);
    expect(toolNames).not.toContain('Agent');
    expect(toolNames).not.toContain('command_spawn-subagent-alt');
  });

  it('removes the host-named spawn tool from a child session', () => {
    createSubagentSession({
      host: testHost,
      agentDefinition: makeAgentDef(),
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read'), makeTool('acme_command_delegate')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      commandSemanticRoles: { subagentSpawn: 'delegate' },
      modelCommandToolPrefix: 'acme_command_',
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const tools = passedOptions['tools'] as IToolWithEventService[];
    expect(tools.map((tool) => tool.getName())).toEqual(['Read']);
  });

  it('keeps an unannotated coincidental projected agent command when the role is absent', () => {
    createSubagentSession({
      host: testHost,
      agentDefinition: makeAgentDef(),
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Agent'), makeTool('command_agent')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const toolNames = (passedOptions['tools'] as IToolWithEventService[]).map((tool) =>
      tool.getName(),
    );
    expect(toolNames).toEqual(['command_agent']);
  });

  it('resolves a short name through the injected map for the subagent provider', () => {
    const agent = makeAgentDef({ model: 'haiku' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      modelAliases: MODEL_ALIASES,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-haiku-4-5');
  });

  it('passes the agent definition effort into the child Session options', () => {
    const agent = makeAgentDef({ effort: 'high' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['effort']).toBe('high');
  });

  // V1 resolves on the subagent path via the opaque role key.
  it('resolves the model from the role map (primary of the role’s fallback chain)', () => {
    const agent = makeAgentDef({ role: 'planner' }); // no explicit model alias
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      roleModels: {
        planner: [
          { provider: 'anthropic', model: 'claude-opus-4-5' },
          { provider: 'openai', model: 'o3' },
        ],
      },
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-opus-4-5');
  });

  it('lets an explicit model alias win over the role map', () => {
    const agent = makeAgentDef({ role: 'planner', model: 'haiku' });
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      modelAliases: MODEL_ALIASES,
      roleModels: { planner: [{ provider: 'anthropic', model: 'claude-opus-4-5' }] },
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-haiku-4-5'); // alias, not the role model
  });

  it('falls back to the parent model when the role is not in the map', () => {
    const agent = makeAgentDef({ role: 'unmapped-role' });
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      roleModels: { planner: [{ provider: 'anthropic', model: 'claude-opus-4-5' }] },
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-sonnet-4-6'); // parent model (makeParentConfig)
  });

  // V1 runs on the parent provider — it picks the chain entry matching that provider,
  // never a foreign provider's model string (which would mismatch the parent provider at runtime).
  it('picks the chain entry that matches the parent provider (skips a foreign-provider primary)', () => {
    const agent = makeAgentDef({ role: 'planner' });
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider, // name: 'anthropic'
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      roleModels: {
        planner: [
          { provider: 'openai', model: 'o3' }, // primary — foreign provider, skipped in v1
          { provider: 'anthropic', model: 'claude-opus-4-5' }, // matches parent provider
        ],
      },
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-opus-4-5');
  });

  it('falls back to the parent model when no chain entry targets the parent provider', () => {
    const agent = makeAgentDef({ role: 'planner' });
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider, // name: 'anthropic'
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      roleModels: { planner: [{ provider: 'openai', model: 'o3' }] }, // no anthropic entry
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-sonnet-4-6'); // parent model, not the foreign 'o3'
  });

  it('resolves "sonnet" through the injected map', () => {
    const agent = makeAgentDef({ model: 'sonnet' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      modelAliases: MODEL_ALIASES,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-sonnet-4-6');
  });

  it('resolves "opus" through the injected map', () => {
    const agent = makeAgentDef({ model: 'opus' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      modelAliases: MODEL_ALIASES,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-opus-4-6');
  });

  it('refuses a short name the map defines only for another provider, naming the name', () => {
    const agent = makeAgentDef({ model: 'haiku' });
    expect(() =>
      createSubagentSession({
        host: testHost,
        agentDefinition: agent,
        parentConfig: makeParentConfig(),
        parentContext: makeParentContext(),
        parentTools: [makeTool('Read')],
        provider: { ...mockProvider, name: 'openai' } as IAIProvider,
        terminal: makeTerminal(),
        cwd: SUBAGENT_ROOT,
        modelAliases: MODEL_ALIASES,
      }),
    ).toThrow(/"haiku".*"openai"/);
    expect(mockSessionConstructor).not.toHaveBeenCalled();
  });

  it('passes a short name as written when the host injects no map', () => {
    const agent = makeAgentDef({ model: 'haiku' });
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: { ...mockProvider, name: 'openai' } as IAIProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('haiku');
  });

  it('passes a full model ID as written even when a map is injected', () => {
    const agent = makeAgentDef({ model: 'gpt-5' });
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: { ...mockProvider, name: 'openai' } as IAIProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      modelAliases: MODEL_ALIASES,
    });
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('gpt-5');
  });

  it('should use full model ID as-is', () => {
    const agent = makeAgentDef({ model: 'claude-3-5-haiku-20241022' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-3-5-haiku-20241022');
  });

  it('should inherit parent model when no override', () => {
    const agent = makeAgentDef(); // no model field

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig({
        provider: { model: 'claude-opus-4-6' },
      }),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-opus-4-6');
  });

  it('should assemble system prompt with standard suffix', () => {
    const agent = makeAgentDef({ systemPrompt: 'You are a code explorer.' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext({
        projectNotesMd: 'claude content',
        agentsMd: 'agents content',
      }),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const systemMessage = passedOptions['systemMessage'] as string;
    expect(systemMessage).toContain('You are a code explorer.');
    expect(systemMessage).toContain('claude content');
    expect(systemMessage).toContain('agents content');
    expect(systemMessage).toContain('concise report');
    expect(systemMessage).not.toContain('500 words');
  });

  it('should use fork worker suffix when isForkWorker is true', () => {
    const agent = makeAgentDef({ systemPrompt: 'You are a worker.' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      isForkWorker: true,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const systemMessage = passedOptions['systemMessage'] as string;
    expect(systemMessage).toContain('500 words');
  });

  it('should pass maxTurns from agent definition', () => {
    const agent = makeAgentDef({ maxTurns: 5 });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['maxTurns']).toBe(5);
  });

  it('should pass permissionHandler through', () => {
    const handler = vi.fn();
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      permissionHandler: handler,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['permissionHandler']).toBe(handler);
  });

  it('should pass onTextDelta and onToolExecution through', () => {
    const onTextDelta = vi.fn();
    const onToolExecution = vi.fn();
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      onTextDelta,
      onToolExecution,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['onTextDelta']).toBe(onTextDelta);
    expect(passedOptions['onToolExecution']).toBe(onToolExecution);
  });

  it('should use injected provider', () => {
    const config = makeParentConfig();
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: config,
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['provider']).toBe(mockProvider);
  });

  it('should apply disallowedTools before allowlist tools', () => {
    // Both specified: disallowedTools removes first, then tools filters
    const tools = [makeTool('Read'), makeTool('Write'), makeTool('Edit'), makeTool('Grep')];
    const agent = makeAgentDef({
      disallowedTools: ['Write'],
      tools: ['Read', 'Write', 'Grep'], // Write already removed by denylist
    });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    const toolNames = passedTools.map((t) => t.getName());
    // Write was removed by denylist, so allowlist of [Read, Write, Grep] yields [Read, Grep]
    expect(toolNames).toEqual(['Read', 'Grep']);
  });

  it('should pass parent permissions to session', () => {
    const config = makeParentConfig({
      permissions: { allow: ['Read(**)'], deny: ['Write(/etc/**)'] },
    });
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: config,
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const permissions = passedOptions['permissions'] as { allow: string[]; deny: string[] };
    expect(permissions.allow).toContain('Read(**)');
    expect(permissions.deny).toContain('Write(/etc/**)');
  });

  it('should result in empty tools when allowlist contains no matching tools', () => {
    const tools = [makeTool('Read'), makeTool('Write'), makeTool('Grep')];
    const agent = makeAgentDef({ tools: ['NonExistent', 'AlsoMissing'] });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    expect(passedTools).toHaveLength(0);
  });

  it('should pass through unknown model strings as-is (no shortcut match)', () => {
    const agent = makeAgentDef({ model: 'gpt-4o-mini' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('gpt-4o-mini');
  });

  it('should remove agent-spawning tools even when they are in the allowlist', () => {
    const tools = [
      makeTool('Read'),
      makeTool('Agent'),
      makeTool('command_agent'),
      makeTool('Grep'),
    ];
    const agent = makeAgentDef({ tools: ['Read', 'Agent', 'command_agent', 'Grep'] });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: tools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      commandSemanticRoles: { subagentSpawn: 'agent' },
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    const toolNames = passedTools.map((t) => t.getName());
    expect(toolNames).toEqual(['Read', 'Grep']);
    expect(toolNames).not.toContain('Agent');
    expect(toolNames).not.toContain('command_agent');
  });

  it('should handle empty parent tools', () => {
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    expect(passedTools).toHaveLength(0);
  });

  it('should default isForkWorker to false (standard suffix)', () => {
    const agent = makeAgentDef({ systemPrompt: 'Test prompt.' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      // isForkWorker not specified
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const systemMessage = passedOptions['systemMessage'] as string;
    expect(systemMessage).toContain('concise report');
    expect(systemMessage).not.toContain('500 words');
  });

  it('should pass defaultTrustLevel from parent config', () => {
    const config = makeParentConfig({ defaultTrustLevel: 'full' });
    const agent = makeAgentDef();

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: config,
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['defaultTrustLevel']).toBe('full');
  });

  it('should handle no context (empty projectNotesMd and agentsMd)', () => {
    const agent = makeAgentDef({ systemPrompt: 'Agent prompt.' });

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext({ projectNotesMd: undefined, agentsMd: undefined }),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const systemMessage = passedOptions['systemMessage'] as string;
    expect(systemMessage).toContain('Agent prompt.');
    expect(systemMessage).toContain('concise report');
  });

  it('should pass undefined maxTurns when agent definition has none', () => {
    const agent = makeAgentDef(); // no maxTurns

    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['maxTurns']).toBeUndefined();
  });

  it('unwraps a tool-call handoff wrapper before filtering — the child never holds a wrapper', () => {
    const inner = makeTool('SlowMcpTool');
    const wrapped = new ToolCallHandoffTool(inner, {
      manager: { spawn: vi.fn() } as unknown as IBackgroundTaskManager,
      runner: { adopt: vi.fn() },
      sessionId: 'session-parent',
      cwd: SUBAGENT_ROOT,
      thresholdMs: 1000,
      budgetMs: 5000,
      provenance: {
        serverId: 'server-1',
        sourceName: 'slow_tool',
        securityIdentity: 'identity-1',
        permissionMode: 'default',
      },
    });
    const agent = makeAgentDef();

    // `createSubagentSession` is the ONE derivation point every derived session's tool
    // list passes through — both the in-process subagent runner and `interactive-session-fork.ts`
    // reach it with the parent's (possibly wrapped) tool list, so exercising it here covers both
    // callers by construction.
    createSubagentSession({
      host: testHost,
      agentDefinition: agent,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [wrapped],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });

    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    const passedTools = passedOptions['tools'] as IToolWithEventService[];
    expect(passedTools).toHaveLength(1);
    expect(passedTools[0]).toBe(inner);
    expect(isToolCallHandoff(passedTools[0]!)).toBe(false);
  });
});

describe('the residency contract crosses into the child', () => {
  function makeDeferredTool(name: string): IToolWithEventService {
    const tool = makeTool(name);
    (tool.schema as { deferLoading?: boolean }).deferLoading = true;
    return tool;
  }

  beforeEach(() => {
    mockSessionConstructor.mockClear();
  });

  it('carries the parent loader with a deferred tool the allowlist keeps, and tells the child what is withheld', () => {
    const parentTools = [
      makeTool('Read'),
      makeDeferredTool('Grep'),
      makeTool(TOOL_SEARCH_TOOL_NAME),
    ];
    createSubagentSession({
      host: testHost,
      agentDefinition: makeAgentDef({ tools: ['Read', 'Grep'] }),
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools,
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });
    const options = mockSessionConstructor.mock.calls[0]?.[0] as {
      tools: IToolWithEventService[];
      systemMessage: string;
    };
    expect(options.tools.map((tool) => tool.getName())).toEqual([
      'Read',
      'Grep',
      TOOL_SEARCH_TOOL_NAME,
    ]);
    expect(options.systemMessage).toContain(DEFERRED_TOOL_ROSTER_HEADER);
    expect(options.systemMessage).toContain('Grep — Mock Grep tool');
  });

  it('refuses a child whose deferred tool has no loader anywhere in the parent', () => {
    expect(() =>
      createSubagentSession({
        host: testHost,
        agentDefinition: makeAgentDef({ tools: ['Read', 'Grep'] }),
        parentConfig: makeParentConfig(),
        parentContext: makeParentContext(),
        parentTools: [makeTool('Read'), makeDeferredTool('Grep')],
        provider: mockProvider,
        terminal: makeTerminal(),
        cwd: SUBAGENT_ROOT,
      }),
    ).toThrow(DEFERRED_WITHOUT_LOADER_MESSAGE);
  });

  it('leaves a child with no deferred tool exactly as before — no roster, no loader added', () => {
    createSubagentSession({
      host: testHost,
      agentDefinition: makeAgentDef({ tools: ['Read'] }),
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Read'), makeDeferredTool('Grep'), makeTool(TOOL_SEARCH_TOOL_NAME)],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
    });
    const options = mockSessionConstructor.mock.calls[0]?.[0] as {
      tools: IToolWithEventService[];
      systemMessage: string;
    };
    expect(options.tools.map((tool) => tool.getName())).toEqual(['Read']);
    expect(options.systemMessage).not.toContain(DEFERRED_TOOL_ROSTER_HEADER);
  });
});
