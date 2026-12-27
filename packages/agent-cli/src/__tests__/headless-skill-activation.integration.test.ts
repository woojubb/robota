import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { InteractiveSession, WorkspaceTrustService } from '@robota-sdk/agent-framework';
import { createNodeHostContributionSource } from '@robota-sdk/agent-framework/node';
import { createSkillsCommandModule } from '@robota-sdk/agent-product/command';
import type {
  IResolvedConfig,
  IWorkspaceIdentity,
  IWorkspaceTrustStore,
  TInteractiveSessionOptions,
} from '@robota-sdk/agent-framework';
import { createHeadlessTransport } from '@robota-sdk/agent-framework';
import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import type { IActionRequest } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { scriptedReplies } from './helpers/scripted-replies.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { createTrustedWorkspaceProjectAccess } from './helpers/trusted-workspace-project-access.js';
import { buildCommandSetup } from '../startup/command-setup.js';
import { parseCliArgs } from '../utils/cli-args.js';

const testHost = createTestFrameworkHost();

type TStandardSessionOptions = Extract<
  TInteractiveSessionOptions,
  { cwd: string; provider: unknown }
>;
type TTestProvider = Extract<TStandardSessionOptions['provider'], { chat: unknown }>;

interface IObservedProvider {
  provider: TTestProvider;
  getChatCallCount(): number;
  getFirstCallToolNames(): string[];
  getFirstCallSkillsToolArgsDescription(): string | undefined;
  getFirstPromptContent(): string;
  getToolResultContent(): string;
}

interface IObservedPromptProvider {
  provider: TTestProvider;
  getChatCallCount(): number;
  getPromptContent(): string;
}

interface IObservedUnknownToolProvider {
  provider: TTestProvider;
  getChatCallCount(): number;
  getToolResultContent(): string;
  getForcedInstruction(): string;
  getForcedCallToolNames(): string[] | undefined;
}

async function createTrustedProjectAccess(cwd: string) {
  const root = realpathSync(cwd);
  const identity: IWorkspaceIdentity = {
    repositoryKey: `headless-skill-test:${root}`,
    displayPath: root,
    worktreeRoot: root,
  };
  const store: IWorkspaceTrustStore = {
    inspect: () => Promise.resolve({ state: 'trusted', generation: 1 }),
    grant: () => Promise.resolve({ state: 'trusted', generation: 1 }),
    revoke: () => Promise.resolve({ state: 'revoked', generation: 2 }),
  };
  return new WorkspaceTrustService({
    projectFiles: createNodeWorkspaceProjectFiles(),
    identityResolver: { resolve: () => identity },
    store,
  }).inspect(root);
}

function createTempSkill(
  cwd: string,
  name: string,
  description: string,
  body = 'Run this skill with the real skill runtime: $ARGUMENTS',
): void {
  const skillDir = join(cwd, '.agents', 'skills', name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, 'SKILL.md'),
    ['---', `name: ${name}`, `description: ${description}`, '---', body].join('\n'),
    'utf8',
  );
}

function createConfig(): IResolvedConfig {
  return {
    defaultTrustLevel: 'moderate',
    language: 'en',
    provider: {
      name: 'headless-test-provider',
      model: 'headless-test-model',
      apiKey: 'test-key',
    },
    permissions: { allow: [], deny: [] },
    env: {},
  };
}

function createSkillToolCallingProvider(): IObservedProvider {
  const { provider, requests, chatOptions } = createScriptedProvider([
    {
      toolCalls: [{ name: 'command_skills', args: { args: 'repo-writing docs/architecture.md' } }],
    },
    { text: 'Headless skill activated' },
  ]);
  const skillsTool = () => chatOptions[0]?.tools?.find((tool) => tool.name === 'command_skills');
  return {
    provider,
    getChatCallCount: () => requests.length,
    getFirstCallToolNames: () => chatOptions[0]?.tools?.map((tool) => tool.name) ?? [],
    getFirstCallSkillsToolArgsDescription: () =>
      skillsTool()?.parameters.properties['args']?.description,
    getFirstPromptContent: () => (requests[0] ?? []).map((message) => message.content).join('\n'),
    getToolResultContent: () =>
      (requests.at(-1) ?? []).find(
        (message) => message.role === 'tool' && message.name === 'command_skills',
      )?.content ?? '',
  };
}

function createPromptObservingProvider(response: string): IObservedPromptProvider {
  const { provider, requests } = scriptedReplies(response);
  return {
    provider,
    getChatCallCount: () => requests.length,
    getPromptContent: () => (requests.at(-1) ?? []).map((message) => message.content).join('\n'),
  };
}

