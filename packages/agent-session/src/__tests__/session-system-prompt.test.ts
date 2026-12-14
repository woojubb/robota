/**
 * Tests that Session correctly delivers the system prompt to the AI provider.
 *
 * Root cause this prevents: the system prompt must reach the model. The single source of truth is
 * the top-level `config.systemMessage` (execution-service seeds the conversation store from it).
 * The system prompt is an agent-level concern, not model config — it is intentionally NOT placed on
 * `defaultModel`. Live changes propagate via `ConversationAgent.updateSystemPrompt` (see agent-core SPEC →
 * System Prompt (single source of truth)).
 */

import { beforeEach, describe, it, expect, vi } from 'vitest';
import { Session } from '../session.js';

// Capture the config passed to ConversationAgent constructor
let capturedConfig: Record<string, unknown> | null = null;
let mockRunResult = 'mock response';
let mockRunDeltas: string[] = [];
let mockRunOptions: unknown[] = [];

vi.mock('@robota-sdk/agent-core', async () => {
  const actual = await vi.importActual('@robota-sdk/agent-core');
  return {
    ...actual,
    ConversationAgent: vi.fn().mockImplementation(function (config: Record<string, unknown>) {
      capturedConfig = config;
      return {
        run: vi.fn().mockImplementation(async (_message: string, options?: unknown) => {
          mockRunOptions.push(options);
          const onTextDelta = (options as { onTextDelta?: (delta: string) => void } | undefined)
            ?.onTextDelta;
          for (const delta of mockRunDeltas) onTextDelta?.(delta);
          return mockRunResult;
        }),
        getHistory: vi.fn().mockReturnValue([]),
        clearHistory: vi.fn(),
      };
    }),
  };
});

const MOCK_PROVIDER = {
  name: 'mock-provider',
  version: '1.0.0',
  chat: vi.fn().mockResolvedValue({
    role: 'assistant',
    content: 'mock',
    timestamp: new Date(),
  }),
  supportsTools: () => true,
  validateConfig: () => true,
};

const MOCK_TOOLS = [
  {
    schema: {
      name: 'Bash',
      description: 'Execute shell commands',
      parameters: { type: 'object', properties: {} },
    },
    execute: vi.fn(),
    getName: () => 'Bash',
    setEventService: vi.fn(),
  },
  {
    schema: {
      name: 'Read',
      description: 'Read file contents',
      parameters: { type: 'object', properties: {} },
    },
    execute: vi.fn(),
    getName: () => 'Read',
    setEventService: vi.fn(),
  },
];

const MOCK_TERMINAL = {
  write: vi.fn(),
  writeLine: vi.fn(),
  writeMarkdown: vi.fn(),
  writeError: vi.fn(),
  prompt: vi.fn().mockResolvedValue(''),
  select: vi.fn().mockResolvedValue(0),
  spinner: vi.fn().mockReturnValue({ stop: vi.fn(), update: vi.fn() }),
};

