/**
 * End to end through the real session wrapper chain: with subprocess propagation on, the Bash child
 * sees a `TRACEPARENT` naming its own exported tool span, command hooks inside the prompt see the
 * prompt root, a hook outside any prompt sees nothing, and every spawner that inherits the
 * process environment sees nothing either.
 */
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { spawnInherited } from '@robota-sdk/agent-product/command/node';
import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createManagedShellProcessRunner } from '@robota-sdk/agent-executor/node';
import { InteractiveSession } from '@robota-sdk/agent-framework';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import { MCPActivationAdmissionService, MCPDefinitionRegistry } from '@robota-sdk/agent-mcp';
import { createStdioAdapter } from '@robota-sdk/agent-mcp/node';
import { createDefaultTools } from '@robota-sdk/agent-tools/defaults';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { ChildProcess } from 'node:child_process';
import type { TSubprocessTraceClass } from '@robota-sdk/agent-core';
import type { ILivePromptTraceBatch } from '@robota-sdk/agent-interface/analytics';

const testHost = createTestFrameworkHost();

const AMBIENT = '00-99999999999999999999999999999999-8888888888888888-01';

/** Prints the two values into `out/<name>`, and with a second name what it is given on stdin too. */
const PRINT_SCRIPT = `const { readFileSync, writeFileSync } = require('node:fs');
const [name, stdin] = process.argv.slice(2);
const { TRACEPARENT, TRACESTATE } = process.env;
writeFileSync('out/' + name, (TRACEPARENT || '-') + '|' + (TRACESTATE || '-'));
if (stdin) writeFileSync('out/' + stdin, readFileSync(0));
`;

/**
 * Every child here runs with `home` as its cwd, so the command names the script and its output file
 * relative to it: the text is literal, and the same in the shell of every platform.
 */
function printTo(...names: readonly string[]): string {
  return `node print.cjs ${names.join(' ')}`;
}

/**
 * The processes this process has started and that still run. A hook the session does not await is one
 * of them, so the session's own end does not say that every child has written.
 */
const running = new Set<Promise<void>>();
function follow(message: unknown): void {
  const { process: child } = message as { process: ChildProcess };
  const ended = new Promise<void>((resolve) => child.once('close', () => resolve()));
  running.add(ended);
  void ended.then(() => running.delete(ended));
}

async function childrenEnded(): Promise<void> {
  while (running.size > 0) await Promise.all(running);
}

