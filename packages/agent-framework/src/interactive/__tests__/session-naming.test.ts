import { describe, it, expect, vi } from 'vitest';
import { generateSessionName } from '../session-naming.js';
import { createSideCallPort } from '../../__tests__/side-call-port.js';
import koreanText from '../../__tests__/__fixtures__/korean-text.json';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import type { IAIProvider } from '@robota-sdk/agent-core';

const { sideCall } = createSideCallPort();

function makeProvider(responseContent: string): IAIProvider {
  return {
    name: 'mock',
    version: '1.0.0',
    chat: vi.fn().mockResolvedValue({ role: 'assistant', content: responseContent }),
    generateResponse: vi.fn(),
    supportsTools: () => false,
  } as unknown as IAIProvider;
}

describe('generateSessionName', () => {
  it('visibly refuses a managed provider rather than starting another run for naming', async () => {
    const { provider, runs } = createScriptedManagedProvider([], { name: 'managed' });
    await expect(generateSessionName(sideCall, provider, 'first message')).rejects.toMatchObject({
      code: 'EXECUTION_CAPABILITY_UNAVAILABLE',
      capability: 'modelRequests',
      use: 'session naming',
    });
    expect(runs).toHaveLength(0);
  });
  it('asks the provider it is given and observes one call by its purpose', async () => {
    const { sideCall: port, observations } = createSideCallPort();
    const provider = makeProvider('refactor-auth-middleware');
    await generateSessionName(port, provider, 'Refactor the auth middleware');
    expect(provider.chat).toHaveBeenCalledTimes(1);
    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      source: { kind: 'side', purpose: 'session-title' },
      providerId: 'mock',
      disposition: 'invoked',
    });
  });
  it('returns sanitized name from provider response', async () => {
    const provider = makeProvider('refactor-auth-middleware');
    const name = await generateSessionName(sideCall, provider, 'Refactor the auth middleware');
    expect(name).toBe('refactor-auth-middleware');
  });

  it('lowercases and strips special characters', async () => {
    const provider = makeProvider('Fix: Database Connection!');
    const name = await generateSessionName(sideCall, provider, 'Fix database connection');
    expect(name).toBe('fix-database-connection');
  });

  it('collapses multiple spaces to single hyphen', async () => {
    const provider = makeProvider('write  api   docs');
    const name = await generateSessionName(sideCall, provider, 'Write API docs');
    expect(name).toBe('write-api-docs');
  });

  it('falls back to sanitized first message when response is too short', async () => {
    const provider = makeProvider('ok');
    const name = await generateSessionName(sideCall, provider, 'Fix login bug');
    expect(name).toBe('fix-login-bug');
  });

  it('truncates long names to 60 chars', async () => {
    const long = 'a'.repeat(100);
    const provider = makeProvider(long);
    const name = await generateSessionName(sideCall, provider, 'something');
    expect(name.length).toBeLessThanOrEqual(60);
  });

  it('passes maxTokens: 20 to provider', async () => {
    const provider = makeProvider('short-name');
    await generateSessionName(sideCall, provider, 'test');
    expect(provider.chat).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ maxTokens: 20 }),
    );
  });

  it('truncates first message to 200 chars before sending', async () => {
    const long = 'x'.repeat(500);
    const provider = makeProvider('short-name');
    await generateSessionName(sideCall, provider, long);
    const messages = (provider.chat as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const userMsg = messages.find((m: { role: string }) => m.role === 'user');
    expect(userMsg.content.length).toBeLessThanOrEqual(200);
  });

  it('preserves non-Latin (Korean) titles instead of destroying them', async () => {
    const provider = makeProvider(koreanText.sessionNameKoreanModelTitle);
    const name = await generateSessionName(
      sideCall,
      provider,
      koreanText.sessionNameKoreanFirstMessage,
    );
    expect(name).toBe(koreanText.sessionNameKoreanModelTitleSlug);
  });

  it('falls back to a sanitized Korean first message when the model returns nothing usable', async () => {
    const provider = makeProvider('');
    const name = await generateSessionName(sideCall, provider, koreanText.loginBugFixMessage);
    expect(name).toBe(koreanText.loginBugFixMessageSlug);
  });

  it('strips punctuation but keeps letters and digits of any script', async () => {
    const provider = makeProvider(koreanText.bugFixTitleWithPunctuation);
    const name = await generateSessionName(sideCall, provider, 'fix db');
    expect(name).toBe(koreanText.bugFixTitleWithPunctuationSlug);
  });

  it('honors an injected naming system prompt', async () => {
    const provider = makeProvider('custom-title');
    await generateSessionName(sideCall, provider, 'hello', {
      systemPrompt: 'CUSTOM NAMING PROMPT',
    });
    const messages = (provider.chat as ReturnType<typeof vi.fn>).mock.calls[0][0];
    const systemMsg = messages.find((m: { role: string }) => m.role === 'system');
    expect(systemMsg.content).toBe('CUSTOM NAMING PROMPT');
  });

  it('honors an injected sanitizer', async () => {
    const provider = makeProvider('Raw Title');
    const name = await generateSessionName(sideCall, provider, 'hello', {
      sanitize: (raw) => raw.toUpperCase(),
    });
    expect(name).toBe('RAW TITLE');
  });
});
