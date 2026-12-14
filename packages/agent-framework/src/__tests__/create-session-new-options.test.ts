/**
 * Behavioral tests for new createSession options: allowedTools and appendSystemPrompt.
 *
 * Verifies:
 * - allowedTools: ['Bash', 'Read'] → Session receives permissions.allow containing 'Bash(*)' and 'Read(*)'
 * - appendSystemPrompt: 'EXTRA TEXT' → Session receives systemMessage ending with '\n\nEXTRA TEXT'
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { InMemorySandboxClient } from '@robota-sdk/agent-tools';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { createNodeHostContributionSourcesFixture } from '../testing/contribution-source-fixture.js';
import { createTestFrameworkHost } from '../testing/framework-host.js';

import type { IResolvedConfig } from '../config/config-types.js';
import type { IToolWithEventService } from '@robota-sdk/agent-core';
import type { IToolInvocationResult } from '@robota-sdk/agent-tools';

const testHost = createTestFrameworkHost();

// Capture all Session constructor calls to inspect the options passed
const sessionCtorCalls: Array<Record<string, unknown>> = [];

vi.mock('@robota-sdk/agent-session', async () => {
  const actual = await vi.importActual('@robota-sdk/agent-session');
  return {
    ...actual,
    Session: vi.fn().mockImplementation(function (options: Record<string, unknown>) {
      sessionCtorCalls.push(options);
      // Return a minimal mock session
      return {
        getSessionId: vi.fn().mockReturnValue('test-session-id'),
        run: vi.fn().mockResolvedValue('mock response'),
        abort: vi.fn(),
        getHistory: vi.fn().mockReturnValue([]),
        clearHistory: vi.fn(),
        injectMessage: vi.fn(),
      };
    }),
    FileSessionLogger: vi.fn().mockImplementation(function () {
      return {};
    }),
  };
});

vi.mock('@robota-sdk/agent-core', async () => {
  const actual = await vi.importActual('@robota-sdk/agent-core');
  return {
    ...actual,
    ConversationAgent: vi.fn().mockImplementation(function () {
      return {
        run: vi.fn().mockResolvedValue('mock AI response'),
        getHistory: vi.fn().mockReturnValue([]),
        clearHistory: vi.fn(),
        injectMessage: vi.fn(),
      };
    }),
    runHooks: vi.fn().mockResolvedValue({ blocked: false }),
  };
});

const MOCK_TERMINAL = {
  write: vi.fn(),
  writeLine: vi.fn(),
  writeMarkdown: vi.fn(),
  writeError: vi.fn(),
  prompt: vi.fn(),
  select: vi.fn(),
  spinner: vi.fn().mockReturnValue({ stop: vi.fn(), update: vi.fn() }),
} as never;

function createMockProvider() {
  return {
    name: 'mock',
    chat: vi.fn().mockResolvedValue({
      role: 'assistant',
      content: 'mock response',
      timestamp: new Date(),
    }),
  } as never;
}

function baseConfig(): IResolvedConfig {
  return {
    defaultTrustLevel: 'moderate' as const,
    provider: { name: 'mock', apiKey: 'test-key', model: 'test-model' },
    permissions: { allow: [], deny: [] },
    language: 'en' as const,
    env: {},
  };
}

describe('createSession — generated session id', () => {
  it('replaces retained startup memory and keeps the replacement through later prompt rebuilds', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const created = await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '', memoryMd: 'Use npm for builds.' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
    });
    const corrected = created.rebuildSystemMessage('', '', {
      memoryMd: 'Use pnpm for builds.',
    }).message;
    expect(corrected).toContain('Use pnpm');
    expect(corrected).not.toContain('Use npm');
    expect(
      created.rebuildSystemMessage('', '', { persona: 'Review carefully.' }).message,
    ).not.toContain('Use npm');
    const forgotten = created.rebuildSystemMessage('', '', { memoryMd: '' }).message;
    expect(forgotten).not.toContain('Use pnpm');
    expect(created.rebuildSystemMessage('', '').message).not.toContain('Use pnpm');
  });

  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('uses a cryptographically secure UUID when no session id is supplied', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
    });

    expect(sessionCtorCalls[0]?.sessionId).toMatch(
      /^session_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });
});

describe('createSession — project permission persistence', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('does not install a project settings writer without a host persistence capability', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
    });

    expect(sessionCtorCalls[0]?.onProjectAllowTool).toBeUndefined();
  });

  it('passes only the approved scope to the host persistence capability', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const persistProjectPermission = vi.fn();
    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      persistProjectPermission,
    });

    const onProjectAllowTool = sessionCtorCalls[0]?.onProjectAllowTool as (scope: string) => void;
    onProjectAllowTool('Bash(git *)');
    onProjectAllowTool('Read');
    expect(persistProjectPermission).toHaveBeenNthCalledWith(1, 'Bash(git *)');
    expect(persistProjectPermission).toHaveBeenNthCalledWith(2, 'Read(*)');
  });
});

describe('createSession — allowedTools option', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('passes allowedTools as ToolName(*) patterns in permissions.allow', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      allowedTools: ['Bash', 'Read'],
    });

    expect(sessionCtorCalls.length).toBe(1);
    const opts = sessionCtorCalls[0]!;
    const allow = (opts.permissions as { allow: string[] }).allow;
    expect(allow).toContain('Bash(*)');
    expect(allow).toContain('Read(*)');
  });

  it('permissions.allow includes Bash(*) and Read(*) alongside a host-selected baseline', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      baselinePermissionAllow: ['Read(.agents/**)'],
      allowedTools: ['Bash', 'Read'],
    });

    const opts = sessionCtorCalls[0]!;
    const allow = (opts.permissions as { allow: string[] }).allow;

    // A host baseline survives startup preset tool-list composition.
    expect(allow.some((p: string) => p.startsWith('Read(.agents/'))).toBe(true);
    // And the new allowedTools patterns
    expect(allow).toContain('Bash(*)');
    expect(allow).toContain('Read(*)');
  });

  it('empty allowedTools produces no extra ToolName(*) patterns beyond defaults', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      allowedTools: [],
    });

    const opts = sessionCtorCalls[0]!;
    const allow = (opts.permissions as { allow: string[] }).allow;

    // Bash(*) should NOT appear when allowedTools is empty
    expect(allow).not.toContain('Bash(*)');
    expect(allow).not.toContain('Read(*)');
  });

  it('omitting allowedTools does not add any ToolName(*) patterns', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      // allowedTools not provided
    });

    const opts = sessionCtorCalls[0]!;
    const allow = (opts.permissions as { allow: string[] }).allow;

    // No Bash(*) or Read(*) should appear when allowedTools is not specified
    const toolStarPatterns = allow.filter((p: string) => /^\w+\(\*\)$/.test(p));
    expect(toolStarPatterns).toHaveLength(0);
  });
});

describe('createSession — appendSystemPrompt option', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('appends text to system message separated by double newline', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      appendSystemPrompt: 'EXTRA TEXT',
    });

    expect(sessionCtorCalls.length).toBe(1);
    const opts = sessionCtorCalls[0]!;
    const systemMessage = opts.systemMessage as string;
    expect(systemMessage.endsWith('\n\nEXTRA TEXT')).toBe(true);
  });

  it('hands the session the sections its system message was composed from, the appended text included', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      appendSystemPrompt: 'EXTRA TEXT',
    });

    const opts = sessionCtorCalls[0]!;
    const systemMessage = opts.systemMessage as string;
    const manifest = opts.systemPromptManifest as {
      sections: Array<{ id: string; characters: number }>;
    };
    expect(manifest.sections.at(-1)).toMatchObject({
      id: 'append-system-prompt',
      characters: 'EXTRA TEXT'.length,
    });
    const separators = (manifest.sections.length - 1) * '\n\n'.length;
    const total = manifest.sections.reduce((sum, section) => sum + section.characters, separators);
    expect(total).toBe(systemMessage.length);
  });

  it('system message without appendSystemPrompt does not have trailing double newline', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      // no appendSystemPrompt
    });

    const opts = sessionCtorCalls[0]!;
    const systemMessage = opts.systemMessage as string;
    expect(systemMessage.endsWith('\n\nEXTRA TEXT')).toBe(false);
  });

  it('appendSystemPrompt with multi-word text is appended verbatim after \\n\\n', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const extraText = 'You must respond only in JSON format.';

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      appendSystemPrompt: extraText,
    });

    const opts = sessionCtorCalls[0]!;
    const systemMessage = opts.systemMessage as string;
    expect(systemMessage).toContain('\n\n' + extraText);
    expect(systemMessage.endsWith(extraText)).toBe(true);
  });

  it('does not include agent metadata unless agent runtime is enabled', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
    });

    const opts = sessionCtorCalls[0]!;
    const systemMessage = opts.systemMessage as string;
    const tools = opts.tools as IToolWithEventService[];
    expect(tools.some((tool) => tool.getName() === 'Agent')).toBe(false);
    expect(systemMessage).not.toContain('general-purpose');
  });

  it('includes discovered agent metadata without registering a duplicate Agent tool', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-create-session-agents-')));
    const agentsDir = join(cwd, '.agent', 'agents');
    mkdirSync(agentsDir, { recursive: true });
    writeFileSync(
      join(agentsDir, 'reviewer.md'),
      [
        '---',
        'name: reviewer',
        'description: Reviews code for risks and missing tests',
        '---',
        'Review code like an owner.',
      ].join('\n'),
      'utf-8',
    );

    try {
      await createSession({
        host: testHost,
        config: baseConfig(),
        cwd,
        contributionSources: createNodeHostContributionSourcesFixture(cwd),
        agentDefinitionRoots: [join('.agent', 'agents')],
        context: { agentsMd: '', projectNotesMd: '' },
        terminal: MOCK_TERMINAL,
        provider: createMockProvider(),
        enableAgentRuntime: true,
      });

      const opts = sessionCtorCalls[0]!;
      const systemMessage = opts.systemMessage as string;
      const tools = opts.tools as IToolWithEventService[];
      expect(tools.some((tool) => tool.getName() === 'Agent')).toBe(false);
      expect(systemMessage).not.toContain('<agent');
      expect(systemMessage).toContain('- reviewer: Reviews code for risks and missing tests');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('createSession — command descriptor tool guidance', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('does not register projected command tools when no command descriptor is model-invocable', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      commandDescriptors: [
        {
          name: 'skills',
          kind: 'builtin-command',
          description: 'Skill discovery command.',
          userInvocable: true,
          modelInvocable: false,
          safety: 'read-only',
        },
      ],
      modelCommandExecutor: vi.fn(),
      isModelCommandInvocable: () => false,
    });

    const opts = sessionCtorCalls[0]!;
    const tools = opts.tools as IToolWithEventService[];
    expect(tools.some((tool) => tool.getName() === 'ExecuteCommand')).toBe(false);
    expect(tools.some((tool) => tool.getName().startsWith('command_'))).toBe(false);
  });

  it('does not expose skill metadata when the skills command is not model-invocable', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-create-session-skills-hidden-')));
    mkdirSync(join(cwd, '.agents', 'skills', 'audit'), { recursive: true });
    writeFileSync(
      join(cwd, '.agents', 'skills', 'audit', 'SKILL.md'),
      ['---', 'name: audit', 'description: Audit code', '---', 'Audit $ARGUMENTS'].join('\n'),
      'utf-8',
    );

    try {
      await createSession({
        host: testHost,
        config: baseConfig(),
        cwd,
        contributionSources: createNodeHostContributionSourcesFixture(cwd),
        skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
        context: { agentsMd: '', projectNotesMd: '' },
        terminal: MOCK_TERMINAL,
        provider: createMockProvider(),
      });

      const opts = sessionCtorCalls[0]!;
      const systemMessage = opts.systemMessage as string;
      expect(systemMessage).not.toContain('## Skills');
      expect(systemMessage).not.toContain('audit: Audit code');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('exposes skill metadata for an alternate model-invocable skill-activation command id', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-create-session-skills-visible-')));
    mkdirSync(join(cwd, '.agents', 'skills', 'audit'), { recursive: true });
    writeFileSync(
      join(cwd, '.agents', 'skills', 'audit', 'SKILL.md'),
      ['---', 'name: audit', 'description: Audit code', '---', 'Audit $ARGUMENTS'].join('\n'),
      'utf-8',
    );

    try {
      await createSession({
        host: testHost,
        config: baseConfig(),
        cwd,
        contributionSources: createNodeHostContributionSourcesFixture(cwd),
        skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
        context: { agentsMd: '', projectNotesMd: '' },
        terminal: MOCK_TERMINAL,
        provider: createMockProvider(),
        commandDescriptors: [
          {
            name: 'activate-skill-alt',
            kind: 'builtin-command',
            description: 'Skill discovery command.',
            userInvocable: true,
            modelInvocable: true,
            safety: 'read-only',
          },
        ],
        commandSemanticRoles: { skillActivation: 'activate-skill-alt' },
        modelCommandExecutor: vi.fn(),
        isModelCommandInvocable: () => true,
      });

      const opts = sessionCtorCalls[0]!;
      const systemMessage = opts.systemMessage as string;
      expect(systemMessage).toContain('## Skills');
      expect(systemMessage).toContain('- audit: Audit code');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('does not infer skill activation from an unannotated coincidental command name', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const cwd = realpathSync(
      mkdtempSync(join(tmpdir(), 'agent-create-session-skills-unannotated-')),
    );
    mkdirSync(join(cwd, '.agents', 'skills', 'audit'), { recursive: true });
    writeFileSync(
      join(cwd, '.agents', 'skills', 'audit', 'SKILL.md'),
      ['---', 'name: audit', 'description: Audit code', '---', 'Audit'].join('\n'),
      'utf-8',
    );
    try {
      await createSession({
        host: testHost,
        config: baseConfig(),
        cwd,
        context: { agentsMd: '', projectNotesMd: '' },
        terminal: MOCK_TERMINAL,
        provider: createMockProvider(),
        commandDescriptors: [
          {
            name: 'skills',
            kind: 'builtin-command',
            description: 'Coincidental name.',
            userInvocable: true,
            modelInvocable: true,
          },
        ],
      });
      expect(sessionCtorCalls[0]!.systemMessage as string).not.toContain('## Skills');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('projects registered command descriptors into provider-safe command tools', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      commandDescriptors: [
        {
          name: 'compact',
          kind: 'builtin-command',
          description:
            'Context compaction command. Call it when the user explicitly requests compaction.',
          userInvocable: true,
          modelInvocable: true,
          safety: 'write',
        },
      ],
      modelCommandExecutor: vi.fn(),
      isModelCommandInvocable: (command) => command === 'compact',
    });

    const opts = sessionCtorCalls[0]!;
    const tools = opts.tools as IToolWithEventService[];
    const compactTool = tools.find((tool) => tool.getName() === 'command_compact');

    expect(tools.some((tool) => tool.getName() === 'ExecuteCommand')).toBe(false);
    expect(compactTool?.schema.description).toContain('explicitly requests compaction');
    expect(compactTool?.schema.description).toContain('Command id: compact.');
    expect(compactTool?.schema.description).not.toContain('ConversationAgent');
    expect(compactTool?.schema.description).not.toContain('/compact');
  });
});

describe('createSession — provider timeout option', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('passes configured provider timeout to Session', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const config = baseConfig();
    config.provider = { ...config.provider!, timeout: 4321 };

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config,
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
    });

    expect(sessionCtorCalls[0]!['providerTimeout']).toBe(4321);
  });

  it('passes the SDK default provider timeout when config omits timeout', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
    });

    expect(sessionCtorCalls[0]!['providerTimeout']).toBe(120000);
  });
});

describe('createSession — sandbox client option', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('assembles sandbox-aware default tools when sandboxClient is provided', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const sandboxClient = new InMemorySandboxClient({
      runHandler: () => ({ stdout: 'from sandbox', stderr: '', exitCode: 0 }),
    });

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      sandboxClient,
    });

    const tools = sessionCtorCalls[0]!['tools'] as IToolWithEventService[];
    const bashTool = tools.find((tool) => tool.getName() === 'Bash');
    expect(bashTool).toBeDefined();

    const rawResult = await bashTool!.execute(
      { command: 'echo host should not run' },
      { toolName: 'Bash', parameters: { command: 'echo host should not run' } },
    );
    const result = JSON.parse(rawResult.data as string) as IToolInvocationResult;
    expect(result.output).toBe('from sandbox');
  });

  it('treats reversible execution as provider-sandbox isolated when sandboxClient is present', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const sandboxClient = new InMemorySandboxClient({
      runHandler: () => ({ stdout: 'isolated', stderr: '', exitCode: 0 }),
    });

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      sandboxClient,
      reversibleExecution: { mode: 'local-first' },
    });

    const tools = sessionCtorCalls[0]!['tools'] as IToolWithEventService[];
    const bashTool = tools.find((tool) => tool.getName() === 'Bash');
    const writeTool = tools.find((tool) => tool.getName() === 'Write');
    const rawResult = await bashTool!.execute(
      { command: 'touch isolated.txt' },
      { toolName: 'Bash', parameters: { command: 'touch isolated.txt' } },
    );
    const result = JSON.parse(rawResult.data as string) as IToolInvocationResult;
    const rawWriteResult = await writeTool!.execute(
      { filePath: '/workspace/generated.ts', content: 'export const isolated = true;\n' },
      {
        toolName: 'Write',
        parameters: {
          filePath: '/workspace/generated.ts',
          content: 'export const isolated = true;\n',
        },
      },
    );
    const writeResult = JSON.parse(rawWriteResult.data as string) as IToolInvocationResult;

    expect(result).toMatchObject({
      success: true,
      output: 'isolated',
      exitCode: 0,
    });
    expect(writeResult.success).toBe(true);
    expect(sandboxClient.getFile('/workspace/generated.ts')).toBe(
      'export const isolated = true;\n',
    );
  });
});

describe('createSession — subagent runner factory option', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('uses an injected subagent runner factory with the assembled agent tool dependencies', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const subagentRunnerFactory = vi.fn().mockReturnValue({
      start: vi.fn(),
    });

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: 'agent context', projectNotesMd: 'claude context' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      subagentRunnerFactory,
      enableAgentRuntime: true,
    });

    expect(subagentRunnerFactory).toHaveBeenCalledTimes(1);
    const deps = subagentRunnerFactory.mock.calls[0]![0];
    expect(deps.config.provider.model).toBe('test-model');
    expect(deps.context.agentsMd).toBe('agent context');
    expect(deps.tools.map((tool: { getName: () => string }) => tool.getName())).toContain('Bash');
  });
});

describe('createSession — execution capabilities', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  it('enableParallelSubagents activates the agent runtime + subagent dispatch', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const subagentRunnerFactory = vi.fn().mockReturnValue({ start: vi.fn() });

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: 'agent context', projectNotesMd: 'claude context' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      subagentRunnerFactory,
      // No explicit enableAgentRuntime — the parallel-subagents flag alone must turn it on.
      enableParallelSubagents: true,
    });

    // Subagent dispatch capability is active: the runner factory (built only inside the
    // robota branch) was constructed with the assembled deps.
    expect(subagentRunnerFactory).toHaveBeenCalledTimes(1);
    const deps = subagentRunnerFactory.mock.calls[0]![0];
    expect(deps.tools.map((tool: { getName: () => string }) => tool.getName())).toContain('Bash');
  });

  it('control: without enableParallelSubagents the runtime stays off', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const subagentRunnerFactory = vi.fn().mockReturnValue({ start: vi.fn() });

    await createSession({
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      subagentRunnerFactory,
    });

    expect(subagentRunnerFactory).not.toHaveBeenCalled();
  });

  it('selfVerification is accepted and threaded onto the assembly options', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const options = {
      host: testHost,
      cwd: process.cwd(),
      config: baseConfig(),
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: MOCK_TERMINAL,
      provider: createMockProvider(),
      selfVerification: true,
    };

    // The flag is a real, typed option on ICreateSessionOptions (threaded for executor/framework).
    expect(options.selfVerification).toBe(true);
    // Assembling with the flag set is accepted and does not reject.
    // `createSession` is async now, so a synchronous `.not.toThrow()` would only assert that
    // building the PROMISE did not throw — the assembly it is meant to cover happens after the await,
    // and the ctor-call assertion below would read zero. `rejects` is what actually covers it.
    await expect(createSession(options)).resolves.toBeDefined();
    expect(sessionCtorCalls.length).toBe(1);
  });
});

describe('createSession — model resolution', () => {
  beforeEach(() => {
    sessionCtorCalls.length = 0;
  });

  function withoutProvider(): IResolvedConfig {
    const { provider: _provider, ...rest } = baseConfig();
    return rest;
  }

  const base = () => ({
    host: testHost,
    cwd: process.cwd(),
    context: { agentsMd: '', projectNotesMd: '' },
    terminal: MOCK_TERMINAL,
    provider: createMockProvider(),
  });

  it('fails by name, and builds no Session, when neither the option nor the settings name a model', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await expect(createSession({ ...base(), config: withoutProvider() })).rejects.toThrow(
      /createSession requires a model/,
    );
    expect(sessionCtorCalls).toHaveLength(0);
  });

  it('fails by name when the current profile names no model', async () => {
    const { createSession } = await import('../assembly/create-session.js');
    const { model: _model, ...profile } = baseConfig().provider!;

    await expect(
      createSession({ ...base(), config: { ...baseConfig(), provider: profile } }),
    ).rejects.toThrow(/createSession requires a model/);
  });

  it('takes the model option when the settings name no provider', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({ ...base(), config: withoutProvider(), model: 'gpt-5.2' });

    expect(sessionCtorCalls[0]!['model']).toBe('gpt-5.2');
  });

  it('prefers the model option over the current profile', async () => {
    const { createSession } = await import('../assembly/create-session.js');

    await createSession({ ...base(), config: baseConfig(), model: 'override-model' });

    expect(sessionCtorCalls[0]!['model']).toBe('override-model');
  });
});
