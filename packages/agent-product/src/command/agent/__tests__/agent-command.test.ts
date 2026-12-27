import { describe, expect, it, vi } from 'vitest';
import {
  CommandRegistry,
  SystemCommandExecutor,
  createSystemCommands,
} from '@robota-sdk/agent-framework';
import type { IAgentJobHostContext } from '@robota-sdk/agent-framework';
import { createAgentCommandModule } from '../agent-command-module.js';
import { createTestCommandHost } from '@robota-sdk/agent-framework/testing';
import { createTestAgentJobHost } from '@robota-sdk/agent-framework/testing';

function createMockSession(overrides?: Record<string, unknown>) {
  const session = {
    listAgentDefinitions: vi.fn().mockReturnValue([
      { name: 'general-purpose', description: 'General-purpose task execution agent.' },
      { name: 'Plan', description: 'Read-only planning agent.' },
    ]),
    setDefaultAgentType: vi.fn(),
    listAgentJobs: vi.fn().mockReturnValue([]),
    readBackgroundTaskLog: vi.fn().mockResolvedValue({ taskId: 'agent_1', lines: [] }),
    spawnAgentJob: vi.fn().mockResolvedValue({
      id: 'agent_1',
      type: 'Plan',
      label: 'Plan',
      parentSessionId: 'test-session-id',
      status: 'running',
      mode: 'background',
      depth: 1,
      cwd: '/workspace',
      promptPreview: 'draft architecture',
      updatedAt: '2026-05-01T00:00:00.000Z',
    }),
    waitAgentJob: vi.fn(),
    createBackgroundJobGroup: vi.fn().mockReturnValue({
      id: 'group_1',
      parentSessionId: 'test-session-id',
      waitPolicy: 'wait_all',
      taskIds: ['agent_1', 'agent_2'],
      status: 'running',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      results: [],
    }),
    waitBackgroundJobGroup: vi.fn().mockResolvedValue({
      id: 'group_1',
      parentSessionId: 'test-session-id',
      waitPolicy: 'wait_all',
      taskIds: ['agent_1', 'agent_2'],
      status: 'completed',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:02.000Z',
      completedAt: '2026-05-01T00:00:02.000Z',
      results: [
        {
          taskId: 'agent_1',
          label: 'developer',
          status: 'completed',
          summary: 'developer summary',
        },
        {
          taskId: 'agent_2',
          label: 'designer',
          status: 'completed',
          summary: 'designer summary',
        },
      ],
    }),
    sendAgentJob: vi.fn(),
    cancelAgentJob: vi.fn(),
    closeAgentJob: vi.fn(),
    ...overrides,
  };
  // `getAgentJobCapability` is declared by the host contract, so the compiler checks it here.
  return createTestCommandHost({
    overrides: {
      ...session,
      getAgentJobCapability: () => createTestAgentJobHost(session),
    },
  });
}

