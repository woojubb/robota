import { describe, expect, it, vi } from 'vitest';

import { createSession } from '../create-session.js';
import { createSubagentSession } from '../create-subagent-session.js';
import {
  createModelPermissionClassifier,
  parseClassifierVerdict,
  PERMISSION_CLASSIFIER_SYSTEM_PROMPT,
} from '../model-permission-classifier.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { createSideCallPort } from '../../__tests__/side-call-port.js';

import type { ICreateSessionOptions, ICreateSessionOptionsBase } from '../create-session-types.js';
import type { IAIProvider, TUniversalMessage } from '@robota-sdk/agent-core';

const testHost = createTestFrameworkHost();

const REMOTE_URLS = ['git@github.com:me/repo.git', 'https://example.test/me/repo.git'];

function providerAnswering(content: string): IAIProvider & { chat: ReturnType<typeof vi.fn> } {
  return {
    name: 'test',
    version: 'test',
    chat: vi.fn(async () => ({
      id: 'reply',
      role: 'assistant' as const,
      content,
      timestamp: new Date(),
      state: 'complete' as const,
    })),
    generateResponse: async () => ({ content }),
    supportsTools: () => false,
    validateConfig: () => true,
  } as unknown as IAIProvider & { chat: ReturnType<typeof vi.fn> };
}

describe('parseClassifierVerdict', () => {
  it('reads the JSON verdict, even wrapped in prose or a code fence', () => {
    expect(parseClassifierVerdict('{"decision":"allow","reason":"a build"}')).toEqual({
      decision: 'allow',
      reason: 'a build',
    });
    expect(
      parseClassifierVerdict('```json\n{"decision": "block", "reason": "force push"}\n```'),
    ).toEqual({ decision: 'block', reason: 'force push' });
  });

  it.each(['', 'allow', '{"decision":"maybe"}', '{not json}', '[1]'])(
    'is no verdict for %j',
    (raw) => {
      expect(parseClassifierVerdict(raw)).toBeUndefined();
    },
  );

  it('fills a missing reason', () => {
    expect(parseClassifierVerdict('{"decision":"block"}')).toEqual({
      decision: 'block',
      reason: 'no reason given',
    });
  });
});

describe('createModelPermissionClassifier', () => {
  it('shows the model the call and the trust boundary, nothing from the conversation', async () => {
    const provider = providerAnswering('{"decision":"block","reason":"unknown remote"}');
    const readGitRemotes = vi.fn(async () => REMOTE_URLS);
    const { sideCall, observations } = createSideCallPort(provider);
    const classifier = createModelPermissionClassifier({
      cwd: '/w/project',
      model: 'm',
      readGitRemotes,
    });

    const verdict = await classifier.classify(
      {
        toolName: 'Bash',
        toolArgs: { command: 'git push other main' },
        cwd: '/w/project',
      },
      sideCall,
    );
    await classifier.classify(
      { toolName: 'Bash', toolArgs: { command: 'ls' }, cwd: '/w/project' },
      sideCall,
    );

    expect(verdict).toEqual({ decision: 'block', reason: 'unknown remote' });
    expect(readGitRemotes).toHaveBeenCalledExactlyOnceWith('/w/project', undefined);
    const [messages, chatOptions] = provider.chat.mock.calls[0]! as [
      TUniversalMessage[],
      Record<string, unknown>,
    ];
    expect(messages).toHaveLength(2);
    expect(messages[0]!.content).toBe(PERMISSION_CLASSIFIER_SYSTEM_PROMPT);
    expect(messages[1]!.content).toContain(
      'git@github.com:me/repo.git, https://example.test/me/repo.git',
    );
    expect(messages[1]!.content).toContain('git push other main');
    expect(chatOptions).toMatchObject({ toolChoice: 'none', model: 'm' });
    // Each verdict request is one observed call, named for what it was made for.
    expect(observations).toHaveLength(2);
    expect(observations[0]).toMatchObject({
      source: { kind: 'side', purpose: 'permission-classifier' },
      providerId: 'test',
      modelId: 'm',
    });
  });
});

