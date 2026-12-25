import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createStdioAdapter } from '../node/stdio.js';
import { MCPStdioTransport } from '../node/stdio-transport.js';
import { MCPStdioError } from '../client/stdio-error.js';
import { openMcpSession } from '../client/session.js';
import { MCPConnectionSupervisor } from '../supervisor/connection.js';
import { classifyMcpFailure } from '../supervisor/connection.js';
import { MCPActivationAdmissionService } from '../mcp-activation.js';
import { MCPDefinitionRegistry } from '../definition/registry.js';

import { HANG_ONLY_MS, HANG_ONLY_TIMEOUTS } from './fixtures/session-timeouts.js';
import { FakeSupervisorClock } from './supervisor-test-helpers.js';

const fixturePath = fileURLToPath(
  new URL('../../examples/stdio-fixture-server.mjs', import.meta.url),
);
const examplePath = fileURLToPath(
  new URL('../../examples/verify-stdio-transport.ts', import.meta.url),
);
const execFileAsync = promisify(execFile);
const SUPERVISOR_TIMEOUTS = {
  ...HANG_ONLY_TIMEOUTS,
  globalDefaultMs: HANG_ONLY_MS,
  idleMs: HANG_ONLY_MS,
  toolCallMs: HANG_ONLY_MS,
};

afterEach(() => {
  vi.useRealTimers();
});

/** Keeps what a case awaits only later from going unhandled when an earlier step fails first. */
function awaitedLater(promise: Promise<void>): Promise<void> {
  promise.catch(() => undefined);
  return promise;
}

async function setup(mode: string, selectedEnvironment: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcp-stdio-test-'));
  const definition = {
    name: 'fixture',
    source: 'project' as const,
    origin: 'fixture',
    transport: 'stdio' as const,
    command: process.execPath,
    args: [fixturePath, mode],
    unsetVariables: [],
  };
  const request = new MCPDefinitionRegistry(
    [
      {
        name: definition.name,
        source: definition.source,
        origin: definition.origin,
        status: 'resolved',
        definition,
        shadowed: [],
      },
    ],
    { workspace: { repositoryKey: root, trustState: 'trusted', generation: 1 } },
  ).list()[0];
  if (request === undefined) throw Error('missing request');
  const service = new MCPActivationAdmissionService();
  service.approve(request);
  const adapter = createStdioAdapter({
    admission: service,
    authority: {
      allowedRoot: root,
      generation: '1',
      startupMs: HANG_ONLY_MS,
      cleanupMs: HANG_ONLY_MS,
      executables: [{ command: process.execPath, args: [[fixturePath, mode]] }],
      environment: {
        HOME: root,
        ...(process.platform === 'win32'
          ? { SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '' }
          : {}),
        ...selectedEnvironment,
      },
    },
  });
  const admission = await adapter.admit({ definition, activation: request });
  if (!admission.ok) throw Error(`admission failed: ${admission.reason}`);
  const transport = adapter.construct(admission.admitted);
  if (!(transport instanceof MCPStdioTransport)) throw Error('wrong transport');
  // The session calls the handlers it finds here before its own.
  const closed = new Promise<void>((resolve) => {
    transport.onclose = resolve;
  });
  /** The child has said that neither the end of its input nor a polite signal will end it. */
  const refusesToEnd = awaitedLater(
    new Promise<void>((resolve, reject) => {
      transport.onmessage = (message) => {
        if ('method' in message && message.method === 'notifications/fixture-refuses-to-end')
          resolve();
      };
      void closed.then(() => reject(Error('the fixture child ended before it said so')));
    }),
  );
  return {
    root,
    service,
    request,
    transport,
    adapter,
    admitted: admission.admitted,
    refusesToEnd,
    closed,
  };
}