describe('agent command module', () => {
  it('contributes agent without changing SDK core commands', () => {
    const coreExecutor = new SystemCommandExecutor(createSystemCommands());
    expect(coreExecutor.hasCommand('agent')).toBe(false);
    const coreModelCommands = coreExecutor
      .listModelInvocableCommands()
      .map((command) => command.name);

    const module = createAgentCommandModule();
    expect(module.systemCommands?.[0]?.semanticRole).toBe('subagentSpawn');
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const modelCommands = executor.listModelInvocableCommands().map((command) => command.name);

    expect(executor.hasCommand('agent')).toBe(true);
    expect(modelCommands).toEqual([...coreModelCommands, 'agent']);
    expect(coreModelCommands).not.toContain('agent');
  });

  it('requests agent runtime wiring through the command module contract', () => {
    const module = createAgentCommandModule();

    expect(module.sessionRequirements).toEqual(['runtime']);
    expect(module.commandSources).toHaveLength(1);
    expect(module.systemCommands).toHaveLength(1);
  });

  it('keeps the palette agent actions on the executable command', () => {
    const module = createAgentCommandModule();
    const palette = module.commandSources?.[0]?.getCommands()[0];
    const executable = module.systemCommands?.[0];

    expect(palette?.subcommands?.map(({ name }) => name)).toEqual([
      'list',
      'run',
      'parallel',
      'status',
      'wait',
      'read',
      'send',
      'stop',
      'close',
      'open',
    ]);
    expect(executable?.subcommands).toEqual(palette?.subcommands);
    expect(palette?.subcommands?.find(({ name }) => name === 'open')?.description).toBe(
      'Read an agent job log page (alias for read)',
    );
  });

  it('projects agent from its injected command source', () => {
    const module = createAgentCommandModule();
    const registry = new CommandRegistry();
    registry.addModule(module);

    const agent = registry
      .getCapabilityDescriptors()
      .find((descriptor) => descriptor.name === 'agent');

    expect(agent).toMatchObject({
      kind: 'builtin-command',
      userInvocable: true,
      modelInvocable: true,
      safety: 'background-agent',
    });
    expect(agent?.description).toContain('background subagent jobs');
    expect(agent?.description).toContain('parallel');
    expect(agent?.description).toContain('consolidated');
    expect(agent?.description).toContain('parallel --compare');
    expect(agent?.argumentHint).toContain('parallel --compare');
    expect(agent?.argumentHint).toContain('--isolation worktree');
    expect(agent?.description).toContain('--isolation worktree');
    expect(agent?.argumentHint).toContain('status [GROUP_ID]');
    expect(agent?.description).toContain('status');
    expect(agent?.description).toContain('When the user explicitly asks');
    expect(agent?.description).toContain('start the requested agent command immediately');
    expect(agent?.description).toContain('do not ask a follow-up question');
    expect(agent?.description).toContain('target selection inside the agent prompt');
    expect(agent?.description).not.toContain('<agent>');
    expect(agent?.description).not.toContain('XML/HTML');
    expect(agent?.argumentHint).toContain('PROMPT');
    expect(agent?.argumentHint).not.toContain('<');
  });

  it('lists agent jobs with preserved worktree handoff metadata', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession({
      listAgentJobs: vi.fn().mockReturnValue([
        {
          id: 'agent_1',
          type: 'general-purpose',
          label: 'general-purpose',
          parentSessionId: 'test-session-id',
          status: 'completed',
          mode: 'background',
          depth: 1,
          cwd: '/workspace',
          promptPreview: 'change files',
          updatedAt: '2026-05-01T00:00:00.000Z',
          worktreePath: '/workspace/.fixture-state/worktrees/agent_1',
          branchName: 'agent/worker_1',
        },
      ]),
    });

    const result = await executor.execute('agent', session, 'list');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('worktree=/workspace/.fixture-state/worktrees/agent_1');
    expect(result?.message).toContain('branch=agent/worker_1');
  });

  it('spawns a background agent from direct natural-language /agent input', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'analyze the selected task');

    expect(result?.success).toBe(true);
    expect(result?.data?.agentId).toBe('agent_1');
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).toHaveBeenCalledWith({
      agentType: 'general-purpose',
      label: 'general-purpose',
      mode: 'background',
      prompt: 'analyze the selected task',
    });
    expect(
      (session as unknown as { waitAgentJob: ReturnType<typeof vi.fn> }).waitAgentJob,
    ).not.toHaveBeenCalled();
  });

  it('uses plain placeholder names in usage errors', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const runResult = await executor.execute('agent', session, 'run');
    const parallelResult = await executor.execute('agent', session, 'parallel');

    expect(runResult?.message).toContain('AGENT_NAME');
    expect(parallelResult?.message).toContain('LABEL');
    expect(runResult?.message).not.toContain('<');
    expect(parallelResult?.message).not.toContain('<');
  });

  it('spawns a named background agent from direct /agent input', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'Plan "draft architecture"');

    expect(result?.success).toBe(true);
    expect(result?.data?.agentId).toBe('agent_1');
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).toHaveBeenCalledWith({
      agentType: 'Plan',
      label: 'Plan',
      mode: 'background',
      prompt: 'draft architecture',
    });
    expect(
      (session as unknown as { waitAgentJob: ReturnType<typeof vi.fn> }).waitAgentJob,
    ).not.toHaveBeenCalled();
  });

  it('keeps /agent run as a compatibility alias that defaults to background general-purpose', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'run "analyze this task"');

    expect(result?.success).toBe(true);
    expect(result?.data?.agentId).toBe('agent_1');
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).toHaveBeenCalledWith({
      agentType: 'general-purpose',
      label: 'general-purpose',
      mode: 'background',
      prompt: 'analyze this task',
    });
  });

  it('does not treat the first natural-language token as an agent type for /agent run', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'run analyze this task');

    expect(result?.success).toBe(true);
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).toHaveBeenCalledWith({
      agentType: 'general-purpose',
      label: 'general-purpose',
      mode: 'background',
      prompt: 'analyze this task',
    });
  });

  it('returns a command failure for explicit unknown agent types instead of throwing', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute(
      'agent',
      session,
      'run --agent missing --background "draft architecture"',
    );

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('Unknown agent type: missing');
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).not.toHaveBeenCalled();
  });

  it('spawns every parallel background job before any wait path', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const callOrder: string[] = [];
    const session = createMockSession({
      spawnAgentJob: vi.fn().mockImplementation((request: { label: string }) => {
        callOrder.push(`spawn:${request.label}`);
        return Promise.resolve({
          id: `agent_${callOrder.length}`,
          type: request.label,
          label: request.label,
          parentSessionId: 'test-session-id',
          status: 'running',
          mode: 'background',
          depth: 1,
          cwd: '/workspace',
          promptPreview: request.label,
          updatedAt: '2026-05-01T00:00:00.000Z',
        });
      }),
      waitAgentJob: vi.fn().mockImplementation((jobId: string) => {
        callOrder.push(`wait:${jobId}`);
        return Promise.resolve({ jobId, output: 'done' });
      }),
      waitBackgroundJobGroup: vi.fn().mockImplementation((groupId: string) => {
        callOrder.push(`wait-group:${groupId}`);
        return Promise.resolve({
          id: groupId,
          parentSessionId: 'test-session-id',
          waitPolicy: 'wait_all',
          taskIds: ['agent_1', 'agent_2'],
          status: 'completed',
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:02.000Z',
          completedAt: '2026-05-01T00:00:02.000Z',
          results: [],
        });
      }),
    });

    const result = await executor.execute(
      'agent',
      session,
      'parallel developer=general-purpose:"implementation risks" designer=Plan:"architecture boundaries"',
    );

    expect(result?.success).toBe(true);
    expect(result?.data?.agentIds).toEqual(['agent_1', 'agent_2']);
    expect(result?.data?.groupId).toBe('group_1');
    expect(
      (session as unknown as { createBackgroundJobGroup: ReturnType<typeof vi.fn> })
        .createBackgroundJobGroup,
    ).toHaveBeenCalledWith({
      waitPolicy: 'wait_all',
      taskIds: ['agent_1', 'agent_2'],
      label: 'agent parallel',
    });
    expect(callOrder).toEqual(['spawn:developer', 'spawn:designer', 'wait-group:group_1']);
  });

  it('supports simple parallel label prompt syntax with default agent type', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute(
      'agent',
      session,
      'parallel developer:"implementation risks" designer:"architecture boundaries"',
    );

    expect(result?.success).toBe(true);
    const spawnAgentJob = (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> })
      .spawnAgentJob;
    expect(spawnAgentJob).toHaveBeenNthCalledWith(1, {
      agentType: 'general-purpose',
      label: 'developer',
      mode: 'background',
      prompt: 'implementation risks',
    });
    expect(spawnAgentJob).toHaveBeenNthCalledWith(2, {
      agentType: 'general-purpose',
      label: 'designer',
      mode: 'background',
      prompt: 'architecture boundaries',
    });
  });

  it('waits for a parallel group when --wait is requested', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute(
      'agent',
      session,
      'parallel --wait developer:"implementation risks" designer=Plan:"architecture boundaries"',
    );

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('Background job group group_1: completed');
    expect(result?.message).toContain('[completed] developer agent_1: developer summary');
    expect(
      (session as unknown as { waitBackgroundJobGroup: ReturnType<typeof vi.fn> })
        .waitBackgroundJobGroup,
    ).toHaveBeenCalledWith('group_1');
  });

  it('waits for a parallel group by default so model-routed calls produce a consolidated result', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute(
      'agent',
      session,
      'parallel developer:"implementation risks" designer=Plan:"architecture boundaries"',
    );

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('Background job group group_1: completed');
    expect(result?.message).toContain('[completed] developer agent_1: developer summary');
    expect(
      (session as unknown as { waitBackgroundJobGroup: ReturnType<typeof vi.fn> })
        .waitBackgroundJobGroup,
    ).toHaveBeenCalledWith('group_1');
  });

  it('detaches a parallel group only when --detach is explicit', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute(
      'agent',
      session,
      'parallel --detach developer:"implementation risks" designer=Plan:"architecture boundaries"',
    );

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('Started agent jobs:');
    expect(result?.data?.groupId).toBe('group_1');
    expect(
      (session as unknown as { waitBackgroundJobGroup: ReturnType<typeof vi.fn> })
        .waitBackgroundJobGroup,
    ).not.toHaveBeenCalled();
  });

  it('waits for an existing agent group by id', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'wait group_1');

    expect(result?.success).toBe(true);
    expect(result?.data?.groupId).toBe('group_1');
    expect(result?.message).toContain('[completed] designer agent_2: designer summary');
    expect(
      (session as unknown as { waitBackgroundJobGroup: ReturnType<typeof vi.fn> })
        .waitBackgroundJobGroup,
    ).toHaveBeenCalledWith('group_1');
  });

  it('opens agent switcher when called with no args', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, '');

    expect(result?.success).toBe(true);
    expect(result?.uiIntents).toEqual([{ type: 'show-agent-switcher' }]);
  });

  it('/agent <name> with nothing after it selects a default agent instead of failing', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'Plan');

    expect(result?.success).toBe(true);
    expect(result?.message).toBe('Default agent: Plan');
    expect(result?.data).toEqual({ agentType: 'Plan' });
    expect(
      (session as unknown as { setDefaultAgentType: ReturnType<typeof vi.fn> }).setDefaultAgentType,
    ).toHaveBeenCalledWith('Plan');
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).not.toHaveBeenCalled();
  });

  it('a single unrecognized word is still a prompt for the default agent, not a selection', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'NotARealAgent');

    expect(result?.success).toBe(true);
    expect(
      (session as unknown as { spawnAgentJob: ReturnType<typeof vi.fn> }).spawnAgentJob,
    ).toHaveBeenCalledWith({
      agentType: 'general-purpose',
      label: 'general-purpose',
      mode: 'background',
      prompt: 'NotARealAgent',
    });
    expect(
      (session as unknown as { setDefaultAgentType: ReturnType<typeof vi.fn> }).setDefaultAgentType,
    ).not.toHaveBeenCalled();
  });

  it('a known agent name followed by a prompt still runs a job, not a selection', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'Plan "draft architecture"');

    expect(result?.success).toBe(true);
    expect(
      (session as unknown as { setDefaultAgentType: ReturnType<typeof vi.fn> }).setDefaultAgentType,
    ).not.toHaveBeenCalled();
  });

  it('shows text list when agent list subcommand is used explicitly', async () => {
    const module = createAgentCommandModule();
    const executor = new SystemCommandExecutor([
      ...createSystemCommands(),
      ...(module.systemCommands ?? []),
    ]);
    const session = createMockSession();

    const result = await executor.execute('agent', session, 'list');

    expect(result?.success).toBe(true);
    expect(result?.message).toContain('Available agents:');
    expect(result?.uiIntents).toBeUndefined();
  });
});