function createUnknownToolCallingProvider(): IObservedUnknownToolProvider {
  const { provider, requests, chatOptions } = createScriptedProvider([
    { toolCalls: [{ name: 'agent', args: { prompt: 'spawn worker 1' } }] },
    { toolCalls: [{ name: 'agent', args: { prompt: 'spawn worker 2' } }] },
    { text: 'The agent tool was not executed because it is not registered.' },
  ]);
  // What the third request carried: the forced final turn, after two calls to a tool nobody registered.
  const forced = () => (requests.length >= 3 ? requests.at(-1) : undefined) ?? [];
  return {
    provider,
    getChatCallCount: () => requests.length,
    getToolResultContent: () =>
      [...forced()].reverse().find((message) => message.role === 'tool' && message.name === 'agent')
        ?.content ?? '',
    getForcedInstruction: () =>
      [...forced()].reverse().find((message) => message.role === 'user')?.content ?? '',
    getForcedCallToolNames: () =>
      requests.length >= 3 ? chatOptions.at(-1)?.tools?.map((tool) => tool.name) : undefined,
  };
}

function captureStdout(): { writes: string[]; restore(): void } {
  const writes: string[] = [];
  const originalWrite = process.stdout.write;

  process.stdout.write = ((chunk: string | Uint8Array, encodingOrCallback?: unknown) => {
    writes.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
    if (typeof encodingOrCallback === 'function') {
      encodingOrCallback();
    }
    return true;
  }) as typeof process.stdout.write;

  return {
    writes,
    restore() {
      process.stdout.write = originalWrite;
    },
  };
}

function parseJsonObject(input: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(input);
  expect(parsed).toBeTypeOf('object');
  expect(parsed).not.toBeNull();
  return parsed as Record<string, unknown>;
}

