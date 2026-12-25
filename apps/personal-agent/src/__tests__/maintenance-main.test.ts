/**
 * How `main` makes a unit managed. It is managed exactly when the host's key is in the environment the
 * process started with, and then the channel is bound before anything else exists and a controller
 * serves it once the agent runs. The state directory's `.env` can neither switch this on or off nor
 * change what it is told, and a start that is not managed binds nothing.
 */
import { connect, createServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ensureStateDir } from '../base/host/node/state-dir.js';
import { createPersonalSessionStore } from '../base/sessions/session-stores.js';
import { loadConfig, saveConfig } from '../settings/config.js';
import { main } from '../main.js';
import { startMaintenanceChannel } from '../base/unit/maintenance-channel.js';
import { followAgentOutput } from '../testing/agent-output.js';
import { answered, ask, GENERATION, hostKey, open } from '../testing/maintenance-kit.js';
import { startScriptedModel } from '../testing/scripted-model.js';

import type { IUnitTimers } from '../base/unit/activity.js';
import type { IMaintenanceChannel } from '../base/unit/maintenance-channel.js';
import type { IMaintenanceSettings } from '../base/unit/maintenance-settings.js';
import type { IMainOptions } from '../main.js';
import type { IAgentOutput } from '../testing/agent-output.js';
import type { IScriptedModel } from '../testing/scripted-model.js';

/** What the agent builds, in the order it builds it, so a test can say what came before what. */
const built = vi.hoisted(() => ({ order: [] as string[] }));

vi.mock('../compose.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../compose.js')>();
  return {
    ...actual,
    createPersonalCapabilities: (...args: Parameters<typeof actual.createPersonalCapabilities>) => {
      built.order.push('capabilities');
      return actual.createPersonalCapabilities(...args);
    },
  };
});
vi.mock('../base/server/local-mode.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../base/server/local-mode.js')>();
  return {
    ...actual,
    startLocalMode: (...args: Parameters<typeof actual.startLocalMode>) => {
      built.order.push('local mode');
      return actual.startLocalMode(...args);
    },
  };
});

// The process table is the machine's, and a real clearing would kill every other process of the test's own
// user; the stop here is shown to reach the other steps, not that one.
vi.mock('../base/unit/processes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../base/unit/processes.js')>();
  return {
    ...actual,
    clearOtherProcesses: async () => ({ status: 'cleared' as const, killed: 0 }),
  };
});

let home: string;
let stateDir: string;
let model: IScriptedModel;
let printed: { mockRestore(): void };
let output: IAgentOutput;
let running: Promise<number> | undefined;
const channels: IMaintenanceChannel[] = [];

beforeEach(async () => {
  built.order.length = 0;
  // The start prints a bearer for the person; the test has no use for it in its output.
  output = followAgentOutput();
  printed = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output.write(String(chunk));
    return true;
  });
  home = mkdtempSync(join(tmpdir(), 'unit-main-'));
  stateDir = join(home, 'state');
  model = await startScriptedModel();
  ensureStateDir(stateDir);
  saveConfig(stateDir, {
    ...loadConfig(stateDir),
    provider: {
      type: 'openai',
      model: 'scripted-model',
      baseURL: model.baseURL,
      apiKeyEnv: 'SCRIPTED_KEY',
    },
  });
});

afterEach(async () => {
  // Does nothing to an agent that has ended; one a failed test left serving must not outlive it.
  process.emit('SIGINT');
  await running?.catch(() => undefined);
  running = undefined;
  printed.mockRestore();
  await Promise.all(channels.splice(0).map((channel) => channel.close()));
  await model.close();
  rmSync(home, { recursive: true, force: true });
});

/** The host and the unit read one clock that only the test moves, so no request goes out of date on the way. */
let clock = 1_800_000_000_000;
const key = hostKey(() => clock);
/** How long a request of the kit is good for, and so how long the unit remembers it. */
const REQUEST_LIFE_MS = 60_000;
const baseEnvironment = (): NodeJS.ProcessEnv => ({
  HOME: home,
  SCRIPTED_KEY: 'scripted-key',
  PATH: process.env['PATH'] ?? '',
});
const managedEnvironment = (): NodeJS.ProcessEnv => ({
  ...baseEnvironment(),
  PERSONAL_AGENT_MAINTENANCE_KEY: key.publicKeyBase64,
  PERSONAL_AGENT_GENERATION: GENERATION,
});
const startArguments = (): string[] => ['start', '--no-gui', '--state-dir', stateDir];

/** Leases never lapse, no look waits, and a stop is given all the time its last work takes to end. */
const unhurried: Pick<IMainOptions, 'unitActivity' | 'stopSettle'> = {
  unitActivity: {
    timers: { set: () => undefined, clear: () => undefined },
    pause: async () => undefined,
  },
  stopSettle: {
    rounds: Number.POSITIVE_INFINITY,
    waitMs: 0,
    sleep: () => new Promise((resolve) => setImmediate(resolve)),
  },
};