/**
 * A group summary points at `/agent read` for a sealed transcript, whose path
 * reaches no content, and keeps the path otherwise. The group's saved results say which is which.
 */
describe('agent wait — a sealed transcript in the group summary', () => {
  it('names /agent read for the sealed one and the path for the plain one', async () => {
    const { executeAgentCommand } = await import('../agent-command.js');
    const result = (taskId: string, sealed: boolean) => ({
      taskId,
      label: taskId,
      status: 'completed' as const,
      summary: `${taskId} summary`,
      outputRef: `/logs/session/subagents/${taskId}.jsonl`,
      ...(sealed ? { transcriptSealed: true as const } : {}),
    });
    const session = createTestAgentJobHost({
      listAgentJobs: () => [
        {
          id: 'agent_1',
          label: 'agent_1',
          type: 'Plan',
          parentSessionId: 'test-session-id',
          status: 'completed',
          cwd: '/workspace',
          depth: 1,
          mode: 'background',
          promptPreview: 'review',
          updatedAt: '2026-05-01T00:00:02.000Z',
        },
      ],
      waitBackgroundJobGroup: () =>
        Promise.resolve({
          id: 'group_1',
          parentSessionId: 'test-session-id',
          waitPolicy: 'wait_all',
          taskIds: ['agent_1', 'agent_2'],
          status: 'completed',
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:02.000Z',
          results: [result('agent_1', true), result('agent_2', false)],
        }),
    });

    const shown = await executeAgentCommand(session, 'wait group_1');

    expect(shown.message).toContain(
      '[completed] agent_1 agent_1: agent_1 summary (output: sealed log; read it with /agent read agent_1)',
    );
    expect(shown.message.match(/\/agent read agent_1/g)).toHaveLength(1);
    expect(shown.message).toContain(
      '[completed] agent_2 agent_2: agent_2 summary (output: /logs/session/subagents/agent_2.jsonl)',
    );
  });
});

