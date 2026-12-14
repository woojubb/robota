/**
 * Subagent integration tests — verify the full subagent flow works together:
 * agent definitions, tool filtering, session creation, and agent tool wiring.
 */

import { mkdirSync, writeFileSync, rmSync, existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { runHooks } from '@robota-sdk/agent-core';

import { AgentDefinitionLoader } from '../agents/agent-definition-loader.js';
import { BUILT_IN_AGENTS, getBuiltInAgent } from '../agents/built-in-agents.js';
import { createSubagentSession } from '../assembly/create-subagent-session.js';
import { createSubagentLogger, resolveSubagentLogDir } from '../assembly/subagent-logger.js';
import { createNodeHostContributionSourcesFixture } from '../testing/contribution-source-fixture.js';
import { storeAgentToolDeps, retrieveAgentToolDeps } from '../tools/agent-tool.js';
import { createTestFrameworkHost } from '../testing/framework-host.js';

import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { ILoadedContext } from '../context/context-loader.js';

// Mock Session to capture constructor args
const mockSessionConstructor = vi.fn();
vi.mock('@robota-sdk/agent-session', () => ({
  Session: class MockSession {
    constructor(options: unknown) {
      mockSessionConstructor(options);
    }
    async run(_prompt: string): Promise<string> {
      return 'mock response';
    }
  },
  FileSessionLogger: class MockFileSessionLogger {
    constructor(public readonly sink: object) {}
    log(): void {
      // no-op
    }
  },
  SilentSessionLogger: class MockSilentSessionLogger {
    log(): void {
      // no-op
    }
  },
}));

vi.mock('@robota-sdk/agent-session/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-session/node')>()),
  NodeSessionLogSink: class MockNodeSessionLogSink {
    constructor(public readonly logDir: string) {}
  },
}));

const mockProvider = {
  generateResponse: vi.fn(),
} as unknown as IAIProvider;

import type {
  IAIProvider,
  IHookTypeExecutor,
  IToolWithEventService,
  THooksConfig,
} from '@robota-sdk/agent-core';
import type { ITerminalOutput } from '@robota-sdk/agent-session';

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

function makeTerminal(): ITerminalOutput {
  return {
    write: vi.fn(),
    writeLine: vi.fn(),
    spinner: vi.fn(),
  } as unknown as ITerminalOutput;
}

/**
 * `ISubagentOptions.cwd` is required — a subagent's execution root is passed in rather than
 * derived. `Session` is mocked here and every tool is a `makeTool` double, so this root arms no path
 * guard; it is the host process directory, which is what the assembly resolved on its own before. The
 * `tmpDir` fixtures further down belong to the loader/logger cases, which take their root explicitly.
 */
const SUBAGENT_ROOT = process.cwd();

function makeParentConfig(
  overrides?: Partial<IResolvedConfig>,
): IResolvedConfig & { provider: { model: string } } {
  return {
    defaultTrustLevel: 'moderate',
    permissions: { allow: [], deny: [] },
    env: {},
    ...overrides,
    provider: {
      name: 'anthropic',
      model: 'claude-sonnet-4-6',
      apiKey: 'test-key',
      ...overrides?.provider,
    } as { name: string; model: string; apiKey: string },
  };
}

function makeParentContext(overrides?: Partial<ILoadedContext>): ILoadedContext {
  return {
    agentsMd: '# AGENTS.md',
    projectNotesMd: '# CLAUDE.md',
    ...overrides,
  };
}