/** The probes that notice a hang-up run; the deadlines, all a second or more, never pass. */
const probesOnly: IUnitTimers = {
  set: (run, ms) => (ms < 1_000 ? setTimeout(run, ms) : undefined),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** The real channel on a free port, recording when it was bound and when its controller was wired. */
function recordingBinder() {
  const seen: IMaintenanceSettings[] = [];
  let bound: IMaintenanceChannel | undefined;
  const ended = Promise.withResolvers<void>();
  const exit = vi.fn<(code: number) => void>(() => ended.resolve());
  const bind = async (settings: IMaintenanceSettings): Promise<IMaintenanceChannel> => {
    seen.push(settings);
    built.order.push('bind');
    const channel = await startMaintenanceChannel({
      ...settings,
      port: 0,
      protection: () => ({ protected: true }),
      exit,
      now: () => clock,
      timers: probesOnly,
      log: () => undefined,
    });
    channels.push(channel);
    const { wire } = channel;
    bound = {
      port: channel.port,
      wire: (controller) => {
        built.order.push('wire');
        wire(controller);
      },
      close: () => channel.close(),
    };
    return bound;
  };
  return { bind, seen, exit, ended: ended.promise, port: () => bound?.port };
}

/** `main` with a managed unit's waits in the test's hands. */
const run = (
  environment: NodeJS.ProcessEnv,
  bindMaintenance: NonNullable<IMainOptions['bindMaintenance']>,
): Promise<number> =>
  (running = main(startArguments(), environment, { bindMaintenance, ...unhurried }));

/** Asks again on `busy`, as the host does, while the unit settles what its start was still doing. */
async function untilIdle(port: number, operationId: string): Promise<string> {
  for (;;) {
    const answer = await ask(port, key.request({ action: 'quiesce', operationId }));
    if (answer.status !== 'busy') return answer.status ?? 'none';
    // The unit remembers a bounded number of requests; the answered one goes out of date, and is let go.
    clock += REQUEST_LIFE_MS + 1;
  }
}

describe('a managed start', () => {
  it('binds the channel before the capabilities and the runtime, then serves the controller once it runs', async () => {
    const binder = recordingBinder();
    const exited = run(managedEnvironment(), binder.bind);
    await output.serving(exited);
    expect(built.order).toEqual(['bind', 'capabilities', 'local mode', 'wire']);

    const port = binder.port()!;
    const operationId = '5d2c7f91-3e4a-4b68-8c15-9a0e6d3b7f24';
    expect(await untilIdle(port, operationId)).toBe('idle');
    expect((await ask(port, key.request({ action: 'resume', operationId }))).status).toBe(
      'released',
    );

    process.emit('SIGINT');
    expect(await exited).toBe(0);
    // The channel is closed with the agent.
    await expect(ask(port, key.request({ action: 'resume' }))).resolves.toMatchObject({
      status: undefined,
    });
  });

  it('answers busy from the moment the channel is bound until the controller is wired', async () => {
    const binder = recordingBinder();
    const meanwhile: { status?: string | undefined; built?: string[] } = {};
    const exited = run(managedEnvironment(), async (settings) => {
      const channel = await binder.bind(settings);
      // The agent starts only after this resolves; what the host asks in the meantime is busy.
      meanwhile.status = (await ask(channel.port, key.request({ action: 'quiesce' }))).status;
      meanwhile.built = [...built.order];
      return channel;
    });
    await output.serving(exited);
    expect(meanwhile).toEqual({ status: 'busy', built: ['bind'] });
    process.emit('SIGINT');
    expect(await exited).toBe(0);
  });

  it('does not start when the channel cannot be bound, and has built nothing by then', async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen({ host: '127.0.0.1', port: 0 }, resolve));
    const port = (taken.address() as { port: number }).port;
    try {
      await expect(
        main(startArguments(), managedEnvironment(), {
          bindMaintenance: (settings) =>
            startMaintenanceChannel({
              ...settings,
              port,
              protection: () => ({ protected: true }),
              exit: () => undefined,
              log: () => undefined,
            }),
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
      expect(built.order).toEqual([]);
    } finally {
      taken.close();
    }
  });

  it.each([
    ['a key that is not a key', { PERSONAL_AGENT_MAINTENANCE_KEY: 'bm90IGEga2V5' }],
    ['an empty key', { PERSONAL_AGENT_MAINTENANCE_KEY: '' }],
    ['no generation', { PERSONAL_AGENT_GENERATION: undefined }],
    ['a generation that is not a UUID', { PERSONAL_AGENT_GENERATION: 'generation' }],
  ])('refuses to start with %s, naming the variable and binding nothing', async (_name, change) => {
    const binder = recordingBinder();
    await expect(
      main(
        startArguments(),
        { ...managedEnvironment(), ...change },
        { bindMaintenance: binder.bind },
      ),
    ).rejects.toThrow(/PERSONAL_AGENT_(MAINTENANCE_KEY|GENERATION)/u);
    expect(binder.seen).toEqual([]);
    expect(built.order).toEqual([]);
  });

  it('closes the channel when the start fails after it was bound', async () => {
    const binder = recordingBinder();
    // A state directory nobody configured has no provider to start with.
    const bare = join(home, 'bare');
    ensureStateDir(bare);
    const exited = await main(['start', '--no-gui', '--state-dir', bare], managedEnvironment(), {
      bindMaintenance: binder.bind,
    });
    expect(exited).toBe(2);
    expect(binder.seen).toHaveLength(1);
    expect(built.order).toEqual(['bind']);
    await expect(ask(binder.port()!, key.request({ action: 'resume' }))).resolves.toMatchObject({
      status: undefined,
    });
  });

  it('binds the channel for a start only, not for the commands a managed container also runs', async () => {
    const binder = recordingBinder();
    expect(
      await main(['access-code', '--state-dir', stateDir], managedEnvironment(), {
        bindMaintenance: binder.bind,
      }),
    ).toBe(0);
    expect(binder.seen).toEqual([]);
  });
});

/** The code a new connection to the port fails with, or `connected` while something answers. */
function reach(port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
  });
}