describe('one prompt in parallel worktrees', () => {
  function dispatch(input: string, start = vi.fn()) {
    const host = createMockSession({ spawnAgentJob: start });
    const executor = new SystemCommandExecutor([
      ...(createAgentCommandModule().systemCommands ?? []),
    ]);
    return executor.execute('agent', host, 'parallel ' + input);
  }

  it('requests isolated attempts with the same literal prompt and a consolidated result', async () => {
    const start = vi
      .fn()
      .mockResolvedValueOnce({ id: 'agent_1' })
      .mockResolvedValueOnce({ id: 'agent_2' });
    const prompt = 'Explain x="a  b" and --detach in C:\\source.';
    const result = await dispatch('--compare Plan general-purpose -- ' + prompt, start);
    expect(start.mock.calls.map(([request]) => request)).toEqual([
      { agentType: 'Plan', label: 'Plan-1', mode: 'background', isolation: 'worktree', prompt },
      {
        agentType: 'general-purpose',
        label: 'general-purpose-2',
        mode: 'background',
        isolation: 'worktree',
        prompt,
      },
    ]);
    expect(result?.message).toContain('developer summary');
    expect(result?.message).toContain('designer summary');
  });

  it('gives repeated agents distinct labels and a visible way to return to the group', async () => {
    const start = vi
      .fn()
      .mockResolvedValueOnce({ id: 'a', label: 'Plan-1' })
      .mockResolvedValueOnce({ id: 'b', label: 'Plan-2' });
    const result = await dispatch('--compare --detach Plan Plan -- Review this', start);
    expect(result?.message).toContain('Plan-1: a');
    expect(result?.message).toContain('Plan-2: b');
    expect(result?.message).toContain('/agent wait group_1');
    expect(result?.message).toContain('/agent status group_1');
  });

  it.each([
    '--compare Plan -- check',
    '--compare Plan missing -- check',
    '--compare Plan Plan --',
    '--compare Plan Plan label:do',
    '--compare --isolation none Plan Plan -- check',
  ])('starts nothing for %s', async (input) => {
    const start = vi.fn();
    const result = await dispatch(input, start);
    expect(result?.success).toBe(false);
    expect(start).not.toHaveBeenCalled();
  });

  it('identifies every job still running after a partial launch', async () => {
    const start = vi
      .fn()
      .mockRejectedValueOnce(new Error('Git unavailable'))
      .mockResolvedValueOnce({ id: 'b', label: 'Plan-2' });
    const result = await dispatch('--compare Plan Plan -- Review', start);
    expect(result?.success).toBe(false);
    expect(result?.message).toContain('Git unavailable');
    expect(result?.message).toContain('/agent read b');
    expect(result?.data?.agentIds).toEqual(['b']);
    expect(result?.message).toContain('/agent status group_1');
  });
});

