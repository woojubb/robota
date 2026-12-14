import { describe, expect, expectTypeOf, it } from 'vitest';

import { ConversationAgent } from '../../core/conversation-agent';
import type {
  IManagedRunOptions,
  IRunOptions,
  TAgentExecutionConfig,
} from '../../interfaces/agent';
import { createScriptedManagedProvider } from '../../testing/scripted-managed-provider';
import {
  assertManagedOptions,
  MANAGED_AGENT_CONFIG,
  MANAGED_MODEL_CONFIG,
  MANAGED_RUN_OPTIONS,
} from '../execution-managed-preflight';

const provider = createScriptedManagedProvider([], { name: 'native' }).provider;

describe('option tables are total', () => {
  it('fail the type check when a key has no entry', () => {
    // Each line adds one invented key to the type a table covers; the table cannot cover it.
    // @ts-expect-error a run option without a rule
    MANAGED_RUN_OPTIONS satisfies Record<keyof (IRunOptions & { invented?: true }), unknown>;
    // @ts-expect-error an agent configuration key without a rule
    MANAGED_AGENT_CONFIG satisfies Record<
      keyof (TAgentExecutionConfig & { invented?: true }),
      unknown
    >;
    // @ts-expect-error a default-model key without a rule
    MANAGED_MODEL_CONFIG satisfies Record<
      keyof (TAgentExecutionConfig['defaultModel'] & { invented?: true }),
      unknown
    >;
    MANAGED_RUN_OPTIONS satisfies Record<keyof IRunOptions, unknown>;
    expect(Object.keys(MANAGED_RUN_OPTIONS)).toContain('ephemeralSystemContext');
  });
});

describe('the managed run options', () => {
  it('are exactly the options the table honours', () => {
    type THonoured = {
      [K in keyof typeof MANAGED_RUN_OPTIONS]: (typeof MANAGED_RUN_OPTIONS)[K] extends 'honoured'
        ? K
        : never;
    }[keyof typeof MANAGED_RUN_OPTIONS];
    expectTypeOf<keyof IManagedRunOptions>().toEqualTypeOf<THonoured>();
    expect(Object.values(MANAGED_RUN_OPTIONS).filter((rule) => rule === 'honoured')).toHaveLength(
      10,
    );
  });
});

describe('assertManagedOptions', () => {
  it('refuses an option by its own name and the capability it needs', () => {
    expect(() =>
      assertManagedOptions(provider, MANAGED_RUN_OPTIONS, { ephemeralSystemContext: 'recalled' }),
    ).toThrow(
      expect.objectContaining({
        code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
        provider: 'native',
        capability: 'requestOptions',
        use: 'ephemeralSystemContext',
      }),
    );
  });

  it('refuses an option carried in through a spread by its own name', () => {
    const base: IRunOptions = { sessionId: 'session', metadata: {} };
    const carried = { ...base, ...{ maxTokens: 100 } };
    expect(() => assertManagedOptions(provider, MANAGED_RUN_OPTIONS, carried)).toThrow(
      expect.objectContaining({ use: 'maxTokens' }),
    );
  });

  it('refuses streaming by the reply capability', () => {
    expect(() =>
      assertManagedOptions(provider, MANAGED_RUN_OPTIONS, { onTextDelta: () => {} }),
    ).toThrow(expect.objectContaining({ capability: 'replyStreaming', use: 'onTextDelta' }));
  });

  it('lets honoured options, unset options and neutral values through', () => {
    expect(() =>
      assertManagedOptions(provider, MANAGED_RUN_OPTIONS, {
        signal: new AbortController().signal,
        sessionId: 'session',
        metadata: {},
        maxSameToolInputs: 3,
        temperature: undefined,
        toolChoice: 'auto',
        maxExecutionRounds: 0,
        withholdHostedTools: false,
        allowToolOnlyCompletion: false,
      }),
    ).not.toThrow();
    expect(() =>
      assertManagedOptions(provider, MANAGED_MODEL_CONFIG, {
        provider: 'native',
        model: 'm',
        toolChoice: 'auto',
      }),
    ).not.toThrow();
    expect(() =>
      assertManagedOptions(provider, MANAGED_AGENT_CONFIG, {
        name: 'agent',
        maxExecutionRounds: 0,
        responseFormat: { type: 'text' },
      }),
    ).not.toThrow();
  });

  it.each([
    [MANAGED_RUN_OPTIONS, { toolChoice: 'required' }, 'toolChoice'],
    [MANAGED_RUN_OPTIONS, { maxExecutionRounds: 3 }, 'maxExecutionRounds'],
    [MANAGED_RUN_OPTIONS, { output: { jsonSchema: {} } }, 'output'],
    [MANAGED_MODEL_CONFIG, { temperature: 0 }, 'temperature'],
    [MANAGED_MODEL_CONFIG, { effort: 'high' }, 'effort'],
    [MANAGED_AGENT_CONFIG, { retryAttempts: 2 }, 'retryAttempts'],
    [MANAGED_AGENT_CONFIG, { timeout: 1000 }, 'timeout'],
    [MANAGED_AGENT_CONFIG, { responseFormat: { type: 'json_object' } }, 'responseFormat'],
  ] as const)('refuses a non-neutral %#', (table, value, key) => {
    expect(() => assertManagedOptions(provider, table, value)).toThrow(
      expect.objectContaining({ capability: 'requestOptions', use: key }),
    );
  });

  it('refuses a managed run that asks for a request option before any turn starts', async () => {
    const agent = new ConversationAgent({
      name: 'managed-options',
      aiProviders: [provider],
      defaultModel: { provider: provider.name, model: 'm' },
    });
    try {
      expect(() => agent.assertManagedRunSupported({ ephemeralSystemContext: 'recalled' })).toThrow(
        expect.objectContaining({ capability: 'requestOptions', use: 'ephemeralSystemContext' }),
      );
    } finally {
      await agent.destroy();
    }
  });
});