describe('subprocess trace propagation through a real session', () => {
  let home: string;
  let out: string;

  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-subprocess-traceparent-')));
    out = join(home, 'out');
    mkdirSync(out);
    mkdirSync(join(home, '.test-product'));
    writeFileSync(join(home, 'print.cjs'), PRINT_SCRIPT);
    subscribe('child_process', follow);
    vi.stubEnv('HOME', home);
    vi.stubEnv('TRACEPARENT', AMBIENT);
    vi.stubEnv('TRACESTATE', 'vendor=ambient');
    const hook = (...names: readonly string[]) => [
      { matcher: '', hooks: [{ type: 'command', command: printTo(...names) }] },
    ];
    writeFileSync(
      join(home, '.test-product', 'settings.json'),
      JSON.stringify({
        hooks: {
          SessionStart: hook('session-start'),
          UserPromptSubmit: hook('prompt-submit', 'prompt-stdin'),
          PreToolUse: hook('pre-tool'),
          PostToolUse: hook('post-tool'),
        },
      }),
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await childrenEnded();
    unsubscribe('child_process', follow);
    rmSync(home, { recursive: true, force: true });
  });

  /** What a child wrote; every child has ended by the time `runPrompt` returns. */
  const written = (name: string): string => readFileSync(join(out, name), 'utf8');

  /** Starts a local MCP stdio server process the way the product admits one. */
  async function startMcpStdio(name: string): Promise<void> {
    const args = ['print.cjs', name];
    const definition = {
      name: 'probe',
      source: 'project' as const,
      origin: 'fixture',
      transport: 'stdio' as const,
      command: process.execPath,
      args,
      unsetVariables: [],
    };
    const request = new MCPDefinitionRegistry(
      [
        {
          name: 'probe',
          source: 'project',
          origin: 'fixture',
          status: 'resolved',
          definition,
          shadowed: [],
        },
      ],
      { workspace: { repositoryKey: home, trustState: 'trusted', generation: 1 } },
    ).list()[0]!;
    const admission = new MCPActivationAdmissionService();
    admission.approve(request);
    const adapter = createStdioAdapter({
      admission,
      authority: {
        allowedRoot: home,
        generation: '1',
        executables: [{ command: process.execPath, args: [args] }],
        environment: {
          HOME: home,
          // The server gets this environment and nothing else, and no Windows process starts without its root.
          ...(process.env.SystemRoot === undefined ? {} : { SystemRoot: process.env.SystemRoot }),
        },
      },
    });
    const admitted = await adapter.admit({ definition, activation: request });
    if (!admitted.ok) throw new Error('the probe MCP server was not admitted');
    const transport = adapter.construct(admitted.admitted);
    const ended = new Promise<void>((resolve) => (transport.onclose = resolve));
    await transport.start();
    // It only prints and ends.
    await ended;
    await transport.close();
  }

  /** A tool body that starts the never-list spawners while the prompt's trace is live. */
  function neverListProbe() {
    return new FunctionTool(
      {
        name: 'NeverListProbe',
        description: 'probe',
        parameters: { type: 'object', properties: {} },
      },
      async () => {
        writeFileSync(join(out, 'probe-process-env'), process.env['TRACEPARENT'] ?? '-');
        await spawnInherited(process.execPath, ['print.cjs', 'passthrough'], home);
        const handle = createManagedShellProcessRunner().start({
          taskId: 'bg-1',
          request: {
            kind: 'process',
            label: 'bg',
            mode: 'background',
            parentSessionId: 's',
            depth: 0,
            cwd: home,
            command: printTo('managed'),
          },
        });
        await handle.result;
        await startMcpStdio('mcp-stdio');
        return 'probed';
      },
    );
  }

  async function runPrompt(
    subprocesses: TSubprocessTraceClass[] | undefined,
  ): Promise<ILivePromptTraceBatch> {
    const bash = createDefaultTools({ cwd: home }).find((tool) => tool.getName() === 'Bash')!;
    const scripted = createScriptedProvider([
      { toolCalls: [{ name: 'Bash', args: { command: printTo('shell') } }] },
      { toolCalls: [{ name: 'NeverListProbe', args: {} }] },
      { text: 'done' },
    ]);
    const enqueue = vi.fn();
    const session = new InteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd: home,
      provider: scripted.provider,
      bare: true,
      permissionMode: 'bypassPermissions',
      additionalTools: [bash, neverListProbe()],
      maxTurns: 4,
      userSettingsSources: [
        createNodeHostSettingsSource('user', join(home, '.test-product', 'settings.json')),
      ],
      livePromptTrace: {
        enqueue,
        ...(subprocesses ? { traceContextPropagation: { allowedOrigins: [], subprocesses } } : {}),
      },
    });
    try {
      const handle = await session.submit('run the shell');
      await handle.completed;
    } finally {
      await session.shutdown();
      await childrenEnded();
    }
    expect(enqueue).toHaveBeenCalledOnce();
    return enqueue.mock.calls[0]![0] as ILivePromptTraceBatch;
  }

  it('names the exported Bash span to the shell and the prompt root to command hooks', async () => {
    const before = { ...process.env };
    const batch = await runPrompt(['shell', 'hooks']);
    expect(process.env).toEqual(before);

    const [shellTraceparent, shellState] = written('shell').split('|');
    expect(shellState).toBe('-');
    const [, traceId, spanId] = shellTraceparent!.split('-');
    const bashSpan = batch.children.flatMap((child) =>
      child.kind === 'tool' ? [child.trace] : [],
    )[0];
    expect(batch.root.traceId).toBe(traceId);
    expect(bashSpan?.spanId).toBe(spanId);

    const root = `00-${batch.root.traceId}-${batch.root.spanId}-01|-`;
    for (const name of ['prompt-submit', 'pre-tool', 'post-tool']) expect(written(name)).toBe(root);
    expect(written('session-start')).toBe(`${AMBIENT}|vendor=ambient`);
    const stdin = written('prompt-stdin');
    expect(stdin).toContain('UserPromptSubmit');
    expect(stdin).not.toContain(batch.root.traceId);

    expect(written('probe-process-env')).toBe(AMBIENT);
    expect(written('passthrough')).toBe(`${AMBIENT}|vendor=ambient`);
    expect(written('managed')).toBe(`${AMBIENT}|vendor=ambient`);
    // A stdio server's environment is the host-selected snapshot admitted for it, never a tool's.
    expect(written('mcp-stdio')).toBe('-|-');
  });

  it('leaves every child with the ambient environment when propagation is off', async () => {
    await runPrompt(undefined);
    for (const name of ['shell', 'prompt-submit', 'pre-tool', 'post-tool', 'session-start']) {
      expect(written(name)).toBe(`${AMBIENT}|vendor=ambient`);
    }
  });

  it('gives only the enabled class the value', async () => {
    await runPrompt(['hooks']);
    expect(written('shell')).toBe(`${AMBIENT}|vendor=ambient`);
    expect(written('pre-tool')).not.toContain(AMBIENT);
  });
});
