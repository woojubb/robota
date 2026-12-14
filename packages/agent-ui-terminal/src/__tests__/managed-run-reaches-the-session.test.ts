/**
 * A managed provider and its execution value reach the session as the seam's own object. The render
 * projection copies field by field, so what it must carry is the seam's two fields and no more: the
 * terminal's options ARE the seam's type, and what a host passes arrives by reference.
 */

import { describe, expect, it } from 'vitest';

import { toChannelOptions } from '../render.js';
import { buildTuiSessionOptions } from '../tui-session-options.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IAIProvider, IManagedRunProvider } from '@robota-sdk/agent-core';
import type {
  IManagedSessionExecutionOptions,
  TSessionProviderOptions,
} from '@robota-sdk/agent-framework';
import type { IRenderOptions } from '../render.js';
import type { ITuiInteractionChannelOptions } from '../tui-channel-options.js';

const testHost = createTestFrameworkHost();

const managed = { kind: 'managed-run', name: 'managed' } as unknown as IManagedRunProvider;
const modelStep = { name: 'model-step' } as unknown as IAIProvider;
const journals = { name: 'journals' } as unknown as IManagedSessionExecutionOptions['journals'];
const cliAdapter = {} as unknown as IRenderOptions['cliAdapter'];
const helper = { name: 'helper' } as unknown as IAIProvider;

describe('the terminal options are the seam type', () => {
  it('accept what the seam accepts and refuse what it refuses', () => {
    const base = { host: testHost, cwd: '/work', cliAdapter };
    const run: IRenderOptions = {
      ...base,
      provider: managed,
      execution: { journals, helperProvider: helper, providerOwnership: 'borrowed' },
    };
    // @ts-expect-error a managed provider cannot run without its journals
    const noJournals: IRenderOptions = { ...base, provider: managed };
    const beside: ITuiInteractionChannelOptions = {
      ...base,
      provider: modelStep,
      // @ts-expect-error a model-step provider runs its own side requests
      execution: { helperProvider: helper },
    };
    const seams: TSessionProviderOptions[] = [run, {} as ITuiInteractionChannelOptions];
    expect([run, noJournals, beside, ...seams]).toHaveLength(5);
  });
});

describe('a managed run on the interactive terminal', () => {
  it('carries the provider and the execution object by reference into the channel and the session', () => {
    const execution = { journals, helperProvider: helper, providerOwnership: 'borrowed' as const };
    const options: IRenderOptions = {
      host: testHost,
      cwd: '/work',
      cliAdapter,
      provider: managed,
      execution,
    };

    const channel = toChannelOptions(options);

    expect(channel.provider).toBe(managed);
    expect(channel.execution).toBe(execution);
    const session = buildTuiSessionOptions(channel);
    expect(session.provider).toBe(managed);
    expect(session.execution).toBe(execution);
    expect('executionJournals' in session).toBe(false);
    expect('helperProvider' in session).toBe(false);
    expect('providerOwnership' in session).toBe(false);
  });

  it('adds no execution key when the run carries none', () => {
    const channel = toChannelOptions({
      host: testHost,
      cwd: '/work',
      cliAdapter,
      provider: modelStep,
    });

    expect('execution' in channel).toBe(false);
    expect('execution' in buildTuiSessionOptions(channel)).toBe(false);
  });
});
