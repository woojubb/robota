import { describe, it, expect } from 'vitest';
import {
  computeRoundThinkingContext,
  validateAndExtractResponse,
  callProviderWithCache,
  addToolResultsToHistory,
  getContextCapacityDecision,
} from './execution-round';
import { ExecutionCacheService } from './cache/execution-cache-service';
import { MemoryCacheStorage } from './cache/memory-cache-storage';
import { CacheKeyBuilder } from './cache/cache-key-builder';
import type { TUniversalMessage } from '../interfaces/messages';
import type { ILogger } from '../utils/logger';
import { vi } from 'vitest';

function mockLogger(): ILogger {
  return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() };
}

function createResolvedProviderInfo(overrides: Partial<Record<string, unknown>> = {}): any {
  const provider = overrides.provider ?? { chat: vi.fn() };
  return {
    currentInfo: { provider: 'openai' },
    aiProviderInfo: {
      providerName: 'openai',
      model: 'gpt-4',
      temperature: undefined,
      maxTokens: undefined,
    },
    toolsInfo: [],
    readAvailableTools: () => [],
    deferredTools: { listDeferredTools: () => [], loadDeferredTools: () => [] },
    ...overrides,
    provider: { textResponseCacheScope: () => 'test-scope', ...(provider as object) },
  };
}

const NOW = new Date('2026-05-05T00:00:00.000Z');

function userMessage(content: string): TUniversalMessage {
  return {
    id: `user-${content.length}`,
    role: 'user',
    content,
    state: 'complete',
    timestamp: NOW,
  };
}