describe('headless transport skill activation integration', () => {
  let cwd: string | undefined;

  afterEach(() => {
    if (cwd) rmSync(cwd, { recursive: true, force: true });
    cwd = undefined;
  });

  it('executes model-invocable skills through the skills built-in command in a headless session', async () => {
    cwd = makeCanonicalTempDir('test-product-headless-skill-');
    createTempSkill(
      cwd,
      'repo-writing',
      'Repository writing rules',
      'Apply repository writing rules with the real skill runtime: $ARGUMENTS',
    );
    const observed = createSkillToolCallingProvider();
    const session = new InteractiveSession({
      host: testHost,
      cwd,
      provider: observed.provider,
      projectAccess: await createTrustedProjectAccess(cwd),
      config: createConfig(),
      contributionSources: [createNodeHostContributionSource(cwd)],
      skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
      permissionMode: 'bypassPermissions',
      bare: true,
      commandModules: [
        createSkillsCommandModule({
          contributionSources: [createNodeHostContributionSource(cwd)],
          skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
        }),
      ],
    });
    const stdout = captureStdout();

    try {
      const transport = createHeadlessTransport({
        output: { stdout: process.stdout, stderr: process.stderr },
        outputFormat: 'json',
        prompt: 'Use repository writing rules for docs/architecture.md',
      });

      session.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();

      const output = parseJsonObject(stdout.writes.join('').trim());
      expect(transport.getExitCode()).toBe(0);
      expect(output).toMatchObject({
        type: 'result',
        result: 'Headless skill activated',
        subtype: 'success',
      });
      expect(output['session_id']).toBeTypeOf('string');
      expect(observed.getChatCallCount()).toBe(2);
      expect(observed.getFirstCallToolNames()).toContain('command_skills');
      expect(observed.getFirstCallToolNames()).not.toContain('ExecuteCommand');
      expect(observed.getFirstCallToolNames()).not.toContain('ExecuteSkill');
      expect(observed.getFirstCallSkillsToolArgsDescription()).toContain(
        '[list | <skill-name> [args]]',
      );
      expect(observed.getFirstPromptContent()).toContain('## Built-in Commands');
      expect(observed.getFirstPromptContent()).toContain('skills [list | <skill-name> [args]]');
      expect(observed.getFirstPromptContent()).toContain('## Skills');
      expect(observed.getFirstPromptContent()).toContain(
        '- repo-writing: Repository writing rules',
      );
      expect(observed.getToolResultContent()).toContain('"success":true');
      expect(observed.getToolResultContent()).toContain('<skill name=\\"repo-writing\\">');
      expect(session.getSkillActivationEvents().map((event) => event.invocation)).toEqual([
        'model-tool',
        'model-tool',
      ]);
      expect(session.getSkillActivationEvents().map((event) => event.status)).toEqual([
        'started',
        'completed',
      ]);
    } finally {
      stdout.restore();
      await session.shutdown({
        reason: 'prompt_input_exit',
        message: 'Headless skill activation test complete',
      });
    }
  });

  it.each(['manual', 'last reply', 'managed'])('reuses a %s skill', async (source) => {
    cwd = makeCanonicalTempDir('test-product-personal-skill-');
    const productRuntime = createTestProductRuntime('cedar', {
      HOME: cwd,
      PRODUCT_USER_STATE_DIR: join(cwd, 'private'),
    });
    const makeSession = async (root: string, observed: IObservedPromptProvider) => {
      mkdirSync(root);
      const projectAccess = await createTrustedWorkspaceProjectAccess(root, productRuntime);
      const setup = buildCommandSetup(
        root,
        { ...parseCliArgs([]), disableUpdateCheck: true },
        { productRuntime, projectAccess },
        '0.0.0-test',
      );
      const { contributionSources, skillRoots } = setup.workspaceComposition;
      return new InteractiveSession({
        host: testHost,
        cwd: root,
        provider: observed.provider,
        config: createConfig(),
        projectAccess,
        contributionSources,
        skillRoots,
        bare: true,
        commandModules: setup.baseCommandModules.filter(
          (module) => module.name === 'agent-command-skills',
        ),
      });
    };
    const procedure =
      source !== 'manual'
        ? '1. Read the diff.\n2. List risks and suggest a test.'
        : 'Read the diff, list risks and suggest a test.';
    const user = createPromptObservingProvider(procedure);
    const first = await makeSession(join(cwd, 'first'), user);
    const privateRequest = 'Summarize our private review process in one reusable instruction.';
    try {
      if (source !== 'manual') {
        const turn = await first.submit(privateRequest);
        await turn.completed;
      }
      const calls = source !== 'manual' ? user.getChatCallCount() : 0;
      let action = 'yes';
      const prompts: IActionRequest[] = [];
      first.on('ask_request', ({ id, request }) => {
        prompts.push(request);
        first.resolveAsk(id, {
          type: 'answer',
          values: [request.id === 'skill-manage-action' ? action : 'yes'],
        });
      });
      const result = await first.executeCommand(
        'skill-save',
        source !== 'manual'
          ? '--last review-patch Review a patch'
          : `review-patch Review a patch | ${procedure}`,
      );
      expect(result?.success, result?.message).toBe(true);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]?.description).toContain(procedure);
      expect(prompts[0]?.default?.values).toEqual(['no']);
      expect(user.getChatCallCount()).toBe(calls);
      if (source === 'managed') {
        action = 'disable';
        expect((await first.executeCommand('skill-manage', 'review-patch'))?.success).toBe(true);
      }
    } finally {
      await first.shutdown({ reason: 'prompt_input_exit', message: 'Skill saved' });
    }
    const replacement = 'Run regression checks before reviewing.';
    if (source === 'managed') {
      const inactive = createPromptObservingProvider('Should never be invoked');
      const paused = await makeSession(join(cwd, 'paused'), inactive);
      try {
        expect(paused.listSkills()).toContainEqual(
          expect.objectContaining({
            name: 'review-patch',
            modelInvocable: false,
            userInvocable: false,
          }),
        );
        await expect(paused.executeCommand('review-patch', '')).rejects.toThrow(
          'not user-invocable',
        );
        await expect(paused.executeCommand('skills', 'review-patch')).rejects.toThrow(
          'not user-invocable',
        );
        expect((await paused.executeCommand('skills', 'review-patch', 'model'))?.success).toBe(
          false,
        );
        expect(inactive.getChatCallCount()).toBe(0);
        let action = 'replace';
        paused.on('ask_request', ({ id, request }) => {
          paused.resolveAsk(
            id,
            request.allowFreeText
              ? { type: 'answer', values: [], text: replacement }
              : {
                  type: 'answer',
                  values: [request.id === 'skill-manage-action' ? action : 'yes'],
                },
          );
        });
        expect((await paused.executeCommand('skill-manage', 'review-patch'))?.success).toBe(true);
        action = 'enable';
        expect((await paused.executeCommand('skill-manage', 'review-patch'))?.success).toBe(true);
      } finally {
        await paused.shutdown({ reason: 'prompt_input_exit', message: 'Skill enabled' });
      }
    }
    const observed = createPromptObservingProvider('Reviewed');
    const next = await makeSession(join(cwd, 'second'), observed);
    const stdout = captureStdout();
    try {
      const listing = await next.executeCommand('skills', '');
      expect(listing?.message).toContain('review-patch');
      expect(next.listSkills()).toContainEqual(
        expect.objectContaining({
          name: 'review-patch',
          description: 'Review a patch',
          modelInvocable: false,
          userInvocable: true,
        }),
      );
      const transport = createHeadlessTransport({
        output: { stdout: process.stdout, stderr: process.stderr },
        outputFormat: 'json',
        prompt: '/review-patch',
      });
      next.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();
      expect(transport.getExitCode()).toBe(0);
      expect(observed.getPromptContent()).toContain(source === 'managed' ? replacement : procedure);
      expect(observed.getPromptContent()).not.toContain(privateRequest);
      expect(next.getSkillActivationEvents().at(-1)?.status).toBe('completed');
    } finally {
      stdout.restore();
      await next.shutdown({ reason: 'prompt_input_exit', message: 'Skill reused' });
    }
  });

  it('executes explicit slash skills through SDK skill loading in a headless session', async () => {
    cwd = makeCanonicalTempDir('test-product-headless-slash-skill-');
    createTempSkill(
      cwd,
      'audit',
      'Audit one file',
      'Audit this file with the real skill runtime: $ARGUMENTS',
    );
    const observed = createPromptObservingProvider('Headless slash skill activated');
    const session = new InteractiveSession({
      host: testHost,
      cwd,
      provider: observed.provider,
      projectAccess: await createTrustedProjectAccess(cwd),
      config: createConfig(),
      contributionSources: [createNodeHostContributionSource(cwd)],
      skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
      permissionMode: 'bypassPermissions',
      bare: true,
      commandModules: [
        createSkillsCommandModule({
          contributionSources: [createNodeHostContributionSource(cwd)],
          skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
        }),
      ],
    });
    const stdout = captureStdout();

    try {
      const transport = createHeadlessTransport({
        output: { stdout: process.stdout, stderr: process.stderr },
        outputFormat: 'json',
        prompt: '/audit src/index.ts',
      });

      session.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();

      const output = parseJsonObject(stdout.writes.join('').trim());
      expect(transport.getExitCode()).toBe(0);
      expect(output).toMatchObject({
        type: 'result',
        result: 'Headless slash skill activated',
        subtype: 'success',
      });
      expect(observed.getChatCallCount()).toBe(1);
      expect(observed.getPromptContent()).toContain(
        'Audit this file with the real skill runtime: src/index.ts',
      );
      expect(observed.getPromptContent()).toContain('<skill name="audit">');
      expect(session.getSkillActivationEvents().map((event) => event.invocation)).toEqual([
        'user-slash',
        'user-slash',
      ]);
      expect(session.getSkillActivationEvents().map((event) => event.status)).toEqual([
        'started',
        'completed',
      ]);
    } finally {
      stdout.restore();
      await session.shutdown({
        reason: 'prompt_input_exit',
        message: 'Headless slash skill activation test complete',
      });
    }
  });

  it('reports skipped unknown native tool calls through the headless execution path', async () => {
    cwd = makeCanonicalTempDir('test-product-headless-unknown-tool-');
    const observed = createUnknownToolCallingProvider();
    const session = new InteractiveSession({
      host: testHost,
      cwd,
      provider: observed.provider,
      config: createConfig(),
      permissionMode: 'bypassPermissions',
      bare: true,
    });
    const stdout = captureStdout();

    try {
      const transport = createHeadlessTransport({
        output: { stdout: process.stdout, stderr: process.stderr },
        outputFormat: 'json',
        prompt: 'Spawn agents in parallel',
      });

      session.attachTransport(transport);
      await transport.start();
      await transport.waitForCompletion();

      const output = parseJsonObject(stdout.writes.join('').trim());
      expect(transport.getExitCode()).toBe(0);
      expect(output).toMatchObject({
        type: 'result',
        result: 'The agent tool was not executed because it is not registered.',
        subtype: 'success',
      });
      expect(observed.getChatCallCount()).toBe(3);
      expect(observed.getToolResultContent()).toContain('not registered');
      expect(observed.getToolResultContent()).toContain('not executed');
      expect(observed.getForcedInstruction()).toContain(
        'Those tool calls were not executed because they are not registered tools.',
      );
      expect(observed.getForcedInstruction()).toContain('agent');
      expect(observed.getForcedCallToolNames()).toBeUndefined();
    } finally {
      stdout.restore();
      await session.shutdown({
        reason: 'prompt_input_exit',
        message: 'Headless unknown tool test complete',
      });
    }
  });
});
