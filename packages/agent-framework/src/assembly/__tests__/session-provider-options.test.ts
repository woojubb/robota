import { describe, expect, it } from 'vitest';

import { buildCreateSessionOptions } from '../../interactive/create-session-projection.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { sessionProviderOptions } from '../session-provider-options.js';

import type { IAIProvider, IManagedRunProvider } from '@robota-sdk/agent-core';
import type { IExecutionJournalStore } from '@robota-sdk/agent-session';
import type { IHeadlessInteractionChannelOptions } from '../../transport-host/headless/HeadlessInteractionChannel.js';
import type { ICreateSessionProjectionDeps } from '../../interactive/create-session-projection.js';
import type {
  IInitOptions,
  IInteractiveSessionInjectedOptions,
  IInteractiveSessionStandardOptions,
} from '../../interactive/interactive-session-options.js';
import type { ICreateSessionOptions } from '../create-session-types.js';
import type { TSessionProviderOptions } from '../session-provider-options.js';

const modelStep = { name: 'model-step' } as unknown as IAIProvider;
const managed = { kind: 'managed-run', name: 'managed' } as unknown as IManagedRunProvider;
const journals = {} as IExecutionJournalStore;
const helper = { name: 'helper' } as unknown as IAIProvider;

describe('the execution value types', () => {
  it('compose a model-step provider with or without a journal store, and a managed run with its store', () => {
    const plain: TSessionProviderOptions = { provider: modelStep };
    const kept: TSessionProviderOptions = {
      provider: modelStep,
      execution: { journals, providerOwnership: 'borrowed' },
    };
    const run: TSessionProviderOptions = {
      provider: managed,
      execution: { journals, helperProvider: helper, providerOwnership: 'borrowed' },
    };
    expect([plain, kept, run]).toHaveLength(3);
  });

  it('refuse, at compile time, a managed provider without a journal store', () => {
    // @ts-expect-error a managed provider cannot run without its journals
    const noExecution: TSessionProviderOptions = { provider: managed };
    // @ts-expect-error the managed arm's execution requires `journals`
    const noJournals: TSessionProviderOptions = { provider: managed, execution: {} };
    expect([noExecution, noJournals]).toHaveLength(2);
  });

  it('refuse, at compile time, a helper beside a model-step provider', () => {
    // @ts-expect-error a model-step provider runs its own side requests
    const beside: TSessionProviderOptions = {
      provider: modelStep,
      execution: { journals, helperProvider: helper },
    };
    expect(beside).toBeDefined();
  });

  it('are the same two fields at every layer that carries them', () => {
    // A layer that re-declared `provider` or `execution` beside the seam would not be assignable to it.
    const layers: TSessionProviderOptions[] = [
      {} as IInteractiveSessionStandardOptions,
      {} as IInitOptions,
      {} as ICreateSessionOptions,
      {} as IHeadlessInteractionChannelOptions,
    ];
    expect(layers).toHaveLength(4);
    // A hand-built injected Session names no provider, or the seam in full.
    const injected: Pick<IInteractiveSessionInjectedOptions, 'provider' | 'execution'>[] = [
      {},
      { provider: modelStep },
      { provider: managed, execution: { journals } },
    ];
    expect(injected).toHaveLength(3);
  });

  it('keep the old per-layer fields out of every layer', () => {
    const gone = (
      layer: [
        Extract<
          | keyof IInteractiveSessionStandardOptions
          | keyof IInteractiveSessionInjectedOptions
          | keyof IInitOptions
          | keyof ICreateSessionOptions
          | keyof IHeadlessInteractionChannelOptions,
          'executionJournals' | 'helperProvider' | 'providerOwnership' | 'journalSource'
        >,
      ] extends [never]
        ? true
        : false,
    ) => layer;
    expect(gone(true)).toBe(true);
  });
});

describe('sessionProviderOptions', () => {
  it('carries the provider and the execution object on by reference', () => {
    const execution = { journals, helperProvider: helper };
    const carried = sessionProviderOptions({ provider: managed, execution, ignored: 1 } as never);
    expect(carried.provider).toBe(managed);
    expect(carried.execution).toBe(execution);
    expect(Object.keys(carried).sort()).toEqual(['execution', 'provider']);
  });

  it('adds no execution key when the options carry none', () => {
    const carried = sessionProviderOptions({ provider: modelStep });
    expect(carried.provider).toBe(modelStep);
    expect('execution' in carried).toBe(false);
  });

  it('reaches the create-session options with the same execution object', () => {
    const execution = { journals, providerOwnership: 'borrowed' as const };
    const built = buildCreateSessionOptions(
      {
        host: createTestFrameworkHost(),
        cwd: '/w',
        provider: modelStep,
        execution,
      } as unknown as IInitOptions,
      {
        mergedConfig: { provider: { name: 'test', model: 'test-model' } } as never,
        cwd: '/w',
        context: {} as ICreateSessionProjectionDeps['context'],
        projectInfo: {} as ICreateSessionProjectionDeps['projectInfo'],
        sessionId: 'session',
        contextCapacityHint: undefined,
        contributionSources: [],
        skillRoots: [],
      },
    );
    expect(built.provider).toBe(modelStep);
    expect(built.execution).toBe(execution);
    expect('executionJournals' in built).toBe(false);
    expect('helperProvider' in built).toBe(false);
    expect('providerOwnership' in built).toBe(false);
  });
});
