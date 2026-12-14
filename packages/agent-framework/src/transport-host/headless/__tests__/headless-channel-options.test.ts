import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { IAIProvider, IManagedRunProvider } from '@robota-sdk/agent-core';
import type { IManagedSessionExecutionOptions } from '../../../assembly/session-provider-options.js';

const sessionCtorSpy = vi.fn();

vi.mock('../../../runtime/runtime-host.js', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../../runtime/runtime-host.js')>();

  class FakeInteractiveSession {
    private readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();

    constructor(options: unknown) {
      sessionCtorSpy(options);
    }

    on(event: string, handler: (...args: unknown[]) => void): void {
      const list = this.listeners.get(event) ?? [];
      list.push(handler);
      this.listeners.set(event, list);
    }

    off(): void {}

    async submit(): Promise<void> {
      const result = {
        response: 'ok',
        history: [],
        toolSummaries: [],
        contextState: {},
      };
      for (const handler of this.listeners.get('complete') ?? []) {
        handler(result);
      }
    }

    getSession(): { getSessionId: () => string } {
      return { getSessionId: () => 'test-session' };
    }

    async shutdown(): Promise<void> {}
  }

  // Construction flows through buildRuntimeSession (wraps InteractiveSession in agent-framework).
  return {
    ...mod,
    InteractiveSession: FakeInteractiveSession,
    buildRuntimeSession: (options: unknown) => new FakeInteractiveSession(options),
  };
});

import { HeadlessInteractionChannel } from '../HeadlessInteractionChannel.js';
import { createNodeHostContributionSource } from '../../../contributions/node-host-contribution-source.js';
import { createTestFrameworkHost } from '../../../testing/framework-host.js';
import type { IHeadlessInteractionChannelOptions } from '../HeadlessInteractionChannel.js';
import type { IHeadlessOutput } from '../headless-runner.js';

/** The streams a Node composition root hands the headless channel. */
const processOutput: IHeadlessOutput = { stdout: process.stdout, stderr: process.stderr };

const testHost = createTestFrameworkHost();