describe('Session — system prompt delivery', () => {
  beforeEach(() => {
    capturedConfig = null;
    mockRunResult = 'mock response';
    mockRunDeltas = [];
    mockRunOptions = [];
  });

  it('should include AGENTS.md content in system prompt', () => {
    const agentsContent = '# My Project\nYou are a helpful assistant for this project.';
    const systemMessage = `Agent Instructions\n${agentsContent}\n\nAvailable tools: Bash, Read`;

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
    });

    expect(capturedConfig).not.toBeNull();

    // Top-level systemMessage must contain AGENTS.md content
    const topLevel = capturedConfig!['systemMessage'] as string;
    expect(topLevel).toBeDefined();
    expect(topLevel.length).toBeGreaterThan(0);
    expect(topLevel).toContain('My Project');
    expect(topLevel).toContain('helpful assistant');
  });

  it('should include CLAUDE.md content in system prompt', () => {
    const claudeContent = 'Always use TypeScript strict mode.';
    const systemMessage = `Project Notes\n${claudeContent}\n\nAvailable tools: Bash`;

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
    });

    const topLevel = capturedConfig!['systemMessage'] as string;
    expect(topLevel).toContain('TypeScript strict mode');
  });

  it('should set systemMessage as the single-source top-level field, not on defaultModel', () => {
    const systemMessage = 'test agents content\ntest claude content\nAvailable tools: Bash';

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
    });

    const topLevel = capturedConfig!['systemMessage'] as string;
    const defaultModel = capturedConfig!['defaultModel'] as { systemMessage?: string };

    // Single source of truth: top-level only. The system prompt is not a model-config field.
    expect(topLevel).toBe(systemMessage);
    expect(defaultModel.systemMessage).toBeUndefined();
  });

  it('should pass system message through to ConversationAgent config', () => {
    const systemMessage = 'Some base system prompt with tools listed';

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
    });

    const topLevel = capturedConfig!['systemMessage'] as string;
    expect(topLevel.length).toBeGreaterThan(10);
    expect(topLevel).toBe(systemMessage);
  });

  it('should include tool descriptions in system prompt when provided', () => {
    const systemMessage =
      'Available tools: Bash — execute shell commands, Read — read files, Grep — search';

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
    });

    const topLevel = capturedConfig!['systemMessage'] as string;
    expect(topLevel).toContain('Bash');
    expect(topLevel).toContain('Read');
    expect(topLevel).toContain('Grep');
  });

  it('should include trust level in system prompt when provided', () => {
    const systemMessage = 'Trust level: moderate\nAvailable tools: Bash';

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
    });

    const topLevel = capturedConfig!['systemMessage'] as string;
    expect(topLevel).toContain('moderate');
  });

  it('should pass provider timeout into ConversationAgent agent config', () => {
    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage: 'test system',
      terminal: MOCK_TERMINAL,
      providerTimeout: 1234,
    });

    expect(capturedConfig).not.toBeNull();
    expect(capturedConfig!['timeout']).toBe(1234);
  });

  it('passes maxTurns to ConversationAgent.run as maxExecutionRounds', async () => {
    const session = new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage: 'test system',
      terminal: MOCK_TERMINAL,
      maxTurns: 17,
    });

    await session.run('hello');

    expect(mockRunOptions[0]).toMatchObject({ maxExecutionRounds: 17 });
  });

  it('uses unlimited core execution rounds when maxTurns is omitted', async () => {
    const session = new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage: 'test system',
      terminal: MOCK_TERMINAL,
    });

    await session.run('hello');

    expect(mockRunOptions[0]).toMatchObject({ maxExecutionRounds: 0 });
  });

  it('logs the complete system prompt and tool schemas at session initialization', () => {
    const systemMessage = '## Capabilities\n- /agent <prompt>: Start a background agent job';
    const logger = { log: vi.fn() };

    new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage,
      terminal: MOCK_TERMINAL,
      sessionLogger: logger,
    });

    expect(logger.log).toHaveBeenCalledWith(
      expect.any(String),
      'session_init',
      expect.objectContaining({
        systemPrompt: systemMessage,
        systemPromptLength: systemMessage.length,
        toolSchemas: [
          {
            name: 'Bash',
            description: 'Execute shell commands',
            parameters: { type: 'object', properties: {} },
          },
          {
            name: 'Read',
            description: 'Read file contents',
            parameters: { type: 'object', properties: {} },
          },
        ],
      }),
    );
  });

  it('logs full assistant content without truncation', async () => {
    const longResponse = `prefix-${'x'.repeat(700)}-suffix`;
    mockRunResult = longResponse;
    const logger = { log: vi.fn() };

    const session = new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage: 'System prompt',
      terminal: MOCK_TERMINAL,
      sessionLogger: logger,
    });

    await session.run('hello');

    expect(logger.log).toHaveBeenCalledWith(
      expect.any(String),
      'assistant',
      expect.objectContaining({
        content: longResponse,
      }),
    );
  });

  it('logs streaming text deltas before forwarding them to the callback', async () => {
    mockRunDeltas = ['hello ', 'world'];
    const forwarded: string[] = [];
    const logger = { log: vi.fn() };

    const session = new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage: 'System prompt',
      terminal: MOCK_TERMINAL,
      sessionLogger: logger,
      onTextDelta: (delta) => forwarded.push(delta),
    });

    await session.run('hello');

    expect(forwarded).toEqual(['hello ', 'world']);
    expect(logger.log).toHaveBeenCalledWith(
      expect.any(String),
      'text_delta',
      expect.objectContaining({ delta: 'hello ' }),
    );
    expect(logger.log).toHaveBeenCalledWith(
      expect.any(String),
      'text_delta',
      expect.objectContaining({ delta: 'world' }),
    );
  });

  it('logs execution boundary events emitted by the core run loop', async () => {
    const logger = { log: vi.fn() };

    mockRunResult = 'done';
    const session = new Session({
      model: 'test-model',
      hookTypeExecutors: [],
      cwd: process.cwd(),
      tools: MOCK_TOOLS as never,
      provider: MOCK_PROVIDER as never,
      systemMessage: 'System prompt',
      terminal: MOCK_TERMINAL,
      sessionLogger: logger,
    });

    await session.run('hello');

    const options = mockRunOptions[0] as {
      onExecutionEvent?: (event: string, data: Record<string, string>) => void;
    };
    options.onExecutionEvent?.('provider_response_normalized', {
      executionId: 'exec-1',
      round: '1',
    });

    expect(logger.log).toHaveBeenCalledWith(
      expect.any(String),
      'provider_response_normalized',
      expect.objectContaining({
        executionId: 'exec-1',
        round: '1',
      }),
    );
  });
});
