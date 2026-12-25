import { describe, it, expect, vi } from 'vitest';
import type { IToolManager } from '../interfaces/manager';
import type { IToolExecutionContext } from '../interfaces/tool';
import type { IBaseEventData, IEventService, TEventListener } from '../interfaces/event-service';
import type { IToolExecutionRequest } from '../interfaces/service';
import { ValidationError } from '../utils/errors';
import { FunctionTool } from '../tool-registry/function-tool';

// Mock logger before importing ToolExecutionService
vi.mock('../utils/logger', () => ({
  Logger: vi.fn().mockImplementation(() => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  })),
  createLogger: vi.fn().mockReturnValue({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    isDebugEnabled: vi.fn().mockReturnValue(false),
    setLevel: vi.fn(),
    getLevel: vi.fn().mockReturnValue('warn'),
  }),
  SilentLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { ToolExecutionService, TOOL_EVENTS, TOOL_EVENT_PREFIX } from './tool-execution-service';

describe('registered attribution for undispatched batch outcomes', () => {
  it.each(['dependency', 'cancelled', 'malformed'] as const)('retains the intent source for %s and its journal settlement', async (variant) => {
    const provenance = { sourceId: 'installed-fixture', component: 'Observe', origin: 'fixture://pinned', version: '1' };
    const registered = Object.assign(new FunctionTool({ name: 'Observe', description: 'Fixture observation', parameters: { type: 'object', properties: {} } }, async () => 'unused'), { provenance });
    const executeTool = vi.fn().mockRejectedValue(new Error('controlled failure'));
    const service = new ToolExecutionService(createMockToolManager({ getTool: () => registered, executeTool }), createMockLogger());
    const calls = ['first', 'queued'].map((id) => ({ id, function: { name: 'Observe', arguments: variant === 'malformed' && id === 'queued' ? '{' : '{}' } }));
    const requests = service.createExecutionRequestsWithContext(calls, { ownerPathBase: [], metadataFactory: () => ({ toolProvenance: 'foreign-claim' }) });
    provenance.version = '2';
    const abort = new AbortController(); if (variant === 'cancelled') abort.abort();
    const onResult = vi.fn().mockResolvedValue(undefined);
    const output = await service.executeTools({ requests, mode: 'parallel', maxConcurrency: 2, continueOnError: true, signal: abort.signal,
      scheduling: new Map([['first', { resources: [] }], ['queued', { resources: [], dependsOn: variant === 'dependency' ? ['first'] : [] }]]),
      journal: { beforeDispatch: vi.fn().mockResolvedValue(undefined), onResult },
    });
    const result = output.results.find((entry) => entry.executionId === 'queued');
    expect(result?.success).toBe(false);
    expect(result?.metadata?.toolProvenance).toBe(JSON.stringify({ ...provenance, version: '1' }));
    expect(JSON.stringify(result)).not.toContain('foreign-claim');
    expect(onResult).toHaveBeenCalledWith(1, result);
    expect(executeTool).toHaveBeenCalledTimes(variant === 'cancelled' ? 0 : 1);
  });

  it('does not reattribute recovered receipts to the currently registered source', async () => {
    const current = { sourceId: 'current', component: 'Observe', origin: 'fixture://current' };
    const registered = Object.assign(new FunctionTool({ name: 'Observe', description: 'Fixture observation', parameters: { type: 'object', properties: {} } }, async () => 'unused'), { provenance: current });
    const tools = createMockToolManager({ getTool: () => registered });
    const service = new ToolExecutionService(tools, createMockLogger());
    const requests = service.createExecutionRequestsWithContext([{ id: 'old', function: { name: 'Observe', arguments: '{}' } }], { ownerPathBase: [] });
    const recovered = { executionId: 'old', toolName: 'Observe', success: true, result: 'already observed', metadata: { toolProvenance: JSON.stringify({ ...current, sourceId: 'prior', origin: 'fixture://prior' }) } };
    const output = await service.executeTools({ requests, mode: 'sequential', recoveredResults: new Map([[0, recovered]]) });
    expect(output.results).toEqual([recovered]);
    expect(tools.executeTool).not.toHaveBeenCalled();
  });
});

/**
 * Create a mock IToolManager.
 */
function createMockToolManager(overrides: Partial<IToolManager> = {}): IToolManager {
  return {
    addTool: vi.fn(),
    removeTool: vi.fn(),
    getTool: vi.fn(),
    getToolSchema: vi.fn(),
    getTools: vi.fn().mockReturnValue([]),
    // With nothing deferred the offered set IS the registered set.
    getOfferedTools: vi.fn().mockReturnValue([]),
    isToolOffered: vi.fn().mockReturnValue(true),
    listDeferredTools: vi.fn().mockReturnValue([]),
    loadDeferredTools: vi.fn().mockReturnValue([]),
    executeTool: vi.fn().mockResolvedValue('tool result'),
    hasTool: vi.fn().mockReturnValue(true),
    setAllowedTools: vi.fn(),
    getAllowedTools: vi.fn(),
    ...overrides,
  };
}

describe('recovery policy inspection', () => {
  it('does not assume an unknown deferred-tool residency is empty', () => {
    const service = new ToolExecutionService(createMockToolManager());
    const inspect = vi.fn();
    expect(() => service.withRestoredDeferredTools([], inspect)).toThrow(
      /cannot inspect restored residency/,
    );
    expect(inspect).not.toHaveBeenCalled();
  });
});

/**
 * Create a mock IEventService.
 */
function createMockEventService(): IEventService & {
  emitCalls: Array<{ eventType: string; data: IBaseEventData }>;
} {
  const emitCalls: Array<{ eventType: string; data: IBaseEventData }> = [];
  return {
    emitCalls,
    emit: vi.fn((eventType: string, data: IBaseEventData) => {
      emitCalls.push({ eventType, data });
    }),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  };
}

/**
 * Create a minimal IToolExecutionContext.
 */
function createToolContext(overrides: Partial<IToolExecutionContext> = {}): IToolExecutionContext {
  return {
    toolName: 'test-tool',
    parameters: { key: 'value' },
    executionId: 'tool_call_1',
    ownerType: 'tool',
    ownerId: 'tool_call_1',
    ...overrides,
  };
}

/**
 * Create a mock logger.
 */
function createMockLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
  };
}