describe('HeadlessInteractionChannel session options', () => {
  beforeEach(() => {
    sessionCtorSpy.mockClear();
  });

  it('requires the host to provide shell execution instead of using a framework process default', () => {
    expect(
      () =>
        new HeadlessInteractionChannel({
          host: testHost,
          cwd: process.cwd(),
          provider: {} as IAIProvider,
          output: processOutput,
          outputFormat: 'text',
        } as IHeadlessInteractionChannelOptions),
    ).toThrow('Headless shell execution must be provided by the host.');
  });

  it('forwards product provider recovery guidance to the live session', async () => {
    const providerErrorGuidance = { authentication: 'Configure product A.' };
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      providerErrorGuidance,
      output: processOutput,
      outputFormat: 'text',
      shellExec: () => '',
    });

    await channel.run('hello');

    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({ providerErrorGuidance });
  });

  it('forwards the Node host live trace port to a print session', async () => {
    const livePromptTrace = { enqueue: vi.fn() };
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(), provider: {} as IAIProvider, output: processOutput,
      outputFormat: 'text',
      shellExec: () => '', livePromptTrace,
    });
    await channel.run('hello');
    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({ livePromptTrace });
  });

  it("forwards the host's edit checkpoint store, so a print run's edits can be rewound", async () => {
    const editCheckpointStore = {} as NonNullable<
      IHeadlessInteractionChannelOptions['editCheckpointStore']
    >;
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      shellExec: () => '',
      editCheckpointStore,
    });
    await channel.run('hello');
    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({ editCheckpointStore });
  });

  it('forwards the execution value by reference, and adds no execution key without one', async () => {
    const provider = { kind: 'managed-run', name: 'managed' } as unknown as IManagedRunProvider;
    const execution: IManagedSessionExecutionOptions = {
      journals: {} as IManagedSessionExecutionOptions['journals'],
      helperProvider: {} as IAIProvider,
      providerOwnership: 'borrowed',
    };
    const base = {
      host: testHost,
      cwd: process.cwd(),
      output: processOutput,
      outputFormat: 'text' as const,
      shellExec: () => '',
    };

    await new HeadlessInteractionChannel({ ...base, provider, execution }).run('hi');
    const first = sessionCtorSpy.mock.calls[0]?.[0] as { provider: unknown; execution: unknown };
    expect(first.provider).toBe(provider);
    expect(first.execution).toBe(execution);
    expect('executionJournals' in first).toBe(false);

    await new HeadlessInteractionChannel({ ...base, provider: {} as IAIProvider }).run('hi');
    const bare = sessionCtorSpy.mock.calls[1]?.[0] as Record<string, unknown>;
    expect('execution' in bare).toBe(false);
  });

  it('forwards host model identifiers to the live session', async () => {
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      promptFileReferenceTag: 'acme_files',
      modelCommandToolPrefix: 'acme_command_',
      subagentHookEnvironmentNames: { agentId: 'ACME_AGENT_ID' },
      observerFailureWarningCode: 'ACME_BACKGROUND_OBSERVER_FAILURE',
      commandHookShell: '/bin/bash',
      output: processOutput,
      outputFormat: 'text',
      shellExec: () => '',
    });
    await channel.run('hello');
    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({
      promptFileReferenceTag: 'acme_files',
      modelCommandToolPrefix: 'acme_command_',
      subagentHookEnvironmentNames: { agentId: 'ACME_AGENT_ID' },
      observerFailureWarningCode: 'ACME_BACKGROUND_OBSERVER_FAILURE',
      commandHookShell: '/bin/bash',
    });
  });

  it('forwards the host-owned shell adapter to the live session unchanged', async () => {
    const shellExec = vi.fn(() => 'host result');
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      shellExec,
    });

    await channel.run('hello');

    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({ shellExec });
  });

  it('forwards the host-selected skill roots and sources to the live session', async () => {
    const contributionSources = [createNodeHostContributionSource(process.cwd())];
    const skillRoots = [{ root: 'custom/skills', kind: 'skills' as const }];
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      contributionSources,
      skillRoots,
      output: processOutput,
      outputFormat: 'text',
      shellExec: () => '',
    });

    await channel.run('hello');

    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({
      contributionSources,
      skillRoots,
    });
  });

  it('passes deniedTools through to the InteractiveSession options', async () => {
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      allowedTools: ['Read'],
      deniedTools: ['Bash', 'Glob'],
      shellExec: () => '',
    });
    await channel.run('hello');
    expect(sessionCtorSpy).toHaveBeenCalledTimes(1);
    const options = sessionCtorSpy.mock.calls[0]?.[0] as {
      allowedTools?: string[];
      deniedTools?: string[];
    };
    expect(options.allowedTools).toEqual(['Read']);
    expect(options.deniedTools).toEqual(['Bash', 'Glob']);
  });

  it('passes resumeSessionId and forkSession through to the InteractiveSession options', async () => {
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      resumeSessionId: 'session_prior_abc',
      forkSession: true,
      shellExec: () => '',
    });
    await channel.run('hello');
    expect(sessionCtorSpy).toHaveBeenCalledTimes(1);
    const options = sessionCtorSpy.mock.calls[0]?.[0] as {
      resumeSessionId?: string;
      forkSession?: boolean;
    };
    expect(options.resumeSessionId).toBe('session_prior_abc');
    expect(options.forkSession).toBe(true);
  });

  it('omits resume fields when not provided', async () => {
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      shellExec: () => '',
    });
    await channel.run('hello');
    const options = sessionCtorSpy.mock.calls[0]?.[0] as {
      resumeSessionId?: string;
      forkSession?: boolean;
    };
    expect(options.resumeSessionId).toBeUndefined();
    expect(options.forkSession).toBeUndefined();
  });

  it('forwards an explicit model override to the session options', async () => {
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      model: 'claude-nonexistent-model-core020',
      shellExec: () => '',
    });
    await channel.run('hello');
    expect(sessionCtorSpy).toHaveBeenCalledTimes(1);
    const options = sessionCtorSpy.mock.calls[0]?.[0] as { model?: string };
    // The requested model must reach the session verbatim — not be silently swapped for a default.
    expect(options.model).toBe('claude-nonexistent-model-core020');
  });

  it('omits model when not provided (session resolves from config, no substitution)', async () => {
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      shellExec: () => '',
    });
    await channel.run('hello');
    const options = sessionCtorSpy.mock.calls[0]?.[0] as { model?: string };
    expect(options.model).toBeUndefined();
  });

  it('forwards the resolved organization policy unchanged to the session', async () => {
    const orgPolicy = { blockedCommands: ['clear'], adminContact: 'ops@example.test' };
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      orgPolicy,
      shellExec: () => '',
    } as never);

    await channel.run('hello');

    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({ orgPolicy });
  });

  it('preserves print preset generation and prompt capabilities at the session boundary', async () => {
    const responseFormat = { type: 'json_object' as const };
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      temperature: 0.37,
      maxOutputTokens: 481,
      language: 'ko',
      presetSystemPrompt: 'Preset seed',
      responseFormat,
      shellExec: () => '',
    });

    await channel.run('hello');

    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({
      temperature: 0.37,
      maxOutputTokens: 481,
      language: 'ko',
      presetSystemPrompt: 'Preset seed',
      responseFormat,
    });
  });

  it('hands the product prompt sections to the session beside the preset prompt seed', async () => {
    const productSections = [{ id: 'product-core', content: 'Product core' }];
    const channel = new HeadlessInteractionChannel({
      host: testHost,
      cwd: process.cwd(),
      provider: {} as IAIProvider,
      output: processOutput,
      outputFormat: 'text',
      presetSystemPrompt: 'Preset seed',
      productSections,
      shellExec: () => '',
    });

    await channel.run('hello');

    expect(sessionCtorSpy.mock.calls[0]?.[0]).toMatchObject({
      presetSystemPrompt: 'Preset seed',
      productSections,
    });
  });
});