describe('the git remotes the classifier names', () => {
  it('are none, and the model is told so, when the host cannot list them', async () => {
    const provider = providerAnswering('{"decision":"allow","reason":"local"}');
    const classifier = createModelPermissionClassifier({
      cwd: '/w/project',
      readGitRemotes: undefined,
    });
    await classifier.classify(
      { toolName: 'Bash', toolArgs: { command: 'ls' }, cwd: '/w/project' },
      createSideCallPort(provider).sideCall,
    );
    const [messages] = provider.chat.mock.calls[0]! as [TUniversalMessage[]];
    expect(messages[1]!.content).toContain('the git remotes (none)');
  });

  it('are read again after a cancelled call ended the read', async () => {
    const provider = providerAnswering('{"decision":"allow","reason":"local"}');
    const cancelled = new AbortController();
    const readGitRemotes = vi
      .fn<(cwd: string, signal?: AbortSignal) => Promise<string[]>>()
      .mockImplementationOnce(async (_cwd, signal) => {
        cancelled.abort();
        signal?.throwIfAborted();
        return [];
      })
      .mockResolvedValueOnce(REMOTE_URLS);
    const classifier = createModelPermissionClassifier({ cwd: '/w/project', readGitRemotes });
    const call = { toolName: 'Bash', toolArgs: { command: 'ls' }, cwd: '/w/project' };
    const { sideCall } = createSideCallPort(provider);

    await expect(classifier.classify(call, sideCall, cancelled.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(provider.chat).not.toHaveBeenCalled();
    await classifier.classify(call, sideCall);
    await classifier.classify(call, sideCall);

    expect(readGitRemotes).toHaveBeenCalledTimes(2);
    for (const [messages] of provider.chat.mock.calls as unknown as [TUniversalMessage[]][]) {
      expect(messages[1]!.content).toContain('git@github.com:me/repo.git');
    }
  });

  it('are the first list read, and each of two calls waits only for its own read', async () => {
    const provider = providerAnswering('{"decision":"allow","reason":"local"}');
    const reads: Array<{ list: (remotes: string[]) => void; signal: AbortSignal | undefined }> = [];
    const classifier = createModelPermissionClassifier({
      cwd: '/w/project',
      readGitRemotes: (_cwd, signal) =>
        new Promise((resolve, reject) => {
          reads.push({ list: resolve, signal });
          signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true });
        }),
    });
    const { sideCall } = createSideCallPort(provider);
    const judge = (signal?: AbortSignal) =>
      classifier.classify({ toolName: 'Bash', toolArgs: {}, cwd: '/w/project' }, sideCall, signal);
    const cancelled = new AbortController();

    const slow = judge();
    const stopped = judge(cancelled.signal);
    const quick = judge();
    expect(reads.map((read) => read.signal)).toEqual([undefined, cancelled.signal, undefined]);

    // Neither of the two others has ended: a cancelled call waits for nobody.
    cancelled.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    reads[2]?.list(['first']);
    await quick;
    // What the quick call was allowed to do may have added this one.
    reads[0]?.list(['first', 'added-since']);
    await slow;

    expect(provider.chat).toHaveBeenCalledTimes(2);
    for (const [messages] of provider.chat.mock.calls as unknown as [TUniversalMessage[]][]) {
      expect(messages[1]!.content).toContain('the git remotes first.');
    }
  });

  it('are none when the host lists none', async () => {
    const provider = providerAnswering('{"decision":"allow","reason":"local"}');
    const classifier = createModelPermissionClassifier({
      cwd: '/w/project',
      readGitRemotes: async () => [],
    });
    await classifier.classify(
      { toolName: 'Bash', toolArgs: { command: 'ls' }, cwd: '/w/project' },
      createSideCallPort(provider).sideCall,
    );
    const [messages] = provider.chat.mock.calls[0]! as [TUniversalMessage[]];
    expect(messages[1]!.content).toContain('the git remotes (none)');
  });
});

describe('createSession and auto mode', () => {
  function options(
    extra: Partial<ICreateSessionOptionsBase> & { provider?: IAIProvider } = {},
  ): ICreateSessionOptions {
    return {
      cwd: process.cwd(),
      host: testHost,
      config: {
        defaultTrustLevel: 'safe',
        provider: { name: 'test', model: 'test-model', apiKey: undefined },
        permissions: { allow: [], deny: [] },
        env: {},
      },
      context: { agentsMd: '', projectNotesMd: '' },
      terminal: {
        write: () => undefined,
        writeLine: () => undefined,
        writeMarkdown: () => undefined,
        writeError: () => undefined,
        prompt: async () => '',
        select: async () => 0,
        spinner: () => ({ stop: () => undefined, update: () => undefined }),
      },
      provider: providerAnswering('ok'),
      defaultTools: [],
      ...extra,
    };
  }

  it('a session can enter auto mode', async () => {
    const { session } = await createSession(options());
    session.setPermissionMode('auto');
    expect(session.getPermissionMode()).toBe('auto');
  });

  it('a session with auto mode disabled refuses it, at start and later', async () => {
    const { session } = await createSession(options({ disableAutoMode: true }));
    expect(() => session.setPermissionMode('auto')).toThrow(/Auto mode is unavailable/);
    expect(session.getPermissionMode()).not.toBe('auto');
    await expect(
      createSession(options({ disableAutoMode: true, permissionMode: 'auto' })),
    ).rejects.toThrow(/Auto mode is unavailable/);
  });

  it('a subagent or forked skill of an auto-mode session runs in auto mode too', () => {
    const base = options();
    const child = createSubagentSession({
      host: testHost,
      agentDefinition: { name: 'worker', description: 'w', systemPrompt: 'Work.' },
      parentConfig: { ...base.config, provider: { model: 'test-model' } },
      parentContext: base.context,
      parentTools: [],
      provider: base.provider as IAIProvider,
      terminal: base.terminal,
      cwd: process.cwd(),
      permissionMode: 'auto',
    });
    expect(child.getPermissionMode()).toBe('auto');
  });
});
