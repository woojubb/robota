import { describe, expect, it, vi } from 'vitest';
import { FunctionTool } from '@robota-sdk/agent-core';
import { Session } from '../session.js';
import { SessionBusyError } from '../turn-claim.js';
import type { IAIProvider, IToolExecutionContext, IHookTypeExecutor } from '@robota-sdk/agent-core';
import type { ISessionCommonOptions } from '../session-types.js';

function fixture(
  execute: (context?: IToolExecutionContext) => Promise<string> = async () => 'ok',
  overrides: Partial<ISessionCommonOptions> = {},
) {
  const chat = vi.fn<IAIProvider['chat']>();
  const handler = vi.fn(async () => true);
  const tool = new FunctionTool(
    { name: 'Write', description: 'test tool', parameters: { type: 'object', properties: {} } },
    async (_args, context) => execute(context),
  );
  const session = new Session({
    model: 'test-model',
    hookTypeExecutors: [],
    cwd: '/tmp',
    tools: [tool],
    provider: {
      name: 'test',
      version: '1',
      chat,
      generateResponse: vi.fn<IAIProvider['generateResponse']>(),
      supportsTools: () => true,
      validateConfig: () => true,
    },
    systemMessage: 'test',
    terminal: {
      write: vi.fn(),
      writeLine: vi.fn(),
      writeMarkdown: vi.fn(),
      writeError: vi.fn(),
      prompt: vi.fn(async () => ''),
      select: vi.fn(async () => 0),
      spinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
    },
    permissionHandler: handler,
    ...overrides,
  });
  return { session, chat, handler };
}