describe('Subagent integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps a restricted parent executor set empty when the child evaluates a hook', async () => {
    const hooks: THooksConfig = {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo unexpected' }] }],
    };
    createSubagentSession({
      host: testHost,
      agentDefinition: getBuiltInAgent('general-purpose')!,
      parentConfig: makeParentConfig(),
      parentContext: makeParentContext(),
      parentTools: [makeTool('Bash')],
      provider: mockProvider,
      terminal: makeTerminal(),
      cwd: SUBAGENT_ROOT,
      hooks,
      hookTypeExecutors: [],
    });

    const childOptions = mockSessionConstructor.mock.calls[0]![0] as {
      hookTypeExecutors: IHookTypeExecutor[];
    };
    expect(childOptions.hookTypeExecutors).toEqual([]);
    const result = await runHooks(
      hooks,
      'PreToolUse',
      {
        session_id: 'restricted-child',
        cwd: SUBAGENT_ROOT,
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_input: {},
      },
      childOptions.hookTypeExecutors,
    );
    expect(result.unknownHookTypes).toEqual(['command']);
    expect(result.stdout).toBe('');
  });

  it('Agent tool resolves built-in agent and creates session', () => {
    const tools = [makeTool('Read'), makeTool('Write'), makeTool('Grep'), makeTool('Agent')];
    const config = makeParentConfig();
    const context = makeParentContext();
    const terminal = makeTerminal();

    const depsKey = {}; // opaque key for this test
    const agentToolDeps = {
      host: testHost,
      config,
      context,
      tools,
      terminal,
      provider: mockProvider,
      model: 'test-model',
    };
    storeAgentToolDeps(depsKey, agentToolDeps);

    const deps = retrieveAgentToolDeps(depsKey);
    expect(deps).toBeDefined();

    // Resolve the Explore agent definition
    const exploreDef = getBuiltInAgent('Explore');
    expect(exploreDef).toBeDefined();

    // Create session with that definition
    createSubagentSession({
      host: testHost,
      agentDefinition: exploreDef!,
      parentConfig: config,
      parentContext: context,
      parentTools: tools,
      provider: mockProvider,
      terminal,
      cwd: SUBAGENT_ROOT,
      commandSemanticRoles: { subagentSpawn: 'agent' },
    });

    expect(mockSessionConstructor).toHaveBeenCalledTimes(1);
    const passedOptions = mockSessionConstructor.mock.calls[0][0] as Record<string, unknown>;
    expect(passedOptions['model']).toBe('claude-sonnet-4-6');
  });

  it('Explore agent has read-only tools (Write and Edit filtered out)', () => {
    const tools = [
      makeTool('Read'),
      makeTool('Write'),
      makeTool('Edit'),
      makeTool('Grep'),
      makeTool('Glob'),
      makeTool('Bash'),
      makeTool('Agent'),
      makeTool('command_agent'),
    ];

    const exploreDef = getBuiltInAgent('Explore');
    expect(exploreDef).toBeDefined();
    expect(exploreDef!.disallowedTools).toEqual(['Write', 'Edit']);

    createSubagentSession({
      host: testHost,
      agentDefinition: exploreDef!,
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

    expect(toolNames).toContain('Read');
    expect(toolNames).toContain('Grep');
    expect(toolNames).toContain('Glob');
    expect(toolNames).toContain('Bash');
    expect(toolNames).not.toContain('Write');
    expect(toolNames).not.toContain('Edit');
    expect(toolNames).not.toContain('Agent');
    expect(toolNames).not.toContain('command_agent');
  });

  it('general-purpose agent inherits all tools except agent-spawning tools', () => {
    const tools = [
      makeTool('Read'),
      makeTool('Write'),
      makeTool('Edit'),
      makeTool('Grep'),
      makeTool('Glob'),
      makeTool('Bash'),
      makeTool('Agent'),
      makeTool('command_agent'),
    ];

    const generalDef = getBuiltInAgent('general-purpose');
    expect(generalDef).toBeDefined();

    createSubagentSession({
      host: testHost,
      agentDefinition: generalDef!,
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

    expect(toolNames).toContain('Read');
    expect(toolNames).toContain('Write');
    expect(toolNames).toContain('Edit');
    expect(toolNames).toContain('Grep');
    expect(toolNames).toContain('Glob');
    expect(toolNames).toContain('Bash');
    expect(toolNames).not.toContain('Agent');
    expect(toolNames).not.toContain('command_agent');
  });

  it('agent-spawning tools are excluded from subagent tools for all agent types', () => {
    const tools = [makeTool('Read'), makeTool('Agent'), makeTool('command_agent')];

    for (const agentDef of BUILT_IN_AGENTS) {
      vi.clearAllMocks();
      createSubagentSession({
        host: testHost,
        agentDefinition: agentDef,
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
      expect(toolNames).not.toContain('Agent');
      expect(toolNames).not.toContain('command_agent');
    }
  });

  it('AgentDefinitionLoader finds built-in agents when dirs are empty', () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-')));
    mkdirSync(tmpDir, { recursive: true });

    try {
      const loader = new AgentDefinitionLoader(createNodeHostContributionSourcesFixture(tmpDir));
      const agents = loader.loadAll();

      expect(agents.length).toBe(BUILT_IN_AGENTS.length);

      const names = agents.map((a) => a.name);
      expect(names).toContain('general-purpose');
      expect(names).toContain('Explore');
      expect(names).toContain('Plan');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Custom agent overrides built-in', () => {
    const tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-test-')));
    const agentsDir = join(tmpDir, '.claude', 'agents');
    mkdirSync(agentsDir, { recursive: true });

    // Create a custom Explore agent
    writeFileSync(
      join(agentsDir, 'Explore.md'),
      `---
name: Explore
description: Custom explore agent
model: opus
---

You are a custom explore agent with special capabilities.`,
    );

    try {
      const loader = new AgentDefinitionLoader(
        createNodeHostContributionSourcesFixture(tmpDir),
        BUILT_IN_AGENTS,
        [join('.claude', 'agents')],
      );
      const exploreAgent = loader.getAgent('Explore');

      expect(exploreAgent).toBeDefined();
      expect(exploreAgent!.description).toBe('Custom explore agent');
      expect(exploreAgent!.model).toBe('opus');
      expect(exploreAgent!.systemPrompt).toContain('custom explore agent');
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Plan agent has read-only tools like Explore', () => {
    const planDef = getBuiltInAgent('Plan');
    expect(planDef).toBeDefined();
    expect(planDef!.disallowedTools).toEqual(['Write', 'Edit']);
  });

  it('Built-in agents have required fields', () => {
    for (const agent of BUILT_IN_AGENTS) {
      expect(agent.name).toBeTruthy();
      expect(agent.description).toBeTruthy();
      expect(agent.systemPrompt).toBeTruthy();
    }
  });
});

describe('Subagent transcript logger', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = realpathSync(mkdtempSync(join(tmpdir(), 'agent-logger-test-')));
    mkdirSync(tmpDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('createSubagentLogger creates directory and returns logger', () => {
    const logger = createSubagentLogger('session-123', 'agent-abc', tmpDir, { sealing: 'plain' });
    expect(logger).toBeDefined();

    // Verify the subagent directory was created
    const expectedDir = join(tmpDir, 'session-123', 'subagents');
    expect(existsSync(expectedDir)).toBe(true);
  });

  it('resolveSubagentLogDir returns correct path without creating directory', () => {
    const dir = resolveSubagentLogDir('session-456', tmpDir);
    expect(dir).toBe(join(tmpDir, 'session-456', 'subagents'));

    // Directory should NOT be created
    expect(existsSync(dir)).toBe(false);
  });
});
