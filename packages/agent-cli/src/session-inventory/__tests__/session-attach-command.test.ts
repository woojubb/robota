import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createRestrictedWorkspaceProjectAccess, InteractiveSession } from '@robota-sdk/agent-framework';
import {
  createDefaultTuiCliAdapter,
  createNodeKeybindingsSource,
  type renderAttachedApp,
} from '@robota-sdk/agent-ui-terminal';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createAttachedAppRender, type IAttachedAppPresentation } from '../../startup/attached-app-render.js';
import { runPreparsedCliCommand } from '../../startup/preparsed-command-routing.js';
import { createThemeSurface } from '../../startup/theme-surface.js';
import { describeAttachConfirmation } from '../attach-confirmation.js';
import { runConfirmedAttach, runSessionAttachCommand, type ISessionAttachCommandOptions } from '../session-attach-command.js';
import {
  listSupervisedSessions,
  startSupervisedControl,
  type ISupervisedControl,
} from '../supervised-session-control.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { ISupervisedAttachConnection } from '../supervised-attach-client.js';
import type { TServerMessage } from '@robota-sdk/agent-transport';

const testHost = createTestFrameworkHost();

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';

function runtime(): Record<string, unknown> {
  return {
    run: vi.fn().mockResolvedValue('answer'),
    abort: vi.fn(),
    clearHistory: vi.fn(),
    assertInputAllowed: vi.fn(),
    getHistory: vi.fn().mockReturnValue([]),
    injectMessage: vi.fn(),
    getContextState: () => ({ maxTokens: 100, usedTokens: 0, usedPercentage: 0, remainingPercentage: 100 }),
    getSessionId: () => 'session_attach_cmd',
    getModelId: () => 'test-model',
    getMessageCount: () => 0,
    getSystemMessage: vi.fn().mockReturnValue('system'),
    getToolSchemas: vi.fn().mockReturnValue([]),
    getEventService: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
  };
}

function output(): { stdout: () => string; stderr: () => string; restore: () => void } {
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  return {
    stdout: () => out.mock.calls.map(([text]) => String(text)).join(''),
    stderr: () => err.mock.calls.map(([text]) => String(text)).join(''),
    restore: () => { out.mockRestore(); err.mockRestore(); },
  };
}

/** Resolves once a frame satisfies `accepts`; a connection that closes first ends the wait. */
function sendAndAwait(
  connection: Pick<ISupervisedAttachConnection, 'send' | 'subscribe' | 'onClose'>,
  send: Parameters<ISupervisedAttachConnection['send']>[0],
  accepts: (message: TServerMessage) => boolean,
): Promise<TServerMessage> {
  return new Promise((resolve, reject) => {
    const frames: TServerMessage[] = [];
    connection.onClose(() => reject(new Error(`The connection closed first: ${JSON.stringify(frames)}`)));
    connection.subscribe((message) => {
      frames.push(message);
      if (accepts(message)) resolve(message);
    });
    connection.send(send);
  });
}

/** Resolves once the session has no `text_delta` listener left, which is what a released connection leaves. */
function released(session: InteractiveSession): Promise<void> {
  return new Promise((resolve) => {
    const off = session.off.bind(session);
    const listeners = (session as unknown as { listeners: Map<string, Set<unknown>> }).listeners;
    const look = (): void => {
      if ((listeners.get('text_delta')?.size ?? 0) === 0) resolve();
    };
    vi.spyOn(session, 'off').mockImplementation((event, handler) => {
      off(event, handler);
      look();
    });
    look();
  });
}

interface ITarget {
  root: string;
  session: InteractiveSession;
  restart: () => Promise<void>;
  listeners: (event: string) => number;
}