describe('execution-round helpers', () => {
  describe('getContextCapacityDecision', () => {
    it('does not hard-block at approximately 80k / 200k effective usage', () => {
      const decision = getContextCapacityDecision(
        [userMessage('x'.repeat(320_000))],
        'claude-haiku-4-5',
        0,
      );

      expect(decision.estimatedTokens).toBeGreaterThanOrEqual(80_000);
      expect(decision.estimatedTokens).toBeLessThan(90_000);
      expect(decision.contextLimit).toBe(200_000);
      expect(decision.shouldBlock).toBe(false);
    });

    it('hard-blocks true near-capacity usage and exposes diagnostic values', () => {
      const decision = getContextCapacityDecision(
        [userMessage('x'.repeat(780_000))],
        'claude-haiku-4-5',
        0,
      );

      expect(decision.shouldBlock).toBe(true);
      expect(decision.thresholdPercentage).toBe(95);
      expect(decision.serializedTokens).toBe(decision.estimatedTokens);
      expect(decision.usedPercentage).toBeGreaterThan(95);
    });
  });

  describe('computeRoundThinkingContext', () => {
    it('generates thinkingNodeId based on conversationId and count', () => {
      const result = computeRoundThinkingContext('conv-1', {
        currentRound: 1,
        runningAssistantCount: 0,
        toolsExecuted: [],
        toolCallOutcomes: [],
        lastTrackedAssistantMessage: undefined,
        cumulativeInputTokens: 0,
        consecutiveUnknownToolFailureRounds: 0,
        sameToolInputCounts: new Map(),
      });
      expect(result.thinkingNodeId).toBe('thinking_conv-1_round1');
      expect(result.previousThinkingNodeId).toBeUndefined();
    });

    it('chains from previous tool result when assistant had tool calls', () => {
      const result = computeRoundThinkingContext('conv-1', {
        currentRound: 2,
        runningAssistantCount: 1,
        toolsExecuted: ['search'],
        toolCallOutcomes: [],
        cumulativeInputTokens: 0,
        consecutiveUnknownToolFailureRounds: 0,
        sameToolInputCounts: new Map(),
        lastTrackedAssistantMessage: {
          id: 'msg-1',
          role: 'assistant',
          content: '',
          state: 'complete' as const,
          timestamp: new Date(),
          toolCalls: [
            { id: 'tc-1', type: 'function', function: { name: 'search', arguments: '{}' } },
          ],
        },
      });
      expect(result.thinkingNodeId).toBe('thinking_conv-1_round2');
      expect(result.previousThinkingNodeId).toBe('thinking_conv-1_round1');
    });
  });

  describe('validateAndExtractResponse', () => {
    const logger = mockLogger();

    it('extracts assistant response with content', () => {
      const response = {
        id: 'msg-1',
        role: 'assistant' as const,
        content: 'hello',
        state: 'complete' as const,
        timestamp: new Date(),
      };
      const result = validateAndExtractResponse(response, 'exec-1', 'conv-1', 1, logger);
      expect(result.assistantResponse.content).toBe('hello');
      expect(result.assistantToolCalls).toEqual([]);
    });

    it('extracts tool calls from response', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'fn', arguments: '{}' } },
      ];
      const response = {
        id: 'msg-1',
        role: 'assistant' as const,
        content: null,
        state: 'complete' as const,
        timestamp: new Date(),
        toolCalls,
      };
      const result = validateAndExtractResponse(response, 'exec-1', 'conv-1', 1, logger);
      expect(result.assistantToolCalls).toHaveLength(1);
    });

    it('throws for non-assistant response', () => {
      const response = {
        id: 'msg-1',
        role: 'user' as const,
        content: 'hello',
        state: 'complete' as const,
        timestamp: new Date(),
      };
      expect(() => validateAndExtractResponse(response, 'exec-1', 'conv-1', 1, logger)).toThrow(
        'Unexpected response role: user',
      );
    });

    it('throws when response has no content and no tool calls', () => {
      const response = {
        id: 'msg-1',
        role: 'assistant' as const,
        content: undefined as any,
        state: 'complete' as const,
        timestamp: new Date(),
      };
      expect(() => validateAndExtractResponse(response, 'exec-1', 'conv-1', 1, logger)).toThrow(
        'Provider response must have content or tool calls',
      );
    });
  });

  describe('callProviderWithCache', () => {
    it('throws when model is empty string', async () => {
      const config = { name: 'test', defaultModel: { provider: 'openai', model: '' } };
      const resolved = createResolvedProviderInfo();
      // Empty string is falsy, hits the first guard
      await expect(callProviderWithCache([], config as any, resolved)).rejects.toThrow(
        'Model is required',
      );
    });

    it('throws when model is whitespace only', async () => {
      const config = { name: 'test', defaultModel: { provider: 'openai', model: '  ' } };
      const resolved = createResolvedProviderInfo();
      await expect(callProviderWithCache([], config as any, resolved)).rejects.toThrow(
        'Model must be a non-empty string',
      );
    });

    it('throws when model is missing', async () => {
      const config = { name: 'test', defaultModel: { provider: 'openai' } };
      const resolved = createResolvedProviderInfo();
      await expect(callProviderWithCache([], config as any, resolved)).rejects.toThrow(
        'Model is required',
      );
    });

    it('calls provider without cache', async () => {
      const mockResponse = {
        id: 'msg-1',
        role: 'assistant',
        content: 'hi',
        state: 'complete' as const,
        timestamp: new Date(),
      };
      const resolved = createResolvedProviderInfo({
        provider: { chat: vi.fn().mockResolvedValue(mockResponse) },
      });
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
      const result = await callProviderWithCache(
        [
          {
            id: 'msg-1',
            role: 'user',
            content: 'hello',
            state: 'complete' as const,
            timestamp: new Date(),
          },
        ],
        config as any,
        resolved,
      );
      expect(result).toBe(mockResponse);
      expect(resolved.provider.chat).toHaveBeenCalled();
    });

    // An omitted setting preserves provider-default selection for the adapter boundary.
    it('defaults effort to auto in chatOptions when config.defaultModel.effort is unset', async () => {
      const chat = vi.fn().mockResolvedValue({
        role: 'assistant',
        content: 'hi',
        state: 'complete' as const,
        timestamp: new Date(),
      });
      const resolved = createResolvedProviderInfo({ provider: { chat } });
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
      await callProviderWithCache([], config as any, resolved);
      expect(chat).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ effort: 'auto' }),
      );
    });

    // An explicit effort threads through chatOptions unchanged.
    it('threads an explicit config.defaultModel.effort into chatOptions', async () => {
      const chat = vi.fn().mockResolvedValue({
        role: 'assistant',
        content: 'hi',
        state: 'complete' as const,
        timestamp: new Date(),
      });
      const resolved = createResolvedProviderInfo({ provider: { chat } });
      const config = {
        name: 'test',
        defaultModel: { provider: 'openai', model: 'gpt-4', effort: 'max' },
      };
      await callProviderWithCache([], config as any, resolved);
      expect(chat).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ effort: 'max' }),
      );
    });

    // The SESSION's effort SELECTION is the
    // cache identity — never a locally resolved effective value. Two attempted local-resolution
    // designs were tried and dropped: keying purely on `resolveModelEffort(...).effective` let an
    // explicit selection collide with an unrelated `auto` call that happened to resolve to the same
    // model default, and keying on a "not-applied:<selection>" fallback for an unresolvable effort
    // still depended on a table lookup, and `effortTable` is optional — a provider may declare
    // none, or have no entry for the model. Keying on the raw selection avoids all of that: it needs
    // no table, behaves identically for every provider, and is exactly what the caller asked for.
    // `lookup` and `store` receive the identical value either way.
    it('passes the session effort selection (never a resolved value) as the identical identity to lookup and store', async () => {
      const chat = vi.fn().mockResolvedValue({
        role: 'assistant',
        content: 'fresh',
        state: 'complete' as const,
        timestamp: new Date(),
      });
      const resolved = createResolvedProviderInfo({ provider: { chat } });
      const cacheService = {
        lookup: vi.fn().mockReturnValue(undefined),
        store: vi.fn(),
      };
      const config = {
        name: 'test',
        defaultModel: { provider: 'openai', model: 'gpt-4', effort: 'high' },
      };

      await callProviderWithCache([], config as any, resolved, cacheService as any);

      expect(cacheService.lookup).toHaveBeenCalledWith(
        expect.anything(),
        'gpt-4',
        'openai',
        expect.objectContaining({ effortCacheIdentity: 'high' }),
      );
      expect(cacheService.store).toHaveBeenCalledWith(
        expect.anything(),
        'gpt-4',
        'openai',
        'fresh',
        expect.objectContaining({ effortCacheIdentity: 'high' }),
      );
    });

    it('normalizes an unset effort selection to auto for the cache identity', async () => {
      const chat = vi.fn().mockResolvedValue({
        role: 'assistant',
        content: 'fresh',
        state: 'complete' as const,
        timestamp: new Date(),
      });
      const resolved = createResolvedProviderInfo({ provider: { chat } });
      const cacheService = {
        lookup: vi.fn().mockReturnValue(undefined),
        store: vi.fn(),
      };
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };

      await callProviderWithCache([], config as any, resolved, cacheService as any);

      expect(cacheService.lookup).toHaveBeenCalledWith(
        expect.anything(),
        'gpt-4',
        'openai',
        expect.objectContaining({ effortCacheIdentity: 'auto' }),
      );
    });

    // Real cache service (not a mock that ignores its key): different selections never share an
    // entry, including `'auto'` against an explicit one — the earlier "auto resolves to the same
    // model default as an explicit low, so it should hit" equivalence is intentionally DROPPED. The
    // same selection repeated always hits.
    it('never shares a cache entry across different effort selections, and always hits for a repeated selection', async () => {
      const chat = vi
        .fn()
        .mockResolvedValueOnce({
          role: 'assistant',
          content: 'low answer',
          state: 'complete' as const,
          timestamp: new Date(),
        })
        .mockResolvedValueOnce({
          role: 'assistant',
          content: 'high answer',
          state: 'complete' as const,
          timestamp: new Date(),
        })
        .mockResolvedValueOnce({
          role: 'assistant',
          content: 'auto answer',
          state: 'complete' as const,
          timestamp: new Date(),
        });
      const resolved = createResolvedProviderInfo({ provider: { chat } });
      const cacheService = new ExecutionCacheService(
        new MemoryCacheStorage({ maxEntries: 100, ttlMs: 60_000 }),
        new CacheKeyBuilder(),
      );
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
      const messages = [userMessage('hi')];

      const low = await callProviderWithCache(messages, config as any, resolved, cacheService, {
        effort: 'low',
      });
      expect(low.content).toBe('low answer');
      expect(chat).toHaveBeenCalledTimes(1);

      // Different selection: must miss, not reuse the 'low' entry.
      const high = await callProviderWithCache(messages, config as any, resolved, cacheService, {
        effort: 'high',
      });
      expect(high.content).toBe('high answer');
      expect(chat).toHaveBeenCalledTimes(2);

      // 'auto' is its own selection: must ALSO miss, even though a previous fix's local-resolution
      // design would have had it hit the 'low' entry via a shared model default.
      const auto = await callProviderWithCache(messages, config as any, resolved, cacheService, {
        effort: 'auto',
      });
      expect(auto.content).toBe('auto answer');
      expect(chat).toHaveBeenCalledTimes(3);

      // Repeating 'low' must hit its own entry.
      const lowAgain = await callProviderWithCache(messages, config as any, resolved, cacheService, {
        effort: 'low',
      });
      expect(lowAgain.content).toBe('low answer');
      expect(chat).toHaveBeenCalledTimes(3);
    });

    // A provider with no `effortTable()` and a native provider that DOES have one must behave
    // IDENTICALLY, because the table is no longer consulted for the cache key at all:
    // 'low' and 'high' never cross-hit in either case.
    it('behaves identically for a table-less provider and a table-bearing one', async () => {
      const effortTable = {
        verifiedAt: '2026-01-01',
        sourceUrl: 'https://example.com/effort-table',
        models: {
          'gpt-4': {
            supportedEfforts: ['low', 'high'] as const,
            defaultEffort: 'low' as const,
            nativeControlId: 'reasoning_effort',
          },
        },
      };

      for (const providerOverrides of [
        {}, // a provider that declares no effortTable
        { effortTable: () => effortTable }, // a native provider with a verified table
      ]) {
        const chat = vi
          .fn()
          .mockResolvedValueOnce({
            role: 'assistant',
            content: 'low answer',
            state: 'complete' as const,
            timestamp: new Date(),
          })
          .mockResolvedValueOnce({
            role: 'assistant',
            content: 'high answer',
            state: 'complete' as const,
            timestamp: new Date(),
          });
        const resolved = createResolvedProviderInfo({ provider: { chat, ...providerOverrides } });
        const cacheService = new ExecutionCacheService(
          new MemoryCacheStorage({ maxEntries: 100, ttlMs: 60_000 }),
          new CacheKeyBuilder(),
        );
        const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
        const messages = [userMessage('hi')];

        const low = await callProviderWithCache(messages, config as any, resolved, cacheService, {
          effort: 'low',
        });
        expect(low.content).toBe('low answer');
        expect(chat).toHaveBeenCalledTimes(1);

        const high = await callProviderWithCache(messages, config as any, resolved, cacheService, {
          effort: 'high',
        });
        expect(high.content).toBe('high answer');
        expect(chat).toHaveBeenCalledTimes(2);
      }
    });

    // An explicit-effort run reaches the cache and, when served from it, must still emit a
    // 'cache-hit' dispatch — the dispatch-observation contract (`onDispatch`) applies uniformly,
    // not only to the implicit `auto` path.
    it('emits a cache-hit dispatch when an explicit-effort run is served from cache', async () => {
      const chat = vi.fn().mockResolvedValue({
        role: 'assistant',
        content: 'high answer',
        state: 'complete' as const,
        timestamp: new Date(),
      });
      const resolved = createResolvedProviderInfo({ provider: { chat } });
      const cacheService = new ExecutionCacheService(
        new MemoryCacheStorage({ maxEntries: 100, ttlMs: 60_000 }),
        new CacheKeyBuilder(),
      );
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
      const messages = [userMessage('hi')];
      const scope = {
        journaled: false,
        invoke: vi.fn((invoked: any, outgoing: any, options: any) => invoked(outgoing, options)),
        answeredFromCache: vi.fn(async () => {}),
      };

      // First call with an explicit effort selection: cache miss, provider invoked, response stored.
      await callProviderWithCache(
        messages,
        config as any,
        resolved,
        cacheService,
        { effort: 'high' },
        undefined,
        undefined,
        scope,
      );
      expect(chat).toHaveBeenCalledTimes(1);
      expect(scope.invoke).toHaveBeenCalledTimes(1);
      expect(scope.answeredFromCache).not.toHaveBeenCalled();

      scope.invoke.mockClear();

      // Second call with the SAME explicit effort selection: must hit the cache (an explicit selection
      // is not exempt) and emit 'cache-hit', not
      // 'invoked' — and the provider must not be called again.
      const second = await callProviderWithCache(
        messages,
        config as any,
        resolved,
        cacheService,
        { effort: 'high' },
        undefined,
        undefined,
        scope,
      );
      expect(second.content).toBe('high answer');
      expect(chat).toHaveBeenCalledTimes(1);
      expect(scope.answeredFromCache).toHaveBeenCalledTimes(1);
      expect(scope.invoke).not.toHaveBeenCalled();
    });

    it('uses cached response when available', async () => {
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
      const resolved = createResolvedProviderInfo();
      const cacheService = {
        lookup: vi.fn().mockReturnValue('cached response'),
        store: vi.fn(),
      };
      const result = await callProviderWithCache([], config as any, resolved, cacheService as any);
      expect(result.content).toBe('cached response');
      expect(resolved.provider.chat).not.toHaveBeenCalled();
    });

    it('stores response in cache on miss', async () => {
      const mockResponse = {
        id: 'fresh',
        role: 'assistant',
        content: 'fresh',
        state: 'complete',
        timestamp: new Date(),
      };
      const config = { name: 'test', defaultModel: { provider: 'openai', model: 'gpt-4' } };
      const resolved = createResolvedProviderInfo({
        provider: { chat: vi.fn().mockResolvedValue(mockResponse) },
      });
      const cacheService = {
        lookup: vi.fn().mockReturnValue(undefined),
        store: vi.fn(),
      };
      await callProviderWithCache([], config as any, resolved, cacheService as any);
      expect(cacheService.store).toHaveBeenCalled();
    });
  });

  describe('addToolResultsToHistory', () => {
    const logger = mockLogger();

    it('adds successful tool results to session', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'search', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [{ executionId: 'tc-1', toolName: 'search', success: true, result: 'found it' }],
        errors: [],
      };
      const session = { getMessages: () => [], addToolMessageWithId: vi.fn() };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger);
      expect(session.addToolMessageWithId).toHaveBeenCalledWith(
        'found it',
        'tc-1',
        'search',
        expect.objectContaining({ success: true }),
      );
    });

    it('adds failed tool results to session', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'search', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [{ executionId: 'tc-1', toolName: 'search', success: false, error: 'not found' }],
        errors: [],
      };
      const session = { getMessages: () => [], addToolMessageWithId: vi.fn() };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger);
      expect(session.addToolMessageWithId).toHaveBeenCalledWith(
        'Error: not found',
        'tc-1',
        'search',
        expect.objectContaining({ success: false }),
      );
    });

    it('throws when tool call has no ID', () => {
      const toolCalls = [
        { type: 'function' as const, function: { name: 'search', arguments: '{}' } },
      ] as any;
      const session = { getMessages: () => [], addToolMessageWithId: vi.fn() };

      expect(() =>
        addToolResultsToHistory(toolCalls, { results: [], errors: [] }, session as any, 1, logger),
      ).toThrow('Tool call missing ID');
    });

    it('throws when no result found for tool call', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'search', arguments: '{}' } },
      ];
      const session = { getMessages: () => [], addToolMessageWithId: vi.fn() };

      expect(() =>
        addToolResultsToHistory(toolCalls, { results: [], errors: [] }, session as any, 1, logger),
      ).toThrow('No execution result found for tool call ID: tc-1');
    });

    it('works normally without contextBudget (backward compatible)', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: 'file content' },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'output' },
        ],
        errors: [],
      };
      const session = { getMessages: () => [], addToolMessageWithId: vi.fn() };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger);
      expect(session.addToolMessageWithId).toHaveBeenCalledTimes(2);
    });

    it('skips remaining tool results when context budget is exceeded', () => {
      // Simulate: contextLimit = 1000 tokens, threshold 80% = 800 tokens
      // First tool result pushes history beyond 800 tokens
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
        { id: 'tc-3', type: 'function' as const, function: { name: 'Glob', arguments: '{}' } },
      ];
      const largeContent = 'x'.repeat(4000); // ~1000 tokens at chars/4
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: largeContent },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'small' },
          { executionId: 'tc-3', toolName: 'Glob', success: true, result: 'small' },
        ],
        errors: [],
      };

      // After tc-1 is added, getMessages returns the large content
      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => {
          messages.push({ role: 'tool', content });
        }),
      };

      const contextBudget = { contextLimit: 1000, cumulativeInputTokens: 0 };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, contextBudget);

      // tc-1 added normally (triggers overflow detection)
      // tc-2 and tc-3 should be skipped with overflow message
      expect(session.addToolMessageWithId).toHaveBeenCalledTimes(3);

      // First call: normal content
      expect(session.addToolMessageWithId.mock.calls[0][0]).toBe(largeContent);

      // Second and third calls: overflow skip message
      expect(session.addToolMessageWithId.mock.calls[1][0]).toContain(
        'Context window near capacity',
      );
      expect(session.addToolMessageWithId.mock.calls[2][0]).toContain(
        'Context window near capacity',
      );
    });

    it('does not serialize omitted payloads while retaining their successful outcome', () => {
      const serialize = vi.fn(() => {
        throw new Error('Omitted payload must not be serialized');
      });
      const toolCalls = ['Read', 'Write'].map((name, index) => ({
        id: `tc-${index}`,
        type: 'function' as const,
        function: { name, arguments: '{}' },
      }));
      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => messages.push({ role: 'tool', content })),
      };
      expect(() => addToolResultsToHistory(
        toolCalls,
        { results: [
          { executionId: 'tc-0', toolName: 'Read', success: true, result: 'x'.repeat(4000) },
          { executionId: 'tc-1', toolName: 'Write', success: true, result: { toJSON: serialize } },
        ], errors: [] },
        session as any, 1, logger, { contextLimit: 1000, cumulativeInputTokens: 0 },
      )).not.toThrow();
      expect(serialize).not.toHaveBeenCalled();
      expect(session.addToolMessageWithId).toHaveBeenCalledTimes(2);
      expect(session.addToolMessageWithId.mock.calls[1]).toEqual([
        expect.stringContaining('completed successfully'), 'tc-1', 'Write',
        expect.objectContaining({ success: true, resultOmitted: true, observationError: 'context_overflow' }),
      ]);
    });

    it('does not skip when context budget has enough room', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: 'small' },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'small' },
        ],
        errors: [],
      };

      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => {
          messages.push({ role: 'tool', content });
        }),
      };

      // Large context limit — plenty of room
      const contextBudget = { contextLimit: 1_000_000, cumulativeInputTokens: 0 };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, contextBudget);

      // Both added normally
      expect(session.addToolMessageWithId).toHaveBeenCalledTimes(2);
      expect(session.addToolMessageWithId.mock.calls[0][0]).toBe('small');
      expect(session.addToolMessageWithId.mock.calls[1][0]).toBe('small');
    });

    it('uses cumulativeInputTokens when higher than chars estimate', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: 'tiny' },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'tiny' },
        ],
        errors: [],
      };

      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => {
          messages.push({ role: 'tool', content });
        }),
      };

      // Small history chars, but API reports high token count already
      // contextLimit=1000, cumulativeInputTokens=900 → 900 > 1000*0.8=800 → overflow
      const contextBudget = { contextLimit: 1000, cumulativeInputTokens: 900 };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, contextBudget);

      // tc-1 added normally, then overflow triggers → tc-2 skipped
      expect(session.addToolMessageWithId).toHaveBeenCalledTimes(2);
      expect(session.addToolMessageWithId.mock.calls[0][0]).toBe('tiny');
      expect(session.addToolMessageWithId.mock.calls[1][0]).toContain(
        'Context window near capacity',
      );
    });

    it('omitted result content preserves success with separate observation metadata', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
      ];
      const largeContent = 'x'.repeat(4000);
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: largeContent },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'small' },
        ],
        errors: [],
      };

      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn(
          (content: string, _id: string, _name: string, _metadata?: Record<string, unknown>) => {
            messages.push({ role: 'tool', content });
          },
        ),
      };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, {
        contextLimit: 1000,
        cumulativeInputTokens: 0,
      });

      // The second tool completed; only its observation was omitted.
      const skippedCall = session.addToolMessageWithId.mock.calls[1];
      expect(skippedCall[3]).toEqual(
        expect.objectContaining({
          success: true,
          resultOmitted: true,
          observationError: 'context_overflow',
          toolName: 'Bash',
        }),
      );
    });

    it('returns outcome with contextOverflowed=false when no overflow', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [{ executionId: 'tc-1', toolName: 'Read', success: true, result: 'ok' }],
        errors: [],
      };
      const session = { getMessages: () => [], addToolMessageWithId: vi.fn() };

      const outcome = addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger);
      expect(outcome.contextOverflowed).toBe(false);
      expect(outcome.addedCount).toBe(1);
      expect(outcome.skippedCount).toBe(0);
    });

    it('returns outcome with contextOverflowed=true and correct counts', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
        { id: 'tc-3', type: 'function' as const, function: { name: 'Glob', arguments: '{}' } },
        { id: 'tc-4', type: 'function' as const, function: { name: 'Write', arguments: '{}' } },
      ];
      const largeContent = 'x'.repeat(4000);
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: largeContent },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'small' },
          { executionId: 'tc-3', toolName: 'Glob', success: true, result: 'small' },
          { executionId: 'tc-4', toolName: 'Write', success: true, result: 'small' },
        ],
        errors: [],
      };

      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => {
          messages.push({ role: 'tool', content });
        }),
      };

      const outcome = addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, {
        contextLimit: 1000,
        cumulativeInputTokens: 0,
      });

      expect(outcome.contextOverflowed).toBe(true);
      expect(outcome.addedCount).toBe(1);
      expect(outcome.skippedCount).toBe(3);
      expect(outcome.addedCount + outcome.skippedCount).toBe(toolCalls.length);
    });

    it('produces mixed results — normal results followed by context errors', () => {
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
        { id: 'tc-3', type: 'function' as const, function: { name: 'Glob', arguments: '{}' } },
      ];
      const largeContent = 'x'.repeat(4000);
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: largeContent },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'bash output' },
          { executionId: 'tc-3', toolName: 'Glob', success: true, result: 'glob result' },
        ],
        errors: [],
      };

      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => {
          messages.push({ role: 'tool', content });
        }),
      };

      addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, {
        contextLimit: 1000,
        cumulativeInputTokens: 0,
      });

      // All 3 tool results are in history (normal + error messages)
      expect(session.addToolMessageWithId).toHaveBeenCalledTimes(3);

      // tc-1: normal large result
      expect(session.addToolMessageWithId.mock.calls[0][0]).toBe(largeContent);

      // tc-2, tc-3: short context overflow error (much smaller than original results)
      const errorMsg2 = session.addToolMessageWithId.mock.calls[1][0] as string;
      const errorMsg3 = session.addToolMessageWithId.mock.calls[2][0] as string;
      expect(errorMsg2).toContain('Context window near capacity');
      expect(errorMsg3).toContain('Context window near capacity');

      // Error messages are short — AI can receive them without overflow
      expect(errorMsg2.length).toBeLessThan(200);
      expect(errorMsg3.length).toBeLessThan(200);
    });

    it('execution loop continues after overflow — AI sees mixed results', () => {
      // This test verifies the design intent: the execution loop does NOT break
      // when tool results overflow. Instead, AI receives normal + error results
      // and decides how to respond.
      const toolCalls = [
        { id: 'tc-1', type: 'function' as const, function: { name: 'Read', arguments: '{}' } },
        { id: 'tc-2', type: 'function' as const, function: { name: 'Bash', arguments: '{}' } },
      ];
      const toolSummary = {
        results: [
          { executionId: 'tc-1', toolName: 'Read', success: true, result: 'x'.repeat(4000) },
          { executionId: 'tc-2', toolName: 'Bash', success: true, result: 'output' },
        ],
        errors: [],
      };

      const messages: Array<{ role: string; content: string }> = [];
      const session = {
        getMessages: () => messages,
        addToolMessageWithId: vi.fn((content: string) => {
          messages.push({ role: 'tool', content });
        }),
      };

      const outcome = addToolResultsToHistory(toolCalls, toolSummary, session as any, 1, logger, {
        contextLimit: 1000,
        cumulativeInputTokens: 0,
      });

      // Overflow detected but all tool_result messages are in history
      expect(outcome.contextOverflowed).toBe(true);
      expect(messages).toHaveLength(2);

      // The caller (executeRound) should NOT break the loop —
      // it logs the overflow and continues to the next provider call
      // so the AI can see and respond to the mixed results
    });
  });
});