describe('independent parallel assignments', () => {
  const executor = new SystemCommandExecutor([
    ...(createAgentCommandModule().systemCommands ?? []),
  ]);

  it.each([
    'missing-label',
    'other:""',
    'other=Plan:"   "',
    'other:"unfinished',
    'other=missing:"draft"',
    'other:"draft" --isolation unsafe',
    'other:"draft" --isolation',
    '--detach --wait other:"draft"',
    'other:"draft" --unrecognized',
    'other:"draft" --model',
    'other:"draft" --agent',
  ])('rejects the whole batch before the first start for %s', async (suffix) => {
    const spawnAgentJob = vi.fn().mockResolvedValue({ id: 'a' });
    const result = await executor.execute(
      'agent',
      createMockSession({ spawnAgentJob }),
      'parallel first:"write code" ' + suffix,
    );
    expect(spawnAgentJob).not.toHaveBeenCalled();
    expect(result?.success).toBe(false);
  });

  it.each([
    '--model ""',
    '--model --detach',
    '--model --wait',
    '--model',
    '--agent ""',
    '--agent --wait',
  ])(
    'does not consume the first assignment as a missing option value after %s',
    async (options) => {
      const spawnAgentJob = vi.fn().mockResolvedValue({ id: 'lost' });
      const result = await executor.execute(
        'agent',
        createMockSession({ spawnAgentJob }),
        'parallel ' + options + ' fix:"Write tests" review:"Inspect code"',
      );
      expect(spawnAgentJob).not.toHaveBeenCalled();
      expect(result?.success).toBe(false);
    },
  );

  it('keeps a listed model with a colon and launches both assignments', async () => {
    const spawnAgentJob = vi
      .fn()
      .mockResolvedValueOnce({ id: 'a' })
      .mockResolvedValueOnce({ id: 'b' });
    const listModels = () => ({
      currentModel: 'normal',
      groups: [
        {
          profileName: 'local',
          providerLabel: 'Local',
          models: [{ id: 'local:small', label: 'Small' }],
        },
      ],
    });
    const result = await executor.execute(
      'agent',
      createMockSession({ spawnAgentJob, listModels }),
      'parallel --model local:small --detach fix:"Write tests" review:"Inspect code"',
    );
    expect(result?.success).toBe(true);
    expect(spawnAgentJob.mock.calls.map(([request]) => [request.model, request.label])).toEqual([
      ['local:small', 'fix'],
      ['local:small', 'review'],
    ]);
  });

  it('keeps assignments, URLs, flag-like text and paths in their own quoted prompts', async () => {
    const spawnAgentJob = vi
      .fn()
      .mockResolvedValueOnce({ id: 'a' })
      .mockResolvedValueOnce({ id: 'b' });
    const result = await executor.execute(
      'agent',
      createMockSession({ spawnAgentJob }),
      'parallel --isolation worktree code:"Check a=b in C:\\source,  --wait" plan=Plan:"Read https://site.test/?x=y"',
    );
    expect(result?.success).toBe(true);
    expect(spawnAgentJob.mock.calls.map(([request]) => request)).toEqual([
      {
        label: 'code',
        agentType: 'general-purpose',
        mode: 'background',
        isolation: 'worktree',
        prompt: 'Check a=b in C:\\source,  --wait',
      },
      {
        label: 'plan',
        agentType: 'Plan',
        mode: 'background',
        isolation: 'worktree',
        prompt: 'Read https://site.test/?x=y',
      },
    ]);
  });
});