async function withTarget(prefix: string, run: (target: ITarget) => Promise<void>): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), prefix));
  const root = join(scratch, 'supervised');
  const session = new InteractiveSession({ host: testHost, session: runtime() as never, cwd: '/tmp' });
  const start = (): Promise<ISupervisedControl> => startSupervisedControl({
    id: ID,
    onStop: () => undefined,
    root,
    observe: {
      activity: () => session.getLocalActivityStatus(),
      name: () => 'Morning review',
    },
    attachTarget: { session },
  });
  let control = await start();
  try {
    await run({
      root,
      session,
      restart: async () => {
        await control.close();
        control = await start();
      },
      listeners: (event) =>
        (session as unknown as { listeners: Map<string, Set<unknown>> }).listeners.get(event)?.size ?? 0,
    });
  } finally {
    await control.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The full CLI's presentation, with the terminal UI itself replaced by a stub that records its options. */
function presentation(renderStub: typeof renderAttachedApp): IAttachedAppPresentation {
  return {
    renderAttachedApp: renderStub,
    createThemeSurface,
    createNodeKeybindingsSource,
    createDefaultTuiCliAdapter,
    installTuiProcessGuards: vi.fn(),
  };
}

/** Claim an interactive terminal on both ends for the rest of the test. */
function claimTerminal(): () => void {
  const restores = [process.stdin, process.stdout].map((stream) => {
    const previous = Object.getOwnPropertyDescriptor(stream, 'isTTY');
    Object.defineProperty(stream, 'isTTY', { value: true, configurable: true });
    return () => {
      if (previous === undefined) delete (stream as { isTTY?: boolean }).isTTY;
      else Object.defineProperty(stream, 'isTTY', previous);
    };
  });
  return () => { for (const restore of restores) restore(); };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('test-product session attach', () => {
  it('reports failure when a secure detach cannot confirm locking', async () => {
    const io = output();
    try {
      const code = await runConfirmedAttach({ id: ID, generation: 'generation', mode: 'observe', root: '/tmp',
        render: async () => 'user', messages: { detached: 'Detached successfully', closed: 'Closed' },
        open: async () => ({ driverId: 'driver', send: () => {}, subscribe: () => () => {}, onClose: () => () => {},
          detach: async () => { throw new Error('Secure detach could not confirm the runtime is locked.'); } }),
      });
      expect(code).toBe(1);
      expect(io.stderr()).toMatch(/could not confirm.*locked/i);
      expect(io.stdout()).not.toContain('Detached successfully');
    } finally { io.restore(); }
  });
  it('refuses without an interactive terminal and names the command for the user to run', async () => {
    const io = output();
    const confirm = vi.fn(async () => true);
    const render = vi.fn();
    try {
      expect(await runSessionAttachCommand([ID], { productRuntime: createTestProductRuntime(), isTTY: false, confirm, render })).toBe(1);
      expect(io.stderr()).toContain(`test-product session attach ${ID}`);
      expect(io.stderr()).toMatch(/interactive terminal/i);
      expect(confirm).not.toHaveBeenCalled();
      expect(render).not.toHaveBeenCalled();
    } finally {
      io.restore();
    }
  });

  it('describes what it does, what it returns, and that only the user runs it', async () => {
    const io = output();
    try {
      expect(await runSessionAttachCommand(['--help'], { productRuntime: createTestProductRuntime(), isTTY: false })).toBe(0);
      expect(io.stdout()).toMatch(/only the user\s+can run it/);
      expect(io.stdout()).toMatch(/should suggest the command instead/);
      expect(io.stdout()).toMatch(/keeps running/);
      expect(io.stdout()).toMatch(/Exits 0 after detaching, 1 when it could not attach/);
    } finally {
      io.restore();
    }
  });

  it('rejects malformed arguments before looking for the session', async () => {
    const io = output();
    try {
      for (const argv of [[], [ID, '--drive'], [ID, 'extra'], ['../escape']]) {
        expect(await runSessionAttachCommand(argv, { productRuntime: createTestProductRuntime(), isTTY: true, confirm: vi.fn(), render: vi.fn() })).toBe(1);
      }
      expect(io.stderr()).toMatch(/Usage: test-product session attach/);
    } finally {
      io.restore();
    }
  });

  it('confirms on the attaching terminal and connects nothing when the user declines', async () => {
    await withTarget('rs-c1-', async ({ root, listeners }) => {
      const io = output();
      const confirm = vi.fn(async () => false);
      const render = vi.fn();
      try {
        expect(await runSessionAttachCommand([ID, '--observe'], { productRuntime: createTestProductRuntime(), isTTY: true, root, confirm, render })).toBe(1);
        expect(confirm).toHaveBeenCalledExactlyOnceWith({ id: ID, name: 'Morning review', mode: 'observe' });
        expect(render).not.toHaveBeenCalled();
        expect(listeners('text_delta')).toBe(0);
      } finally {
        io.restore();
      }
    });
  });

  it('refuses when the session restarted while the user was answering', async () => {
    await withTarget('rs-c2-', async ({ root, restart, listeners }) => {
      const io = output();
      const render = vi.fn();
      try {
        const confirm = vi.fn(async () => {
          await restart();
          return true;
        });
        expect(await runSessionAttachCommand([ID], { productRuntime: createTestProductRuntime(), isTTY: true, root, confirm, render })).toBe(1);
        expect(io.stderr()).toMatch(/changed/i);
        expect(render).not.toHaveBeenCalled();
        expect(listeners('text_delta')).toBe(0);
      } finally {
        io.restore();
      }
    });
  });

  it('drives the session, then detaches and leaves it running', async () => {
    await withTarget('rs-c3-', async ({ root, session, listeners }) => {
      const io = output();
      try {
        const render: ISessionAttachCommandOptions['render'] = async (options) => {
          expect(options.mode).toBe('drive');
          expect(options.driverId).toBe('attach:1');
          expect(options.sessionLabel).toBe('Morning review');
          expect(options.screenReaderFlag).toBeUndefined();
          await sendAndAwait(options.connection, { type: 'submit', prompt: 'hello' }, (message) => message.type === 'complete');
          return 'user';
        };
        expect(await runSessionAttachCommand([ID], { productRuntime: createTestProductRuntime(), isTTY: true, root, confirm: async () => true, render })).toBe(0);
        expect(io.stdout()).toMatch(/keeps running/i);
        expect(io.stdout()).toContain(`test-product session stop ${ID}`);
        await released(session);
        expect(listeners('text_delta')).toBe(0);
        expect(session.getMessages().some((message) => message.content === 'hello')).toBe(true);
        expect(await listSupervisedSessions(root)).toEqual([
          expect.objectContaining({ id: ID, liveness: 'alive', control: 'available' }),
        ]);
      } finally {
        io.restore();
      }
    });
  });

  it('passes the screen-reader flag to the attached terminal UI', async () => {
    await withTarget('rs-c7-', async ({ root }) => {
      const io = output();
      try {
        const render = vi.fn(async () => 'user' as const);
        expect(await runSessionAttachCommand([ID, '--observe', '--screen-reader'], { productRuntime: createTestProductRuntime(),
          isTTY: true, root, confirm: async () => true, render,
        })).toBe(0);
        expect(render).toHaveBeenCalledWith(expect.objectContaining({ mode: 'observe', screenReaderFlag: true }));
      } finally {
        io.restore();
      }
    });
  });

  it('renders the full terminal UI read-only with --observe', async () => {
    await withTarget('rs-c8-', async ({ root }) => {
      const home = mkdtempSync(join(tmpdir(), 'rs-c8-home-'));
      // The renderer reads this user's settings, keybindings and themes: a home of the test's own.
      vi.stubEnv('HOME', home);
      const io = output();
      try {
        const renderStub = vi.fn<typeof renderAttachedApp>(async () => 'user');
        const render = createAttachedAppRender(presentation(renderStub), { productRuntime: createTestProductRuntime(),
          cwd: home,
          projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', home),
          providerDefinitions: [],
        });
        expect(await runSessionAttachCommand([ID, '--observe'], { productRuntime: createTestProductRuntime(),
          isTTY: true, root, confirm: async () => true, render,
        })).toBe(0);
        expect(renderStub).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
          mode: 'observe',
          sessionLabel: 'Morning review',
          driverId: 'attach:1',
          // The full App: the terminal's own commands come with it.
          clientCommands: expect.objectContaining({ commands: expect.any(Array) }),
        }));
        expect(renderStub.mock.calls[0]?.[0]).not.toHaveProperty('announce');
      } finally {
        io.restore();
        rmSync(home, { recursive: true, force: true });
      }
    });
  });

  it('is given the full terminal UI when routed from the full CLI', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rs-c9-'));
    // No session under this home: a command that has its renderer gets as far as looking for one.
    vi.stubEnv('HOME', cwd);
    vi.stubEnv('XDG_RUNTIME_DIR', '');
    const previousExitCode = process.exitCode;
    const restoreTerminal = claimTerminal();
    const io = output();
    try {
      const handled = await runPreparsedCliCommand(
        { productRuntime: createTestProductRuntime(), providerDefinitions: [], projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd) },
        ['node', 'test-product', 'session', 'attach', ID, '--observe'],
        cwd,
        {},
        undefined,
        presentation(vi.fn()),
      );
      expect(handled).toBe(true);
      expect(process.exitCode).toBe(1);
      expect(io.stderr()).not.toMatch(/needs the interactive CLI/);
      expect(io.stderr()).toMatch(/not a live supervised session/);
    } finally {
      io.restore();
      restoreTerminal();
      process.exitCode = previousExitCode;
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it('reports a session that closed the connection', async () => {
    await withTarget('rs-c4-', async ({ root }) => {
      const io = output();
      try {
        const render: ISessionAttachCommandOptions['render'] = async () => 'closed';
        expect(await runSessionAttachCommand([ID], { productRuntime: createTestProductRuntime(), isTTY: true, root, confirm: async () => true, render })).toBe(0);
        expect(io.stdout()).toMatch(/closed the connection/i);
      } finally {
        io.restore();
      }
    });
  });

  it('refuses a session that is not listed as live and controllable', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'rs-c5-'));
    const io = output();
    const confirm = vi.fn();
    try {
      expect(await runSessionAttachCommand([ID], { productRuntime: createTestProductRuntime(),
        isTTY: true, root: join(scratch, 'supervised'), confirm, render: vi.fn(),
      })).toBe(1);
      expect(io.stderr()).toMatch(/not a live supervised session/i);
      expect(confirm).not.toHaveBeenCalled();
    } finally {
      io.restore();
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('is routed before the interactive shell and refuses a non-TTY caller', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'rs-c6-'));
    const previousExitCode = process.exitCode;
    const io = output();
    try {
      const handled = await runPreparsedCliCommand(
        { productRuntime: createTestProductRuntime(), providerDefinitions: [], projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd) },
        ['node', 'test-product', 'session', 'attach', ID],
        cwd,
      );
      expect(handled).toBe(true);
      expect(process.exitCode).toBe(1);
      expect(io.stderr()).toContain(`test-product session attach ${ID}`);
    } finally {
      io.restore();
      process.exitCode = previousExitCode;
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('attach confirmation question', () => {
  it('names the session and the role, and cannot be repainted by the session name', () => {
    const drive = describeAttachConfirmation({ id: ID, name: 'Morning\x1b[2J review', mode: 'drive' });
    expect(drive).toContain('drive (send prompts, answer its questions)');
    expect(drive).toContain(ID);
    expect(drive).not.toContain('\x1b');
    expect(describeAttachConfirmation({ id: ID, mode: 'observe' })).toContain('observe (read only)');
  });
});
