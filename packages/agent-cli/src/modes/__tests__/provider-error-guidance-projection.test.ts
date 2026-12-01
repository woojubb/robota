import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { describe, expect, it } from 'vitest';

import { buildServeSessionOptions } from '../serve-mode.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

const testHost = createTestFrameworkHost();

describe('serve and MCP provider recovery guidance', () => {
  it('preserves host model identifiers in both served modes', () => {
    const options = buildServeSessionOptions({ host: testHost,productRuntime: createTestProductRuntime(),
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
    const options = buildServeSessionOptions({ host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
      providerErrorGuidance,
    } as never);

    expect(options.providerErrorGuidance).toBe(providerErrorGuidance);
  });

  it('forwards the managed-run journal and helper provider to every session the runtime builds', () => {
    const executionJournals = { forSession: () => undefined } as never;
    const helperProvider = { name: 'helper' } as never;
    const options = buildServeSessionOptions({ host: testHost,productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
      executionJournals,
      helperProvider,
    } as never);

    expect('executionJournals' in options && options.executionJournals).toBe(executionJournals);
    expect('helperProvider' in options && options.helperProvider).toBe(helperProvider);
  });

  it('forwards provider ownership, so a session never closes the provider the run shares', () => {
    const options = buildServeSessionOptions({
      host: testHost,
      productRuntime: createTestProductRuntime(),
      cwd: '/work',
      args: { noSessionPersistence: true } as never,
      preset: {},
      providerOwnership: 'borrowed',
    } as never);

    expect(options).toHaveProperty('providerOwnership', 'borrowed');
  });
});
