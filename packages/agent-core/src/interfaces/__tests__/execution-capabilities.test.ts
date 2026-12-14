import { describe, expect, it } from 'vitest';

import { ConversationAgent } from '../../core/conversation-agent';
import type { TAgentExecutionConfig } from '../agent';
import { createScriptedManagedProvider } from '../../testing/scripted-managed-provider';
import { createScriptedProvider } from '../../testing/scripted-provider';
import { FunctionTool } from '../../tool-registry';
import {
  isExecutionControlError,
  prioritizeExecutionError,
} from '../../utils/execution-control-error';
import { ExecutionRecoveryError } from '../../utils/execution-recovery-error';
import { ExecutionSuspendedError } from '../../utils/execution-suspended-error';
import {
  ExecutionCapabilityError,
  ManagedProtocolError,
  ManagedTurnRefusedError,
  executionCapabilities,
  isExecutionCapabilities,
  modelStepProvider,
  requireCapability,
} from '../execution-capabilities';
import type { TExecutionCapability } from '../execution-capabilities';

const CAPABILITIES: readonly TExecutionCapability[] = [
  'modelRequests',
  'requestOptions',
  'replyStreaming',
  'compaction',
  'reconfiguration',
  'parkedApprovals',
];

const chat = () => createScriptedProvider([{ text: 'answer' }]).provider;
const managed = (options?: Parameters<typeof createScriptedManagedProvider>[1]) =>
  createScriptedManagedProvider([], options).provider;

describe('executionCapabilities', () => {
  it('answers true to all six facts and history continuation for a chat provider', () => {
    expect(executionCapabilities(chat())).toEqual({
      modelRequests: true,
      requestOptions: true,
      replyStreaming: true,
      compaction: true,
      reconfiguration: true,
      parkedApprovals: true,
      continuation: 'history',
    });
  });

  it.each([
    ['a provider that never continues', undefined, undefined, 'none'],
    ['a live process', 'live-process', undefined, 'live'],
    ['a live process that restarts from a checkpoint', 'live-process', true, 'restartable'],
  ] as const)('reads the continuation of %s as %s', (_label, continuation, restart, expected) => {
    const answer = executionCapabilities(
      managed({
        ...(continuation === undefined ? {} : { continuation }),
        ...(restart === undefined ? {} : { restartFromCheckpoint: restart }),
      }),
    );
    expect(answer).toEqual({
      modelRequests: false,
      requestOptions: false,
      replyStreaming: false,
      compaction: false,
      reconfiguration: false,
      parkedApprovals: false,
      continuation: expected,
    });
  });

  it('is plain data that survives a JSON round trip and is recognised as such', () => {
    const answer = executionCapabilities(managed({ continuation: 'live-process' }));
    expect(isExecutionCapabilities(JSON.parse(JSON.stringify(answer)))).toBe(true);
    expect(isExecutionCapabilities({ ...answer, continuation: 'sometimes' })).toBe(false);
    expect(isExecutionCapabilities({ ...answer, compaction: 'yes' })).toBe(false);
    expect(isExecutionCapabilities(null)).toBe(false);
  });
});

describe('requireCapability', () => {
  it.each(CAPABILITIES)('lets a chat provider use %s', (capability) => {
    expect(() => requireCapability(chat(), capability, 'a use')).not.toThrow();
  });

  it.each(CAPABILITIES)('refuses a managed provider %s and names the use', (capability) => {
    const provider = managed({ name: 'native' });
    let refusal: unknown;
    try {
      requireCapability(provider, capability, 'a named use');
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(ExecutionCapabilityError);
    expect(refusal).toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      category: 'user',
      recoverable: false,
      provider: 'native',
      capability,
      use: 'a named use',
    });
    expect((refusal as Error).message).toContain(capability);
    expect((refusal as Error).message).toContain('a named use');
  });

  it('narrows to a chat provider only when it answers model requests', () => {
    const provider = chat();
    expect(modelStepProvider(provider, 'a use')).toBe(provider);
    expect(() => modelStepProvider(managed(), 'a title')).toThrow(
      expect.objectContaining({ capability: 'modelRequests', use: 'a title' }),
    );
  });
});