describe('parallel job review', () => {
  const executor = new SystemCommandExecutor([
    ...(createAgentCommandModule().systemCommands ?? []),
  ]);
  const group = {
    id: 'group_7',
    label: 'agent comparison',
    parentSessionId: 'here',
    waitPolicy: 'wait_all',
    taskIds: ['running', 'done', 'failed', 'missing'],
    status: 'running',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
    results: [
      { taskId: 'failed', label: 'editor', status: 'failed', error: { message: 'cannot finish' } },
      { taskId: 'done', label: 'planner', status: 'completed', summary: 'Use a queue' },
    ],
  };
  const tasks = [
    { id: 'running', status: 'waiting_permission', label: 'audit', currentAction: 'Read' },
    { id: 'done', status: 'completed', label: 'planner' },
    {
      id: 'failed',
      status: 'failed',
      label: 'editor',
      worktreePath: '/repo/kept',
      branchName: 'worker/1',
      worktreeStatus: ' M edited.ts\n?? new.ts',
      worktreeNextAction: 'Review manually.',
    },
  ].map((task) => ({ ...task, kind: 'agent', parentSessionId: 'here' }));
  const snapshots = {
    listBackgroundJobGroups: () => [group],
    getBackgroundTask: (id: string) => tasks.find((task) => task.id === id),
    listAgentJobs: () => tasks,
  };

  it('shows a group in launch order without starting, waiting, reading or changing a task', async () => {
    const forbidden = vi.fn(() => {
      throw new Error('unexpected effect');
    });
    const host = createMockSession({
      ...snapshots,
      spawnAgentJob: forbidden,
      waitBackgroundJobGroup: forbidden,
      readBackgroundTaskLog: forbidden,
    });
    const result = await executor.execute('agent', host, 'status group_7');
    expect(forbidden).not.toHaveBeenCalled();
    expect(result?.success).toBe(true);
    expect(result?.message).toContain('1/4 completed, 1 failed, 0 cancelled, 2 pending');
    expect(result?.data?.summary).toMatchObject({
      lines: [
        expect.stringContaining('[waiting_permission] audit running'),
        expect.stringContaining('[completed] planner done: Use a queue'),
        expect.stringContaining('[failed] editor failed: cannot finish'),
        expect.stringContaining('[unavailable] missing'),
      ],
    });
    for (const field of [
      'Read',
      'worktree=/repo/kept',
      'branch=worker/1',
      'edited.ts',
      'new.ts',
      'Review manually.',
      '/agent read done',
    ]) {
      expect(result?.message).toContain(field);
    }
  });

  it('lists each group, routes missing groups to the directory and accepts no extra argument', async () => {
    const spawnAgentJob = vi.fn();
    const host = createMockSession({
      ...snapshots,
      spawnAgentJob,
      listBackgroundJobGroups: () => [group, { ...group, id: 'group_8' }],
    });
    const result = await executor.execute('agent', host, 'status');
    expect(result?.message).toContain('/agent status group_7');
    expect(result?.message).toContain('/agent status group_8');
    expect(result?.message).toContain('agent comparison');
    expect(await executor.execute('agent', host, 'status missing')).toMatchObject({
      success: false,
      message: expect.stringContaining('/agent status'),
    });
    expect((await executor.execute('agent', host, 'status a b'))?.success).toBe(false);
    expect(spawnAgentJob).not.toHaveBeenCalled();
  });

  it('keeps completed handoff evidence when the group was collected by wait', async () => {
    const host = createMockSession({ ...snapshots, waitBackgroundJobGroup: async () => group });
    const result = await executor.execute('agent', host, 'wait group_7');
    expect(result?.message).toContain('worktree=/repo/kept');
    expect(result?.message).toContain('Review manually.');
  });

  it('redacts the sealed transcript and omits live read hints for a restored group', async () => {
    const restored = {
      ...group,
      results: [
        {
          taskId: 'done',
          label: 'planner',
          status: 'completed',
          summary: 'Still here',
          outputRef: '/private/log.jsonl',
          transcriptSealed: true,
        },
      ],
    };
    const host = createMockSession({
      ...snapshots,
      listAgentJobs: () => [],
      listBackgroundJobGroups: () => [restored],
      waitBackgroundJobGroup: async () => restored,
    });
    for (const command of ['status group_7', 'wait group_7']) {
      const result = await executor.execute('agent', host, command);
      expect(result?.message).toContain('Still here');
      expect(result?.message).toContain('sealed log');
      expect(JSON.stringify(result)).not.toMatch(/jsonl|\/agent read/u);
    }
  });

  it('shows empty and unavailable directories without starting a job', async () => {
    const spawnAgentJob = vi.fn();
    const empty = createMockSession({ spawnAgentJob, listBackgroundJobGroups: () => [] });
    expect((await executor.execute('agent', empty, 'status'))?.message).toContain(
      '/agent parallel',
    );
    const unavailable = createMockSession({ spawnAgentJob });
    expect(await executor.execute('agent', unavailable, 'status')).toMatchObject({
      success: false,
      message: expect.stringContaining('/agent list'),
    });
    expect(spawnAgentJob).not.toHaveBeenCalled();
  });

  it('does not mix in a task or log action owned by another session', async () => {
    const foreign = { ...tasks[2], parentSessionId: 'elsewhere', worktreePath: '/external' };
    const host = createMockSession({
      ...snapshots,
      getBackgroundTask: () => foreign,
      listAgentJobs: () => [foreign],
    });
    const result = await executor.execute('agent', host, 'status group_7');
    expect(result?.message).not.toContain('/external');
    expect(result?.message).not.toContain('/agent read failed');
    expect(result?.message).toContain('cannot finish');
  });

  it('keeps started jobs reachable if the group cannot be registered', async () => {
    const host = createMockSession({
      createBackgroundJobGroup: () => {
        throw new Error('group unavailable');
      },
      spawnAgentJob: vi
        .fn()
        .mockResolvedValueOnce({ id: 'a', label: 'one' })
        .mockResolvedValueOnce({ id: 'b', label: 'two' }),
    });
    const result = await executor.execute('agent', host, 'parallel one:build two:test');
    expect(result?.success).toBe(false);
    expect(result?.message).toContain('group unavailable');
    expect(result?.message).toContain('/agent read a');
    expect(result?.message).toContain('/agent read b');
  });
});