describe('bounded stdio lifecycle with the SDK client', () => {
  it.each([
    ['--allowed', 'result=called; discovered=true; spawned=true; shutdownClean=true'],
    ['--denied', 'result=denied; spawned=false; secretLeaked=false'],
  ])('runs the documented stdio example with %s', async (mode, expected) => {
    const root = await mkdtemp(join(tmpdir(), 'mcp-stdio-example-'));
    try {
      const { stdout } = await execFileAsync(
        process.execPath,
        ['--import', import.meta.resolve('tsx'), '--conditions=source', examplePath, mode],
        {
          cwd: root,
          env: {
            HOME: root,
            PRODUCT_USER_STATE_DIR: join(root, 'state'),
            TMPDIR: root,
            TEMP: root,
            TMP: root,
            ...(process.platform === 'win32'
              ? { SystemRoot: process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '' }
              : {}),
          },
        },
      );
      expect(stdout.trim()).toBe(expected);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('passes selected environment names without inheriting other host values', async () => {
    vi.stubEnv('ROBOTA_UNSELECTED_TEST_ONLY', 'not-for-the-child');
    let fixture: Awaited<ReturnType<typeof setup>> | undefined;
    try {
      fixture = await setup('environment', { Path: 'host-selected' });
      const session = await openMcpSession({
        serverId: 'fixture',
        transport: fixture.transport,
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      try {
        const result = await session.callTool('ping', {});
        expect(JSON.parse(String(result.content[0]?.['text']))).toEqual({
          selected: 'host-selected',
          upper: process.platform === 'win32' ? 'host-selected' : '',
          ambient: null,
        });
      } finally {
        await session.close();
      }
    } finally {
      vi.unstubAllEnvs();
      if (fixture !== undefined) await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('discovers, calls, captures negotiation, drains stderr, and observes child close', async () => {
    const fixture = await setup('stderr');
    try {
      const session = await openMcpSession({
        serverId: 'fixture',
        transport: fixture.transport,
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      try {
        const discovery = await session.discover({
          maxPages: 5,
          perRequestTimeoutMs: HANG_ONLY_MS,
        });
        const call = await session.callTool('ping', {});
        expect(discovery.tools.items.map((tool) => tool.name)).toEqual(['ping']);
        expect(call.content[0]?.['text']).toBe('pong');
        expect(session.identity.protocolVersion).toMatch(/^20/);
        expect(fixture.transport.pid).toBeTypeOf('number');
        expect(JSON.stringify(fixture.transport.stderrSummary)).not.toContain('secret-fixture');
      } finally {
        await session.close();
      }
      expect(fixture.transport.closedDirectChild).toBe(true);
      expect(fixture.transport.stderrSummary).toEqual({ bytes: 65_536, truncated: true });
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('closes the child when one stdout frame exceeds the receive bound', async () => {
    expect(classifyMcpFailure(new MCPStdioError('receive-limit'))).toBe('config');
    const fixture = await setup('oversized-stdio');
    try {
      const session = await openMcpSession({
        serverId: 'fixture',
        transport: fixture.transport,
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      try {
        await expect(session.callTool('ping', {})).rejects.toThrow();
      } finally {
        await session.close();
      }
      expect(fixture.transport.closedDirectChild).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('does not spawn an admitted snapshot after activation is revoked', async () => {
    const fixture = await setup('normal');
    try {
      fixture.service.revoke(fixture.request);
      await expect(fixture.transport.start()).rejects.toThrow('authority');
      expect(fixture.transport.pid).toBeNull();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('requires manual retry when activation is revoked before a supervised stdio open', async () => {
    const fixture = await setup('normal');
    const clock = new FakeSupervisorClock();
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'fixture',
      awaitOpenCleanupOnTimeout: true,
      openSession: (signal) =>
        openMcpSession({
          serverId: 'fixture',
          transport: fixture.transport,
          timeouts: HANG_ONLY_TIMEOUTS,
          signal,
        }),
      timeouts: SUPERVISOR_TIMEOUTS,
      backoff: { maxAttempts: 2 },
      clock,
    });
    try {
      fixture.service.revoke(fixture.request);
      await expect(supervisor.ensureConnected()).rejects.toThrow('Stdio transport authority');
      expect(supervisor.getState()).toMatchObject({
        kind: 'failed',
        classification: 'config',
        retry: 'manual-retry',
        attempt: 1,
      });
      expect(clock.pendingCount).toBe(0);
      expect(fixture.transport.pid).toBeNull();
    } finally {
      await supervisor.shutdown();
      await fixture.transport.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('refuses revocation during asynchronous path validation before spawn', async () => {
    const fixture = await setup('normal');
    try {
      const starting = fixture.transport.start();
      fixture.service.revoke(fixture.request);
      await expect(starting).rejects.toThrow('authority');
      expect(fixture.transport.pid).toBeNull();
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('reserves a single start before asynchronous authority checks', async () => {
    const fixture = await setup('normal');
    try {
      const results = await Promise.allSettled([
        fixture.transport.start(),
        fixture.transport.start(),
      ]);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      await fixture.transport.close();
      expect(fixture.transport.closedDirectChild).toBe(true);
    } finally {
      await fixture.transport.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('notifies close once even when shutdown is repeated after the child exits', async () => {
    const fixture = await setup('normal');
    const onclose = vi.fn();
    fixture.transport.onclose = onclose;
    try {
      await fixture.transport.start();
      await fixture.transport.close();
      await fixture.transport.close();
      expect(onclose).toHaveBeenCalledTimes(1);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('redacts an early child exit and completes cleanup', async () => {
    const fixture = await setup('early-exit');
    try {
      await expect(
        openMcpSession({
          serverId: 'fixture',
          transport: fixture.transport,
          timeouts: HANG_ONLY_TIMEOUTS,
        }),
      ).rejects.toThrow(/Stdio session startup failed/);
      expect(fixture.transport.closedDirectChild).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('bounds cancellation and observes a child that ignores graceful termination', async () => {
    const fixture = await setup('stall');
    const controller = new AbortController();
    try {
      const cancelled = awaitedLater(
        expect(
          openMcpSession({
            serverId: 'fixture',
            transport: fixture.transport,
            timeouts: HANG_ONLY_TIMEOUTS,
            signal: controller.signal,
          }),
        ).rejects.toThrow(/Stdio session startup/),
      );
      await fixture.refusesToEnd;
      controller.abort();
      await cancelled;
      expect(fixture.transport.closedDirectChild).toBe(true);
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('closes an active child when a tool ignores request cancellation', async () => {
    const fixture = await setup('hang-call');
    try {
      const session = await openMcpSession({
        serverId: 'fixture',
        transport: fixture.transport,
        timeouts: HANG_ONLY_TIMEOUTS,
      });
      const controller = new AbortController();
      try {
        const cancelled = awaitedLater(
          expect(
            session.callTool('ping', {}, { signal: controller.signal, timeoutMs: HANG_ONLY_MS }),
          ).rejects.toThrow('Stdio transport cancelled'),
        );
        await fixture.refusesToEnd;
        controller.abort();
        await cancelled;
        expect(fixture.transport.closedDirectChild).toBe(true);
      } finally {
        await session.close();
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('supervisor shutdown waits for a pending stdio open to clean up', async () => {
    const fixture = await setup('stall');
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'fixture',
      awaitOpenCleanupOnTimeout: true,
      openSession: (signal) =>
        openMcpSession({
          serverId: 'fixture',
          transport: fixture.transport,
          timeouts: HANG_ONLY_TIMEOUTS,
          signal,
        }),
      timeouts: SUPERVISOR_TIMEOUTS,
      backoff: { maxAttempts: 1 },
    });
    try {
      const rejected = awaitedLater(expect(supervisor.discover()).rejects.toThrow());
      await fixture.refusesToEnd;
      await supervisor.shutdown();
      expect(fixture.transport.closedDirectChild).toBe(true);
      await rejected;
    } finally {
      await fixture.transport.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('supervisor waits for direct-child cleanup before a startup timeout settles', async () => {
    const fixture = await setup('stall');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'fixture',
      awaitOpenCleanupOnTimeout: true,
      openSession: (signal) =>
        openMcpSession({
          serverId: 'fixture',
          transport: fixture.transport,
          timeouts: { ...HANG_ONLY_TIMEOUTS, startupMs: 500 },
          signal,
        }),
      timeouts: { ...SUPERVISOR_TIMEOUTS, startupMs: 500 },
      backoff: { maxAttempts: 1 },
    });
    try {
      const timedOut = awaitedLater(expect(supervisor.discover()).rejects.toThrow('timed out'));
      await fixture.refusesToEnd;
      vi.advanceTimersByTime(500);
      vi.useRealTimers(); // the cleanup that follows waits for the child in real time
      await timedOut;
      expect(fixture.transport.closedDirectChild).toBe(true);
      await supervisor.shutdown();
    } finally {
      await fixture.transport.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it('supervisor retires a self-closed stdio session and reconnects on the next request', async () => {
    const fixture = await setup('hang-call');
    const transports = [fixture.transport];
    const clock = new FakeSupervisorClock();
    let opens = 0;
    const supervisor = new MCPConnectionSupervisor({
      serverId: 'fixture',
      awaitOpenCleanupOnTimeout: true,
      clock,
      openSession: (signal) => {
        opens += 1;
        const transport =
          opens === 1 ? fixture.transport : fixture.adapter.construct(fixture.admitted);
        if (transport !== fixture.transport && 'closedDirectChild' in transport)
          transports.push(transport);
        return openMcpSession({
          serverId: 'fixture',
          transport,
          timeouts: HANG_ONLY_TIMEOUTS,
          signal,
        });
      },
      timeouts: { ...SUPERVISOR_TIMEOUTS, globalDefaultMs: 100 },
      backoff: { maxAttempts: 1 },
    });
    try {
      await supervisor.ensureConnected();
      const spent = awaitedLater(expect(supervisor.callTool('ping', {})).rejects.toThrow());
      await fixture.refusesToEnd;
      clock.advance(100);
      await spent;
      expect(fixture.transport.closedDirectChild).toBe(true);
      expect(supervisor.getState().kind).toBe('idle');
      await supervisor.ensureConnected();
      expect(opens).toBe(2);
    } finally {
      await supervisor.shutdown();
      for (const transport of transports) await transport.close();
      await rm(fixture.root, { recursive: true, force: true });
    }
  });

  it.each(['discover', 'call'] as const)(
    'retires a child that exits after initialization during %s',
    async (operation) => {
      const fixture = await setup('normal');
      const transports = [fixture.transport];
      let opens = 0;
      const supervisor = new MCPConnectionSupervisor({
        serverId: 'fixture',
        awaitOpenCleanupOnTimeout: true,
        openSession: (signal) => {
          opens += 1;
          const transport =
            opens === 1 ? fixture.transport : fixture.adapter.construct(fixture.admitted);
          if (transport instanceof MCPStdioTransport && transport !== fixture.transport)
            transports.push(transport);
          return openMcpSession({
            serverId: 'fixture',
            transport,
            timeouts: HANG_ONLY_TIMEOUTS,
            signal,
          });
        },
        timeouts: SUPERVISOR_TIMEOUTS,
        backoff: { maxAttempts: 1 },
      });
      try {
        await supervisor.ensureConnected();
        const pid = fixture.transport.pid;
        if (pid === null) throw Error('missing fixture child');
        process.kill(pid, 'SIGTERM');
        await fixture.closed;
        expect(fixture.transport.closedDirectChild).toBe(true);
        const request = () =>
          operation === 'discover' ? supervisor.discover() : supervisor.callTool('ping', {});
        await expect(request()).rejects.toThrow();
        expect(supervisor.getState().kind).toBe('idle');
        await request();
        expect(opens).toBe(2);
      } finally {
        await supervisor.shutdown();
        for (const transport of transports) await transport.close();
        await rm(fixture.root, { recursive: true, force: true });
      }
    },
  );
});