describe('a stop that reaches the running agent', () => {
  it('closes what takes clients once the unit is idle, lets its chat go, answers stopping, and exits when the host has hung up', async () => {
    const binder = recordingBinder();
    const exited = run(managedEnvironment(), binder.bind);
    const agent = await output.serving(exited);
    const httpPort = Number(new URL(agent.url).port);
    const port = binder.port()!;
    const operationId = '5d2c7f91-3e4a-4b68-8c15-9a0e6d3b7f24';
    expect(await reach(httpPort)).toBe('connected');
    const chats = createPersonalSessionStore(stateDir);
    const chatId = chats.list()[0]!.id;
    expect(chats.hasWriter(chatId)).toBe(true);

    // Not inside a lease of its own operation: refused, and nothing was closed.
    expect((await ask(port, key.request({ action: 'stop', operationId }))).status).toBe('conflict');
    expect(await reach(httpPort)).toBe('connected');

    expect(await untilIdle(port, operationId)).toBe('idle');
    const client = await open(port);
    const answer = answered(client);
    client.end(key.request({ action: 'stop', operationId }));
    expect(await answer).toBe('stopping');
    expect(await reach(httpPort)).toBe('ECONNREFUSED');
    // The process exits without closing its chats, so the next start could not tell this one was free.
    expect(chats.hasWriter(chatId)).toBe(false);
    expect(binder.exit).not.toHaveBeenCalled();
    client.destroy();
    await binder.ended;
    expect(binder.exit).toHaveBeenCalledExactlyOnceWith(0);

    process.emit('SIGINT');
    expect(await exited).toBe(0);
  });
});

describe('the state directory cannot configure maintenance', () => {
  const writeEnvFile = (text: string): void =>
    writeFileSync(join(stateDir, '.env'), text, { mode: 0o600 });

  it('an .env file cannot make an unmanaged start managed', async () => {
    const binder = recordingBinder();
    writeEnvFile(
      `PERSONAL_AGENT_MAINTENANCE_KEY=${key.publicKeyBase64}\nPERSONAL_AGENT_GENERATION=${GENERATION}\n`,
    );
    const exited = run(baseEnvironment(), binder.bind);
    await output.serving(exited);
    process.emit('SIGINT');
    expect(await exited).toBe(0);
    expect(binder.seen).toEqual([]);
    expect(built.order).toEqual(['capabilities', 'local mode']);
  });

  it('an .env file can neither override nor blank what the environment says', async () => {
    const binder = recordingBinder();
    const other = hostKey(() => clock);
    writeEnvFile(
      `PERSONAL_AGENT_MAINTENANCE_KEY=${other.publicKeyBase64}\nPERSONAL_AGENT_GENERATION=8a4f2c10-9b3d-4e65-8f17-2c6e5d1a0b39\n`,
    );
    const exited = run(managedEnvironment(), binder.bind);
    await output.serving(exited);
    expect(binder.seen).toHaveLength(1);
    expect(binder.seen[0]?.generation).toBe(GENERATION);
    const port = binder.port()!;
    // Only the key and the generation of the environment are accepted.
    const operationId = '5d2c7f91-3e4a-4b68-8c15-9a0e6d3b7f24';
    expect(await untilIdle(port, operationId)).toBe('idle');
    expect((await ask(port, other.request({ action: 'resume' }))).status).toBe('denied');
    process.emit('SIGINT');
    expect(await exited).toBe(0);
  });

  it('an .env file that blanks the variables does not turn a managed start off', async () => {
    const binder = recordingBinder();
    writeEnvFile('PERSONAL_AGENT_MAINTENANCE_KEY=\nPERSONAL_AGENT_GENERATION=\n');
    const exited = run(managedEnvironment(), binder.bind);
    await output.serving(exited);
    expect(binder.seen).toHaveLength(1);
    process.emit('SIGINT');
    expect(await exited).toBe(0);
  });
});

describe('a start that is not managed', () => {
  it('binds nothing, gates nothing and serves as before', async () => {
    const binder = recordingBinder();
    const exited = run(baseEnvironment(), binder.bind);
    await output.serving(exited);
    process.emit('SIGINT');
    expect(await exited).toBe(0);
    expect(binder.seen).toEqual([]);
    expect(built.order).toEqual(['capabilities', 'local mode']);
  });
});