describe('every capability is refused at its real entry point', () => {
  const NAME = 'native';
  const messages = [
    {
      id: 'user-1',
      role: 'user' as const,
      content: 'hi',
      state: 'complete' as const,
      timestamp: new Date(),
    },
  ];
  // The journal is never read: the refusal comes before any resume work starts.
  const resumeBase = { executionId: 'execution-1', journal: {} as never };

  // Core has no compaction call site in this slice, so that capability has no row here; the
  // direct requireCapability table above still exercises it.
  const ENTRY_POINTS: ReadonlyArray<
    readonly [
      TExecutionCapability,
      string,
      (agent: ConversationAgent, config: TAgentExecutionConfig) => unknown,
    ]
  > = [
    [
      'modelRequests',
      'sideCall',
      (agent) => agent.sideCall('a-purpose', { messages, options: {} }),
    ],
    [
      'requestOptions',
      'assertManagedRunSupported',
      (agent) => agent.assertManagedRunSupported({ ephemeralSystemContext: 'recalled' }),
    ],
    ['replyStreaming', 'runStream', (agent) => agent.runStream('hi').next()],
    ['reconfiguration', 'configure', (agent, config) => agent.configure(config)],
    ['parkedApprovals', 'resume', (agent) => agent.resume(resumeBase)],
    [
      'parkedApprovals',
      'resumeToolCalls',
      (agent) => agent.resumeToolCalls({ ...resumeBase, callId: 'call-1' }),
    ],
  ];

  it.each(ENTRY_POINTS)(
    'refuses %s from %s without running the managed provider',
    async (capability, _entry, invoke) => {
      const scripted = createScriptedManagedProvider([], { name: NAME });
      const config: TAgentExecutionConfig = {
        name: 'managed-entry-points',
        aiProviders: [scripted.provider],
        defaultModel: { provider: NAME, model: 'm' },
      };
      const agent = new ConversationAgent(config);
      try {
        let refusal: unknown;
        try {
          await invoke(agent, config);
        } catch (error) {
          refusal = error;
        }
        expect(refusal).toBeInstanceOf(ExecutionCapabilityError);
        expect(refusal).toMatchObject({
          code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
          provider: NAME,
          capability,
        });
        expect(scripted.runs).toEqual([]);
      } finally {
        await agent.destroy();
      }
    },
  );
});

describe('managed errors', () => {
  it('carry their stable codes and fields', () => {
    expect(new ManagedProtocolError('native', 'one frame at a time')).toMatchObject({
      code: 'MANAGED_PROTOCOL_VIOLATION',
      category: 'provider',
      recoverable: false,
      provider: 'native',
      rule: 'one frame at a time',
    });
    expect(new ManagedTurnRefusedError('native', 'connection-ended')).toMatchObject({
      code: 'MANAGED_TURN_REFUSED',
      category: 'provider',
      recoverable: false,
      provider: 'native',
      reason: 'connection-ended',
    });
  });

  it('are execution control errors, ranked from unknown effects down to waiting', () => {
    const capability = new ExecutionCapabilityError('p', 'requestOptions', 'a use');
    const protocol = new ManagedProtocolError('p', 'rule');
    const refused = new ManagedTurnRefusedError('p', 'provider');
    const recovery = new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', 'recover');
    const waiting = new ExecutionSuspendedError([]);
    for (const error of [capability, protocol, refused]) {
      expect(isExecutionControlError(error)).toBe(true);
    }
    expect(prioritizeExecutionError(protocol, recovery)).toBe(recovery);
    expect(prioritizeExecutionError(refused, protocol)).toBe(protocol);
    expect(prioritizeExecutionError(capability, refused)).toBe(refused);
    expect(prioritizeExecutionError(refused, capability)).toBe(refused);
    expect(prioritizeExecutionError(waiting, capability)).toBe(capability);
  });

  it('propagates a capability refusal raised in a tool body without a tool failure', async () => {
    const refusal = new ExecutionCapabilityError('native', 'requestOptions', 'a tool request');
    const scripted = createScriptedProvider([
      { toolCalls: [{ name: 'refusing', args: {} }] },
      { text: 'never reached' },
    ]);
    const agent = new ConversationAgent({
      name: 'refusal-in-tool',
      aiProviders: [scripted.provider],
      defaultModel: { provider: scripted.provider.name, model: 'test-model' },
      tools: [
        new FunctionTool(
          {
            name: 'refusing',
            description: 'raises a capability refusal',
            parameters: { type: 'object', properties: {} },
          },
          async () => {
            throw refusal;
          },
        ),
      ],
    });
    try {
      await expect(agent.run('go')).rejects.toBe(refusal);
      expect(agent.getHistory().filter((message) => message.role === 'tool')).toEqual([]);
      expect(scripted.requests).toHaveLength(1);
    } finally {
      await agent.destroy();
    }
  });
});