describe('direct session runtime tools', () => {
  it('does not start the tool if cancellation arrives while its pre-hook is running', async () => {
    let release!: () => void;
    let started!: () => void;
    const active = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const executor: IHookTypeExecutor = {
      type: 'command',
      execute: async () => {
        started();
        await held;
        return { outcome: 'allow', source: 'command', stdout: '' };
      },
    };
    const execute = vi.fn(async () => 'should not execute');
    const { session } = fixture(execute, {
      permissions: { allow: ['Write'], deny: [] },
      hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'test' }] }] },
      hookTypeExecutors: [executor],
    });
    const controller = new AbortController();
    const result = session.invokeRuntimeTool('Write', {}, { signal: controller.signal });
    await active;
    controller.abort();
    release();
    try {
      expect(await result).toMatchObject({ success: false });
      expect(execute).not.toHaveBeenCalled();
    } finally {
      await session.shutdown();
    }
  });

  it('uses the normal pre/post hook and tool event path and preserves hook denials', async () => {
    const events: string[] = [];
    let deny = false;
    const executor: IHookTypeExecutor = {
      type: 'command',
      execute: async (_definition, input) => {
        events.push(input.hook_event_name);
        return deny
          ? { outcome: 'deny', source: 'command', reason: 'blocked by hook' }
          : { outcome: 'allow', source: 'command', stdout: '' };
      },
    };
    const group = [{ matcher: '', hooks: [{ type: 'command', command: 'test' }] }];
    const execute = vi.fn(async () => 'done');
    const { session } = fixture(execute, {
      permissions: { allow: ['Write'], deny: [] },
      hooks: { PreToolUse: group, PostToolUse: group },
      hookTypeExecutors: [executor],
    });
    const toolEvents: string[] = [];
    session.getEventService().subscribe((type) => toolEvents.push(type));
    try {
      expect(await session.invokeRuntimeTool('Write', {})).toMatchObject({ success: true });
      expect(events).toContain('PreToolUse');
      expect(events).toContain('PostToolUse');
      expect(toolEvents.some((type) => type.endsWith('call_complete'))).toBe(true);
      deny = true;
      expect(await session.invokeRuntimeTool('Write', {})).toMatchObject({ success: false });
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      await session.shutdown();
    }
  });

  it('rejects already-cancelled calls and turns without executing and releases the claim', async () => {
    const execute = vi.fn(async () => 'done');
    const { session, chat } = fixture(execute, { permissions: { allow: ['Write'], deny: [] } });
    const caller = new AbortController();
    caller.abort();
    try {
      await expect(
        session.invokeRuntimeTool('Write', {}, { signal: caller.signal }),
      ).rejects.toThrow();
      await expect(
        session.run('cancelled', undefined, { signal: caller.signal }),
      ).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
      expect(chat).not.toHaveBeenCalled();
      expect(session.isRunning()).toBe(false);
      expect(await session.invokeRuntimeTool('Write', {})).toMatchObject({ success: true });
    } finally {
      await session.shutdown();
    }
  });

  it('holds the shared claim through cancellation and shutdown until the tool settles', async () => {
    let finish!: () => void;
    let started!: () => void;
    const active = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const order: string[] = [];
    let signal: AbortSignal | undefined;
    const { session } = fixture(
      async (context) => {
        signal = context?.signal;
        started();
        await held;
        order.push('tool settled');
        return 'done';
      },
      {
        permissions: { allow: ['Write'], deny: [] },
        sessionLogger: {
          log: (_sessionId, event) => {
            if (event === 'session_shutdown') order.push('shutdown went on');
          },
        },
      },
    );
    const caller = new AbortController();
    const first = session.invokeRuntimeTool('Write', {}, { signal: caller.signal });
    expect(session.isRunning()).toBe(true);
    await active;
    await expect(session.invokeRuntimeTool('Write', {})).rejects.toBeInstanceOf(SessionBusyError);
    await expect(session.run('overlap')).rejects.toBeInstanceOf(SessionBusyError);
    caller.abort();
    expect(signal?.aborted).toBe(true);
    expect(session.isRunning()).toBe(true);
    const stopping = session.shutdown();
    // An idle session shuts down to the end meanwhile: a shutdown that did not wait for its tool,
    // begun before it, would have gone on by then.
    await fixture().session.shutdown();
    expect(order).toEqual([]);
    await expect(session.invokeRuntimeTool('Write', {})).rejects.toThrow('shutting down');
    finish();
    await first;
    await stopping;
    expect(order).toEqual(['tool settled', 'shutdown went on']);
    expect(session.isRunning()).toBe(false);
    await expect(session.listRuntimeTools()).rejects.toThrow('shutting down');
  });

  it('puts a permission decision to the handler only when the caller asks for interaction', async () => {
    const execute = vi.fn(async () => 'ran');
    const handler = vi.fn(async () => false);
    const { session } = fixture(execute, { permissionHandler: handler });
    try {
      const unwatched = await session.invokeRuntimeTool('Write', {});
      expect(unwatched.success).toBe(false);
      expect(handler).not.toHaveBeenCalled();

      const refused = await session.invokeRuntimeTool(
        'Write',
        {},
        { permissionInteraction: 'interactive' },
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(refused.success).toBe(false);
      expect(execute).not.toHaveBeenCalled();

      const explicitDeny = await session.invokeRuntimeTool(
        'Write',
        {},
        { permissionInteraction: 'deny' },
      );
      expect(explicitDeny.success).toBe(false);
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      await session.shutdown();
    }
  });

  it('runs the tool when the person answering the interactive prompt approves', async () => {
    const execute = vi.fn(async () => 'ran');
    const handler = vi.fn(async () => true);
    const { session } = fixture(execute, { permissionHandler: handler });
    try {
      const result = await session.invokeRuntimeTool(
        'Write',
        {},
        { permissionInteraction: 'interactive' },
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ success: true });
      expect(execute).toHaveBeenCalledTimes(1);
    } finally {
      await session.shutdown();
    }
  });

  it("labels the call's tool events with the id its caller names, and mints one otherwise", async () => {
    const onToolExecution = vi.fn();
    const { session } = fixture(async () => 'ran', {
      permissions: { allow: ['Write'], deny: [] },
      onToolExecution,
    });
    const executionIds = (): Array<string | undefined> =>
      onToolExecution.mock.calls.map(([event]) => event.executionId);
    try {
      await session.invokeRuntimeTool('Write', {}, { executionId: 'direct-call-1' });
      expect(executionIds()).toEqual(['direct-call-1', 'direct-call-1']);

      onToolExecution.mockClear();
      await session.invokeRuntimeTool('Write', {});
      const minted = executionIds();
      expect(minted).toHaveLength(2);
      expect(minted[0]).toEqual(expect.any(String));
      expect(minted[0]).not.toBe('direct-call-1');
      expect(minted[1]).toBe(minted[0]);
    } finally {
      await session.shutdown();
    }
  });

  it('refuses interactive approval but invokes explicit allows through truncation and audit without a model call', async () => {
    const execute = vi.fn(async () => 'x'.repeat(40000));
    const denied = fixture(execute);
    const onToolExecution = vi.fn();
    const allowed = fixture(execute, {
      permissions: { allow: ['Write'], deny: [] },
      onToolExecution,
    });
    try {
      expect((await allowed.session.listRuntimeTools()).map((tool) => tool.name)).toEqual([
        'Write',
      ]);
      expect(await denied.session.invokeRuntimeTool('Write', {})).toMatchObject({ success: false });
      expect(denied.handler).not.toHaveBeenCalled();
      expect(execute).not.toHaveBeenCalled();
      const result = await allowed.session.invokeRuntimeTool('Write', {});
      expect(result.success).toBe(true);
      expect(typeof result.result).toBe('string');
      expect(String(result.result).length).toBeLessThan(40000);
      expect(onToolExecution).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'end', success: true }),
      );
      expect(allowed.chat).not.toHaveBeenCalled();
    } finally {
      await Promise.all([denied.session.shutdown(), allowed.session.shutdown()]);
    }
  });

  it('asks the permission handler only for a caller that answers its own prompts', async () => {
    // An MCP caller that can answer passes `interactive`; every other direct call still
    // denies without asking, which the case above pins.
    const execute = vi.fn(async () => 'written');
    const allowing = fixture(execute);
    const refusing = fixture(execute);
    refusing.handler.mockResolvedValue(false);
    try {
      expect(
        await allowing.session.invokeRuntimeTool(
          'Write',
          {},
          { permissionInteraction: 'interactive' },
        ),
      ).toMatchObject({ success: true });
      expect(allowing.handler).toHaveBeenCalledOnce();
      expect(
        await refusing.session.invokeRuntimeTool(
          'Write',
          {},
          { permissionInteraction: 'interactive' },
        ),
      ).toMatchObject({ success: false });
      expect(refusing.handler).toHaveBeenCalledOnce();
      expect(execute).toHaveBeenCalledTimes(1);
      expect(
        await allowing.session.invokeRuntimeTool('Write', {}, { permissionInteraction: 'deny' }),
      ).toMatchObject({ success: false });
      expect(allowing.handler).toHaveBeenCalledOnce();
    } finally {
      await Promise.all([allowing.session.shutdown(), refusing.session.shutdown()]);
    }
  });

  it('hands the session’s ask port only to a call whose caller answers its own prompts', async () => {
    const ask = vi.fn(async () => ({ type: 'answer' as const, values: ['yes'] }));
    const seen: boolean[] = [];
    const { session } = fixture(
      async (context) => {
        seen.push(context?.ask !== undefined);
        // Asked without a signal, as a tool may: the call's own cancellation still reaches it.
        await context?.ask?.({ id: 'q', title: 'Proceed?' });
        return 'asked';
      },
      { permissions: { allow: ['Write'], deny: [] }, ask },
    );
    try {
      await session.invokeRuntimeTool('Write', {});
      await session.invokeRuntimeTool('Write', {}, { permissionInteraction: 'interactive' });
      expect(seen).toEqual([false, true]);
      expect(ask).toHaveBeenCalledExactlyOnceWith(
        { id: 'q', title: 'Proceed?' },
        { signal: expect.any(AbortSignal) },
      );
    } finally {
      await session.shutdown();
    }
  });
});
