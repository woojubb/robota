import { rmSync } from 'node:fs';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { Session } from '@robota-sdk/agent-session';
import { createAgentMcpServer } from '@robota-sdk/agent-transport/mcp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { scriptedSession } from '../index.js';
import type { IHookTypeExecutor, IToolExecutionContext } from '@robota-sdk/agent-core';
import type { IMcpTransportSession } from '@robota-sdk/agent-transport/mcp';
import { writeTextCommand } from '../shell-command-fixture.js';

// A private home made by mkdtemp before any module that reads `homedir()` loads.
const isolatedHome = await vi.hoisted(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agent-mcp-functional-home-'));
});
vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  homedir: () => isolatedHome,
}));
afterAll(() => {
  rmSync(isolatedHome, { recursive: true, force: true });
});
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
async function connect(session: IMcpTransportSession) {
  const server = await createAgentMcpServer({ name: 'real-session', version: '1', session });
  const [peer, host] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'peer', version: '1' });
  cleanup.push(() => client.close());
  await Promise.all([client.connect(peer), server.connect(host)]);
  return client;
}
function toolSession(permission: 'allow' | 'deny' | 'ask') {
  const hooks: string[] = [];
  const execute = vi.fn(async () => 'x'.repeat(40000));
  const handler = vi.fn(async () => true);
  const hook: IHookTypeExecutor = {
    type: 'command',
    execute: async (_definition, input) => {
      hooks.push(input.hook_event_name);
      return { outcome: 'allow', source: 'command', stdout: '' };
    },
  };
  const group = [{ matcher: '', hooks: [{ type: 'command', command: 'test-hook' }] }];
  const session = new Session({
    model: 'test-model',
    cwd: isolatedHome,
    systemMessage: 'MCP test',
    provider: createScriptedProvider([]).provider,
    tools: [
      new FunctionTool(
        {
          name: 'Write',
          description: 'Bounded output',
          parameters: { type: 'object', properties: {} },
        },
        execute,
      ),
    ],
    permissions: {
      allow: permission === 'allow' ? ['Write'] : [],
      deny: permission === 'deny' ? ['Write'] : [],
    },
    permissionHandler: handler,
    hooks: { PreToolUse: group, PostToolUse: group },
    hookTypeExecutors: [hook],
    terminal: {
      write: vi.fn(),
      writeLine: vi.fn(),
      writeMarkdown: vi.fn(),
      writeError: vi.fn(),
      prompt: vi.fn(async () => ''),
      select: vi.fn(async () => 0),
      spinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
    },
  });
  cleanup.push(() => session.shutdown());
  const port: IMcpTransportSession = {
    listRuntimeTools: () => session.listRuntimeTools(),
    invokeRuntimeTool: (name, parameters, options) =>
      session.invokeRuntimeTool(name, parameters, options),
    submit: async () => {
      throw new Error('Submission not used by the runtime policy fixture');
    },
    // No prompt surface: the carrier is served without caller elicitation, so nothing subscribes.
    on: () => undefined,
    off: () => undefined,
    resolvePermission: () => undefined,
    resolveAsk: () => undefined,
    getActiveDriverId: () => null,
  };
  return { session, port, hooks, execute, handler };
}