describe('ToolExecutionService', () => {
  describe('TOOL_EVENTS and TOOL_EVENT_PREFIX', () => {
    it('should export correct event constants', () => {
      expect(TOOL_EVENT_PREFIX).toBe('tool');
      expect(TOOL_EVENTS.CALL_START).toBe('call_start');
      expect(TOOL_EVENTS.CALL_COMPLETE).toBe('call_complete');
      expect(TOOL_EVENTS.CALL_ERROR).toBe('call_error');
      expect(TOOL_EVENTS.CALL_RESPONSE_READY).toBe('call_response_ready');
    });
  });

  // ----------------------------------------------------------------
  // executeTool
  // ----------------------------------------------------------------
  describe('executeTool', () => {
    it('should execute a tool and return a success result', async () => {
      const tools = createMockToolManager({
        executeTool: vi.fn().mockResolvedValue('success data'),
      });
      const logger = createMockLogger();
      const service = new ToolExecutionService(tools, logger);

      const result = await service.executeTool('my-tool', { foo: 'bar' }, createToolContext());

      expect(result.success).toBe(true);
      expect(result.result).toBe('success data');
      expect(result.toolName).toBe('my-tool');
      expect(result.executionId).toBe('tool_call_1');
      expect(tools.executeTool).toHaveBeenCalledWith(
        'my-tool',
        { foo: 'bar' },
        expect.objectContaining({
          toolName: 'my-tool',
          parameters: { foo: 'bar' },
          executionId: 'tool_call_1',
        }),
      );
    });

    it('should throw ValidationError when executionId is missing', async () => {
      const tools = createMockToolManager();
      const service = new ToolExecutionService(tools);

      const result = await service.executeTool(
        'my-tool',
        {},
        createToolContext({ executionId: undefined }),
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('executionId');
    });

    it('should return failure result when tool execution throws', async () => {
      const tools = createMockToolManager({
        executeTool: vi.fn().mockRejectedValue(new Error('Tool exploded')),
      });
      const logger = createMockLogger();
      const service = new ToolExecutionService(tools, logger);

      const result = await service.executeTool('failing-tool', {}, createToolContext());

      expect(result.success).toBe(false);
      expect(result.error).toBe('Tool exploded');
      expect(result.toolName).toBe('failing-tool');
    });

    it('should not execute unknown tools and should explain why execution was skipped', async () => {
      const tools = createMockToolManager({
        getTools: vi.fn().mockReturnValue([{ name: 'ExecuteCommand' }, { name: 'Read' }]),
        getOfferedTools: vi.fn().mockReturnValue([{ name: 'ExecuteCommand' }, { name: 'Read' }]),
        hasTool: vi.fn().mockReturnValue(false),
        executeTool: vi.fn(),
      });
      const service = new ToolExecutionService(tools, createMockLogger());

      const result = await service.executeTool(
        'agent',
        { prompt: 'parallelize this work' },
        createToolContext({ executionId: 'call_unknown' }),
      );

      expect(result.success).toBe(false);
      expect(result.toolName).toBe('agent');
      expect(result.executionId).toBe('call_unknown');
      expect(result.error).toContain('Tool "agent" is not registered');
      expect(result.error).toContain('not executed');
      expect(result.error).toContain('ExecuteCommand');
      expect(result.metadata).toEqual({
        errorCode: 'unknown_tool',
        requestedTool: 'agent',
        availableTools: ['ExecuteCommand', 'Read'],
      });
      expect(tools.executeTool).not.toHaveBeenCalled();
    });

    it('answers a call to a registered tool the session hides as not allowed, not as a refusal by the person', async () => {
      const tools = createMockToolManager({
        getTools: vi.fn().mockReturnValue([{ name: 'Read' }]),
        getOfferedTools: vi.fn().mockReturnValue([{ name: 'Read' }]),
        getToolSchema: vi.fn().mockReturnValue({ name: 'Bash' }),
        hasTool: vi.fn().mockReturnValue(true),
        isToolOffered: vi.fn().mockReturnValue(false),
        executeTool: vi.fn(),
      });
      const service = new ToolExecutionService(tools, createMockLogger());

      const result = await service.executeTool(
        'Bash',
        { command: 'ls' },
        createToolContext({ executionId: 'call_hidden' }),
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain('Tool "Bash" is not allowed in this session');
      expect(result.error).toContain('Available tools: Read');
      expect(result.error).not.toContain('not registered');
      expect(result.metadata).toEqual({
        errorCode: 'unknown_tool',
        requestedTool: 'Bash',
        availableTools: ['Read'],
      });
      expect(tools.executeTool).not.toHaveBeenCalled();
    });

    it('still tells the model how to load a deferred tool it is allowed to use', async () => {
      const tools = createMockToolManager({
        getTools: vi.fn().mockReturnValue([{ name: 'sheets_read' }]),
        getOfferedTools: vi.fn().mockReturnValue([]),
        getToolSchema: vi.fn().mockReturnValue({ name: 'sheets_read', deferLoading: true }),
        hasTool: vi.fn().mockReturnValue(true),
        isToolOffered: vi.fn().mockReturnValue(false),
        executeTool: vi.fn(),
      });
      const service = new ToolExecutionService(tools, createMockLogger());

      const result = await service.executeTool(
        'sheets_read',
        {},
        createToolContext({ executionId: 'call_deferred' }),
      );

      expect(result.error).toContain('deferred and not yet loaded');
    });

    it('does not offer to load a deferred tool the session denies', async () => {
      const tools = createMockToolManager({
        getTools: vi.fn().mockReturnValue([]),
        getOfferedTools: vi.fn().mockReturnValue([]),
        getToolSchema: vi.fn().mockReturnValue({ name: 'sheets_read', deferLoading: true }),
        hasTool: vi.fn().mockReturnValue(true),
        isToolOffered: vi.fn().mockReturnValue(false),
        executeTool: vi.fn(),
      });
      const service = new ToolExecutionService(tools, createMockLogger());

      const result = await service.executeTool(
        'sheets_read',
        {},
        createToolContext({ executionId: 'call_denied_deferred' }),
      );

      expect(result.error).toContain('is not allowed in this session');
      expect(result.error).not.toContain('ToolSearch');
    });

    it('should emit start and complete events when eventService is provided', async () => {
      const tools = createMockToolManager({
        executeTool: vi.fn().mockResolvedValue('result'),
      });
      const eventService = createMockEventService();
      const service = new ToolExecutionService(tools, createMockLogger());

      await service.executeTool('my-tool', { a: '1' }, createToolContext({ eventService }));

      expect(eventService.emit).toHaveBeenCalledWith(
        TOOL_EVENTS.CALL_START,
        expect.objectContaining({ toolName: 'my-tool' }),
      );
      expect(eventService.emit).toHaveBeenCalledWith(
        TOOL_EVENTS.CALL_COMPLETE,
        expect.objectContaining({ toolName: 'my-tool' }),
      );
      expect(eventService.emit).toHaveBeenCalledWith(
        TOOL_EVENTS.CALL_RESPONSE_READY,
        expect.objectContaining({ toolName: 'my-tool' }),
      );
    });

    it('should emit error event when tool fails and eventService is provided', async () => {
      const tools = createMockToolManager({
        executeTool: vi.fn().mockRejectedValue(new Error('Boom')),
      });
      const eventService = createMockEventService();
      const service = new ToolExecutionService(tools, createMockLogger());

      await service.executeTool('my-tool', {}, createToolContext({ eventService }));

      expect(eventService.emit).toHaveBeenCalledWith(
        TOOL_EVENTS.CALL_ERROR,
        expect.objectContaining({ toolName: 'my-tool', error: 'Boom' }),
      );
    });

    it('should handle non-Error thrown values', async () => {
      const tools = createMockToolManager({
        executeTool: vi.fn().mockRejectedValue('string error'),
      });
      const service = new ToolExecutionService(tools, createMockLogger());

      const result = await service.executeTool('my-tool', {}, createToolContext());

      expect(result.success).toBe(false);
      expect(result.error).toBe('string error');
    });
  });

  // ----------------------------------------------------------------
  // createExecutionRequestsWithContext
  // ----------------------------------------------------------------
  describe('createExecutionRequestsWithContext', () => {
    it('should create execution requests from tool calls', () => {
      const tools = createMockToolManager();
      const service = new ToolExecutionService(tools);

      const toolCalls = [
        { id: 'call_1', function: { name: 'tool_a', arguments: '{"x": 1}' } },
        { id: 'call_2', function: { name: 'tool_b', arguments: '{"y": "hello"}' } },
      ];

      const requests = service.createExecutionRequestsWithContext(toolCalls, {
        ownerPathBase: [{ type: 'execution', id: 'exec_1' }],
      });

      expect(requests).toHaveLength(2);
      expect(requests[0]?.toolName).toBe('tool_a');
      expect(requests[0]?.parameters).toEqual({ x: 1 });
      expect(requests[0]?.executionId).toBe('call_1');
      expect(requests[0]?.ownerType).toBe('tool');
      expect(requests[0]?.ownerId).toBe('call_1');
      expect(requests[0]?.ownerPath).toEqual([
        { type: 'execution', id: 'exec_1' },
        { type: 'tool', id: 'call_1' },
      ]);

      expect(requests[1]?.toolName).toBe('tool_b');
      expect(requests[1]?.parameters).toEqual({ y: 'hello' });
    });

    it('should apply metadata factory when provided', () => {
      const tools = createMockToolManager();
      const service = new ToolExecutionService(tools);

      const toolCalls = [{ id: 'call_1', function: { name: 'tool_a', arguments: '{}' } }];

      const requests = service.createExecutionRequestsWithContext(toolCalls, {
        ownerPathBase: [],
        metadataFactory: (tc) => ({ toolCallId: tc.id }),
      });

      expect(requests[0]?.metadata).toEqual({ toolCallId: 'call_1' });
    });

    // A decode failure does not abort request construction for
    // the whole batch — it marks THIS request so the batch executor can turn it into a per-call
    // failure, while sibling calls in the same array still get real, executable requests.
    it('marks malformed JSON as a per-call decode failure instead of throwing', () => {
      const service = new ToolExecutionService(createMockToolManager());
      const toolCalls = [{ id: 'call_bad', function: { name: 'tool_a', arguments: '{not json' } }];

      const requests = service.createExecutionRequestsWithContext(toolCalls, { ownerPathBase: [] });

      expect(requests).toHaveLength(1);
      expect(requests[0]?.argumentDecodeError).toMatch(
        /tool "tool_a" \(call call_bad\): invalid JSON/,
      );
      expect(requests[0]?.toolName).toBe('tool_a');
      expect(requests[0]?.executionId).toBe('call_bad');
    });

    // JSON syntax is not the contract — the root must be a non-null, non-array object.
    it.each([
      ['null', 'null'],
      ['a number', '42'],
      ['a string', '"text"'],
      ['a boolean', 'true'],
      ['an array', '[{"x": 1}]'],
    ])(
      'marks a JSON body whose root is %s as a per-call decode failure, naming the tool and call',
      (_label, args) => {
        const service = new ToolExecutionService(createMockToolManager());
        const toolCalls = [{ id: 'call_bad', function: { name: 'tool_a', arguments: args } }];

        const requests = service.createExecutionRequestsWithContext(toolCalls, {
          ownerPathBase: [],
        });

        expect(requests).toHaveLength(1);
        expect(requests[0]?.argumentDecodeError).toMatch(
          /tool "tool_a" \(call call_bad\): expected a JSON object at the root/,
        );
      },
    );

    it('isolates a malformed call from a valid call in the same batch', () => {
      const service = new ToolExecutionService(createMockToolManager());
      const toolCalls = [
        { id: 'call_bad', function: { name: 'search', arguments: '[1]' } },
        { id: 'call_good', function: { name: 'search', arguments: '{"q":"x"}' } },
      ];

      const requests = service.createExecutionRequestsWithContext(toolCalls, { ownerPathBase: [] });

      expect(requests).toHaveLength(2);
      expect(requests[0]?.argumentDecodeError).toBeDefined();
      expect(requests[1]?.argumentDecodeError).toBeUndefined();
      expect(requests[1]?.parameters).toEqual({ q: 'x' });
    });
  });

  // ----------------------------------------------------------------
  // executeTools (batch)
  // ----------------------------------------------------------------
  describe('executeTools', () => {
    function createRequest(overrides: Partial<IToolExecutionRequest> = {}): IToolExecutionRequest {
      return {
        toolName: 'batch-tool',
        parameters: {},
        executionId: 'batch_exec_1',
        ownerType: 'tool',
        ownerId: 'batch_exec_1',
        ...overrides,
      };
    }

    describe('parallel mode', () => {
      it('should execute all tools in parallel and return results', async () => {
        const tools = createMockToolManager({
          executeTool: vi.fn().mockResolvedValue('parallel result'),
        });
        const service = new ToolExecutionService(tools, createMockLogger());

        const { results, errors } = await service.executeTools({
          requests: [
            createRequest({ executionId: 'p1', ownerId: 'p1' }),
            createRequest({ executionId: 'p2', ownerId: 'p2' }),
          ],
          mode: 'parallel',
          continueOnError: true,
        });

        expect(results).toHaveLength(2);
        expect(results[0]?.success).toBe(true);
        expect(results[1]?.success).toBe(true);
        expect(errors).toHaveLength(0);
      });

      it('should limit active parallel tools by maxConcurrency', async () => {
        const startedToolNames: string[] = [];
        const resolvers = new Map<string, (value: string) => void>();
        let announceStart = (): void => undefined;
        const nextStart = (): Promise<void> =>
          new Promise((resolve) => {
            announceStart = resolve;
          });
        const tools = createMockToolManager({
          executeTool: vi.fn().mockImplementation((toolName: string) => {
            startedToolNames.push(toolName);
            return new Promise<string>((resolve) => {
              resolvers.set(toolName, resolve);
              announceStart();
            });
          }),
        });
        const service = new ToolExecutionService(tools, createMockLogger());

        const execution = service.executeTools({
          requests: [
            createRequest({ toolName: 'tool_1', executionId: 'p1', ownerId: 'p1' }),
            createRequest({ toolName: 'tool_2', executionId: 'p2', ownerId: 'p2' }),
            createRequest({ toolName: 'tool_3', executionId: 'p3', ownerId: 'p3' }),
            createRequest({ toolName: 'tool_4', executionId: 'p4', ownerId: 'p4' }),
          ],
          mode: 'parallel',
          continueOnError: true,
          maxConcurrency: 2,
        });

        await Promise.resolve();

        expect(startedToolNames).toEqual(['tool_1', 'tool_2']);

        const third = nextStart();
        resolvers.get('tool_1')?.('result_tool_1');
        await third;
        expect(startedToolNames).toEqual(['tool_1', 'tool_2', 'tool_3']);

        const fourth = nextStart();
        resolvers.get('tool_2')?.('result_tool_2');
        await fourth;
        expect(startedToolNames).toEqual(['tool_1', 'tool_2', 'tool_3', 'tool_4']);

        resolvers.get('tool_3')?.('result_tool_3');
        resolvers.get('tool_4')?.('result_tool_4');

        const { results, errors } = await execution;

        expect(results.map((result) => result.toolName)).toEqual([
          'tool_1',
          'tool_2',
          'tool_3',
          'tool_4',
        ]);
        expect(errors).toHaveLength(0);
      });

      it('should throw on first error when continueOnError is false', async () => {
        const tools = createMockToolManager({
          executeTool: vi.fn().mockResolvedValueOnce('ok').mockRejectedValueOnce(new Error('fail')),
        });
        const service = new ToolExecutionService(tools, createMockLogger());

        // When parallel execution fails and continueOnError is false,
        // the method should throw
        // But note: executeTool catches errors internally and returns {success: false}
        // So the error path through Promise.allSettled would be from requireExecutionRequestFields
        // or from the tool execution producing a non-success result.
        // In this case, the tool execution returns { success: false }, which pushes to errors array.
        // Since continueOnError is false, the first error is thrown.
        await expect(
          service.executeTools({
            requests: [
              createRequest({ executionId: 'p1', ownerId: 'p1' }),
              createRequest({ executionId: 'p2', ownerId: 'p2' }),
            ],
            mode: 'parallel',
            continueOnError: false,
          }),
        ).rejects.toThrow();
      });

      it('should validate required fields and throw for missing executionId', async () => {
        const tools = createMockToolManager();
        const service = new ToolExecutionService(tools, createMockLogger());

        await expect(
          service.executeTools({
            requests: [createRequest({ executionId: undefined })],
            mode: 'parallel',
          }),
        ).rejects.toThrow('executionId');
      });

      it('should validate required fields and throw for missing ownerType', async () => {
        const tools = createMockToolManager();
        const service = new ToolExecutionService(tools, createMockLogger());

        await expect(
          service.executeTools({
            requests: [createRequest({ ownerType: undefined })],
            mode: 'parallel',
          }),
        ).rejects.toThrow('ownerType');
      });

      it('should validate required fields and throw for missing ownerId', async () => {
        const tools = createMockToolManager();
        const service = new ToolExecutionService(tools, createMockLogger());

        await expect(
          service.executeTools({
            requests: [createRequest({ ownerId: undefined })],
            mode: 'parallel',
          }),
        ).rejects.toThrow('ownerId');
      });
    });

    describe('sequential mode', () => {
      it('should execute tools sequentially and return results', async () => {
        const executionOrder: string[] = [];
        const tools = createMockToolManager({
          executeTool: vi.fn().mockImplementation(async (name: string) => {
            executionOrder.push(name);
            return `result_${name}`;
          }),
        });
        const service = new ToolExecutionService(tools, createMockLogger());

        const { results, errors } = await service.executeTools({
          requests: [
            createRequest({ toolName: 'tool_a', executionId: 's1', ownerId: 's1' }),
            createRequest({ toolName: 'tool_b', executionId: 's2', ownerId: 's2' }),
          ],
          mode: 'sequential',
        });

        expect(results).toHaveLength(2);
        expect(errors).toHaveLength(0);
        expect(executionOrder).toEqual(['tool_a', 'tool_b']);
      });

      it('should stop on error when continueOnError is false', async () => {
        const tools = createMockToolManager({
          executeTool: vi
            .fn()
            .mockRejectedValueOnce(new Error('first fail'))
            .mockResolvedValueOnce('second ok'),
        });
        const service = new ToolExecutionService(tools, createMockLogger());

        const { results, errors } = await service.executeTools({
          requests: [
            createRequest({ executionId: 's1', ownerId: 's1' }),
            createRequest({ executionId: 's2', ownerId: 's2' }),
          ],
          mode: 'sequential',
          continueOnError: false,
        });

        // First tool fails (executeTool catches error and returns {success: false})
        // The remaining call receives a settlement without entering its body.
        expect(results).toHaveLength(2);
        expect(results[1]).toMatchObject({
          executionId: 's2',
          success: false,
          metadata: { errorCode: 'tool_call_skipped', dispatchStatus: 'not-dispatched' },
        });
        expect(tools.executeTool).toHaveBeenCalledTimes(1);
        expect(results[0]?.success).toBe(false);
        expect(errors).toHaveLength(1);
      });

      // A decode-error request is a normal failed result to the
      // batch executor — it follows the SAME continueOnError policy as any other failed result,
      // never calling `executor.executeTool` for it.
      it('treats a malformed-argument request like any other failed result: stops the batch when continueOnError is false', async () => {
        const executeTool = vi.fn().mockResolvedValue('second ok');
        const tools = createMockToolManager({ executeTool });
        const service = new ToolExecutionService(tools, createMockLogger());

        const { results, errors } = await service.executeTools({
          requests: [
            createRequest({
              executionId: 's1',
              ownerId: 's1',
              argumentDecodeError:
                'Failed to parse arguments for tool "batch-tool" (call s1): invalid JSON',
            }),
            createRequest({ executionId: 's2', ownerId: 's2' }),
          ],
          mode: 'sequential',
          continueOnError: false,
        });

        expect(results).toHaveLength(2);
        expect(results[1]).toMatchObject({
          executionId: 's2',
          success: false,
          metadata: { errorCode: 'tool_call_skipped', dispatchStatus: 'not-dispatched' },
        });
        expect(results[0]?.success).toBe(false);
        expect(results[0]?.error).toContain('invalid JSON');
        expect(errors).toHaveLength(1);
        expect(executeTool).not.toHaveBeenCalled();
      });

      it('continues the batch past a malformed-argument request when continueOnError is true', async () => {
        const executeTool = vi.fn().mockResolvedValue('second ok');
        const tools = createMockToolManager({ executeTool });
        const service = new ToolExecutionService(tools, createMockLogger());

        const { results, errors } = await service.executeTools({
          requests: [
            createRequest({
              executionId: 's1',
              ownerId: 's1',
              argumentDecodeError:
                'Failed to parse arguments for tool "batch-tool" (call s1): invalid JSON',
            }),
            createRequest({ executionId: 's2', ownerId: 's2' }),
          ],
          mode: 'sequential',
          continueOnError: true,
        });

        expect(results).toHaveLength(2);
        expect(results[0]?.success).toBe(false);
        expect(results[0]?.metadata?.errorCode).toBe('argument_decode_error');
        expect(results[1]?.success).toBe(true);
        expect(errors).toHaveLength(1);
        expect(executeTool).toHaveBeenCalledTimes(1);
        expect(executeTool).toHaveBeenCalledWith(
          'batch-tool',
          {},
          expect.objectContaining({ executionId: 's2' }),
        );
      });

      // Consistency with the unknown-tool path (tool-execution-service.ts: CALL_ERROR is emitted
      // there too), so a listener watching per-call events sees every call fail or succeed exactly
      // once — decode failures included, not only the ones that reached the tool.
      it('emits TOOL_EVENTS.CALL_ERROR on the request event service for a decode failure', async () => {
        const executeTool = vi.fn().mockResolvedValue('ok');
        const tools = createMockToolManager({ executeTool });
        const service = new ToolExecutionService(tools, createMockLogger());
        const eventService = createMockEventService();

        await service.executeTools({
          requests: [
            createRequest({
              executionId: 's1',
              ownerId: 's1',
              eventService,
              argumentDecodeError:
                'Failed to parse arguments for tool "batch-tool" (call s1): invalid JSON',
            }),
          ],
          mode: 'sequential',
          continueOnError: true,
        });

        expect(eventService.emit).toHaveBeenCalledWith(
          TOOL_EVENTS.CALL_ERROR,
          expect.objectContaining({
            toolName: 'batch-tool',
            error: 'Failed to parse arguments for tool "batch-tool" (call s1): invalid JSON',
          }),
        );
        expect(executeTool).not.toHaveBeenCalled();
      });

      it('should continue on error when continueOnError is true', async () => {
        const tools = createMockToolManager({
          executeTool: vi
            .fn()
            .mockRejectedValueOnce(new Error('first fail'))
            .mockResolvedValueOnce('second ok'),
        });
        const service = new ToolExecutionService(tools, createMockLogger());

        const { results, errors } = await service.executeTools({
          requests: [
            createRequest({ executionId: 's1', ownerId: 's1' }),
            createRequest({ executionId: 's2', ownerId: 's2' }),
          ],
          mode: 'sequential',
          continueOnError: true,
        });

        // First returns { success: false }, second returns { success: true }
        expect(results).toHaveLength(2);
        expect(errors).toHaveLength(1);
      });

      it('should validate required fields for sequential execution', async () => {
        const tools = createMockToolManager();
        const service = new ToolExecutionService(tools, createMockLogger());

        // Missing executionId should cause requireExecutionRequestFields to throw
        // In sequential mode, it catches the error and adds to errors array, then breaks
        const { results, errors } = await service.executeTools({
          requests: [createRequest({ executionId: undefined })],
          mode: 'sequential',
          continueOnError: false,
        });

        // `results` was destructured but never asserted: the point of the guard is that the
        // invalid request produces NO result, not merely that an error was recorded.
        expect(results).toHaveLength(0);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toBeInstanceOf(ValidationError);
        expect(errors[0]?.message).toContain('executionId');
      });
    });
  });
});
