import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { describe, expect, it } from 'vitest';

import { buildServeSessionOptions } from '../serve-mode.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

describe('serve and MCP provider recovery guidance', () => {
  it('preserves host model identifiers in both served modes', () => {
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
      promptFileReferenceTag: 'acme_files',
      modelCommandToolPrefix: 'acme_command_',
      observerFailureWarningCode: 'ACME_BACKGROUND_OBSERVER_FAILURE',
      subagentHookEnvironmentNames: { agentId: 'ACME_AGENT_ID', agentType: 'ACME_AGENT_TYPE' },
      commandHookShell: '/bin/bash',
    } as never);

    expect(options.promptFileReferenceTag).toBe('acme_files');
    expect(options.modelCommandToolPrefix).toBe('acme_command_');
    expect(options.observerFailureWarningCode).toBe(
      'ACME_BACKGROUND_OBSERVER_FAILURE',
    );
    expect(options.subagentHookEnvironmentNames).toEqual({
      agentId: 'ACME_AGENT_ID',
      agentType: 'ACME_AGENT_TYPE',
    });
    expect('commandHookShell' in options && options.commandHookShell).toBe('/bin/bash');
  });

  it('preserves the product guidance in the session options both modes use', () => {
    const providerErrorGuidance = { authentication: 'Configure product A.' };
    const options = buildServeSessionOptions({ providerOptions: { provider: {} as never }, host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
      providerErrorGuidance,
    } as never);

    expect(options.providerErrorGuidance).toBe(providerErrorGuidance);
  });

  it('forwards the provider and its execution to every session the runtime builds, by reference', () => {
    const provider = { name: 'managed' } as never;
    const execution = {
      journals: { forSession: () => undefined },
      helperProvider: { name: 'helper' },
      providerOwnership: 'borrowed',
    } as never;
    const options = buildServeSessionOptions({
      providerOptions: { provider, execution },
      host: testHost,
      productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
    } as never);

    expect(options.provider).toBe(provider);
    expect(options.execution).toBe(execution);
  });

  it('forwards no execution when the run composed none', () => {
    const options = buildServeSessionOptions({
      providerOptions: { provider: { name: 'model-step' } as never },
      host: testHost,
      productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
    } as never);

    expect('execution' in options).toBe(false);
  });
});