describe('in-memory MCP with real session execution', () => {
  it('preserves hooks, permission, truncation, events and error isolation end to end', async () => {
    const allowed = toolSession('allow');
    const events: string[] = [];
    allowed.session.getEventService().subscribe((type) => events.push(type));
    const client = await connect(allowed.port);
    const result = await client.callTool({ name: 'Write' });
    expect(result.isError).toBe(false);
    expect(JSON.stringify(result)).toContain('truncated');
    expect(JSON.stringify(result).length).toBeLessThan(35000);
    expect(allowed.hooks).toEqual(expect.arrayContaining(['PreToolUse', 'PostToolUse']));
    expect(events.some((type) => type.endsWith('call_complete'))).toBe(true);
    expect(await client.callTool({ name: 'unknown' })).toMatchObject({ isError: true });
    expect(await client.callTool({ name: 'Write' })).toMatchObject({ isError: false });
    for (const permission of ['deny', 'ask'] as const) {
      const fixture = toolSession(permission);
      const denied = await connect(fixture.port);
      expect(await denied.callTool({ name: 'Write' })).toMatchObject({ isError: true });
      expect(fixture.execute).not.toHaveBeenCalled();
      expect(fixture.handler).not.toHaveBeenCalled();
    }
  });

  it('exports projected commands and executes file tools without a model turn', async () => {
    const harness = scriptedSession({
      turns: [],
      commandModules: [
        {
          name: 'test',
          systemCommands: [
            {
              name: 'echo',
              description: 'Echo',
              modelInvocable: true,
              lifecycle: 'blocking',
              execute: async () => ({ success: true, message: 'echoed' }),
            },
            {
              name: 'hidden',
              description: 'Hidden',
              modelInvocable: false,
              lifecycle: 'blocking',
              execute: async () => ({ success: true, message: 'hidden' }),
            },
          ],
        },
      ],
    });
    cleanup.push(() => harness.dispose());
    const client = await connect(harness.session);
    const names = (await client.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain('command_echo');
    expect(names).not.toContain('command_hidden');
    expect(names).not.toContain('agent_command_echo');
    const echoed = await client.callTool({ name: 'command_echo', arguments: { args: '' } });
    expect(echoed.isError).toBe(false);
    expect(JSON.stringify(echoed)).toContain('echoed');
    expect(
      await client.callTool({
        name: 'Bash',
        arguments: { command: writeTextCommand('result.txt', 'mcp') },
      }),
    ).toMatchObject({ isError: false });
    expect(harness.readFile('result.txt')).toBe('mcp');
    expect(harness.requests).toHaveLength(0);
    expect(harness.logEntries().some((entry) => entry.event === 'tool_call')).toBe(true);
  }, 20000);

  it('keeps a cancelled request owned until settlement and isolates a second session', async () => {
    let started!: (signal: AbortSignal) => void;
    const ready = new Promise<AbortSignal>((resolve) => {
      started = resolve;
    });
    let finish!: () => void;
    const hold = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const tool = new FunctionTool(
      {
        name: 'Blocking',
        description: 'Await release',
        parameters: { type: 'object', properties: {} },
      },
      async (_args, context?: IToolExecutionContext) => {
        if (!context?.signal) throw new Error('Missing signal');
        started(context.signal);
        await hold;
        return 'settled';
      },
    );
    const harness = scriptedSession({ turns: [], additionalTools: [tool] });
    cleanup.push(async () => {
      finish();
      await harness.dispose();
    });
    const client = await connect(harness.session);
    const controller = new AbortController();
    const call = client.callTool({ name: 'Blocking' }, { signal: controller.signal });
    const observed = call.then(
      () => 'unexpected-success',
      () => 'cancelled',
    );
    const signal = await ready;
    controller.abort();
    expect(await observed).toBe('cancelled');
    if (!signal.aborted) {
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    }
    expect(await client.callTool({ name: 'Bash', arguments: { command: 'exit 0' } })).toMatchObject(
      {
        isError: true,
      },
    );
    const independent = await connect(toolSession('allow').port);
    expect(await independent.callTool({ name: 'Write' })).toMatchObject({ isError: false });
    // The call lets the session go in the same step in which it says so.
    const released = new Promise<void>((resolve) => {
      harness.session.on('thinking', (busy) => {
        if (!busy) resolve();
      });
    });
    finish();
    await released;
    expect(harness.session.isExecuting()).toBe(false);
    expect(await client.callTool({ name: 'Bash', arguments: { command: 'exit 0' } })).toMatchObject(
      {
        isError: false,
      },
    );
  }, 20000);
});
