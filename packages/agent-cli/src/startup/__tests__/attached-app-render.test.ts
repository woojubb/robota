import { OUTSIDE, OUTSIDE_SHOWN } from '../../__tests__/helpers/failing-interface.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
import { createCliRuntimeContext } from '../../product/runtime-context.js';
/**
 * `the product --attach` end to end in process: the real renderer, with the presentation the CLI
 * resolves, on an attach connection the daemon then closes. The command reports the close, detaches
 * and exits 0.
 *
 * Ink needs a terminal to read keys from; the test process has none, so standard input claims to be
 * one and raw mode is a no-op. Nothing is typed: the daemon ends the app.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { createRestrictedWorkspaceProjectAccess } from '@robota-sdk/agent-framework';
import {
  createDefaultTuiCliAdapter,
  createNodeKeybindingsSource,
  renderAttachedApp,
} from '@robota-sdk/agent-ui-terminal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runDaemonAttachCommand } from '../../session-inventory/daemon-attach-command.js';
import { startProviderDefinitions } from '../../product/provider-definitions.js';
import { createAttachedAppRender } from '../attached-app-render.js';
import { createThemeSurface } from '../theme-surface.js';

import type { TClientMessage } from '@robota-sdk/agent-transport';
import type { ISupervisedAttachConnection } from '../../session-inventory/supervised-attach-client.js';
import type { ISupervisedSessionRow } from '../../session-inventory/supervised-session-control.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
const GENERATION = 'Gq3vK8mP2xR9tY5wZ1aB4c';

let scratch: string;
let restoreStdin: () => void = () => undefined;

beforeEach(() => {
  scratch = makeCanonicalTempDir('rs-aar-');
  // Settings, keybindings, themes and prompt history are all read from this home, not the real one.
  vi.stubEnv('HOME', scratch);
  const stdin = process.stdin as NodeJS.ReadStream;
  const tty = Object.getOwnPropertyDescriptor(stdin, 'isTTY');
  const rawMode = Object.getOwnPropertyDescriptor(stdin, 'setRawMode');
  Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(stdin, 'setRawMode', {
    value: () => stdin,
    configurable: true,
    writable: true,
  });
  restoreStdin = () => {
    if (tty === undefined) delete (stdin as { isTTY?: boolean }).isTTY;
    else Object.defineProperty(stdin, 'isTTY', tty);
    if (rawMode === undefined) delete (stdin as { setRawMode?: unknown }).setRawMode;
    else Object.defineProperty(stdin, 'setRawMode', rawMode);
  };
});

afterEach(() => {
  restoreStdin();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(scratch, { recursive: true, force: true });
});

/** Swallow terminal output, but complete each write: Ink waits for its last frame to flush. */
function captureWrites(stream: NodeJS.WriteStream): { readonly text: () => string } {
  const spy = vi.spyOn(stream, 'write').mockImplementation(((
    _chunk: unknown,
    encodingOrDone?: unknown,
    done?: unknown,
  ) => {
    const callback = typeof encodingOrDone === 'function' ? encodingOrDone : done;
    if (typeof callback === 'function') queueMicrotask(() => callback());
    return true;
  }) as typeof stream.write);
  return { text: () => spy.mock.calls.map(([chunk]) => String(chunk)).join('') };
}

function closingConnection(): {
  readonly connection: ISupervisedAttachConnection;
  readonly sent: TClientMessage[];
  /** Settles when the app asks for the conversation, which it does once it is up. */
  readonly historyRequested: Promise<void>;
  readonly close: () => void;
} {
  const sent: TClientMessage[] = [];
  const closeListeners = new Set<() => void>();
  let requested!: () => void;
  const historyRequested = new Promise<void>((resolve) => {
    requested = resolve;
  });
  return {
    sent,
    historyRequested,
    close: () => {
      for (const listener of [...closeListeners]) listener();
    },
    connection: {
      driverId: 'attach:1',
      send: (message) => {
        sent.push(message);
        if (message.type === 'get-history') requested();
      },
      subscribe: () => () => undefined,
      onClose: (listener) => {
        closeListeners.add(listener);
        return () => {
          closeListeners.delete(listener);
        };
      },
      detach: vi.fn(),
    },
  };
}

describe('test-product --attach with the real renderer', () => {
  it('renders the attached TUI, and reports the daemon closing the connection with exit 0', async () => {
    const stdout = captureWrites(process.stdout);
    captureWrites(process.stderr);
    const daemon = closingConnection();
    const row: ISupervisedSessionRow = {
      id: ID,
      liveness: 'alive',
      control: 'available',
      activity: 'idle',
      cwd: scratch,
      generation: GENERATION,
      daemon: true,
      name: 'Main daemon',
    };
    const run = runDaemonAttachCommand(['--attach'], {
      productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
      cwd: scratch,
      root: join(scratch, 'supervised'),
      isTTY: true,
      list: (async () => [row]) as never,
      confirm: async () => true,
      open: async () => daemon.connection,
      render: createAttachedAppRender(
        {
          renderAttachedApp,
          createThemeSurface,
          createNodeKeybindingsSource,
          createDefaultTuiCliAdapter,
          installTuiProcessGuards: vi.fn(),
        },
        {
          productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
          cwd: scratch,
          projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
          providerDefinitions: [],
        },
      ),
    });
    // The app is up once it asks the daemon for the conversation it attached to.
    // Raced against the command, so an app that ends first fails here instead of waiting.
    await Promise.race([daemon.historyRequested, run]);
    expect(daemon.sent).toContainEqual({ type: 'get-history' });
    daemon.close();
    expect(await run).toBe(0);
    expect(daemon.connection.detach).toHaveBeenCalledOnce();
    // The full TUI rendered, labelled with the daemon's session.
    expect(stdout.text()).toContain('Main daemon');
    expect(stdout.text()).toContain(
      'The daemon closed the connection (it stopped, or cut this terminal off).\n',
    );
  });

  it("installs the plain TUI's process guards before it renders", async () => {
    // Without them, an error the plain TUI survives (the macOS IME error, a stray rejection) is
    // rethrown by bin.ts and ends the attached terminal.
    const order: string[] = [];
    const render = createAttachedAppRender(
      {
        renderAttachedApp: vi.fn(async () => {
          order.push('render');
          return 'user' as const;
        }),
        createThemeSurface,
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter,
        installTuiProcessGuards: vi.fn(() => {
          order.push('guards');
          return () => undefined;
        }),
      },
      {
        productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions: [],
      },
    );
    const { connection } = closingConnection();
    const options = {
      connection,
      driverId: connection.driverId,
      sessionLabel: 'Main daemon',
      mode: 'drive' as const,
    };
    expect(await render({ ...options, screenReaderFlag: undefined })).toBe('user');
    expect(order).toEqual(['guards', 'render']);
  });

  it("runs the terminal's own commands here, and writes their appearance to this user's settings", async () => {
    // The daemon's process has no terminal to hand over or theme to repaint: the attached terminal
    // runs these commands, so it must be given all of them, and a theme it picks lands in the same
    // user settings file the plain TUI writes.
    const settingsPath = join(scratch, '.test-product', 'settings.json');
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, JSON.stringify({ language: 'ko', syntaxHighlighting: false }));
    const renderStub = vi.fn<typeof renderAttachedApp>(async () => 'user');
    const render = createAttachedAppRender(
      {
        renderAttachedApp: renderStub,
        createThemeSurface,
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter,
        installTuiProcessGuards: vi.fn(),
      },
      {
        productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions: [],
      },
    );
    const { connection } = closingConnection();
    const options = {
      connection,
      driverId: connection.driverId,
      sessionLabel: 'Main daemon',
      mode: 'drive' as const,
    };
    await render({ ...options, screenReaderFlag: undefined });

    const clientCommands = renderStub.mock.calls[0]?.[0].clientCommands;
    expect(clientCommands?.commands.map(({ name }) => name).sort()).toEqual([
      'editor',
      'keybindings',
      'shell',
      'theme',
    ]);
    await clientCommands?.writeAppearanceSettings({ theme: 'light' });
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      language: 'ko',
      theme: 'light',
      syntaxHighlighting: false,
      reducedMotion: false,
    });
  });
});

describe("test-product --attach's own commands follow the plain TUI's module selection", () => {
  it('refuses /editor before creating a plaintext draft in secure mode', async () => {
    const plain = createTestProductRuntime('test-product', { HOME: process.env['HOME'] });
    const productRuntime = createCliRuntimeContext(
      plain.config,
      plain.environment,
      undefined,
      'secure',
    );
    const renderStub = vi.fn<typeof renderAttachedApp>(async () => 'user');
    const render = createAttachedAppRender(
      {
        renderAttachedApp: renderStub,
        createThemeSurface,
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter,
        installTuiProcessGuards: vi.fn(),
      },
      {
        productRuntime,
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions: [],
      },
    );
    const { connection } = closingConnection();
    await render({
      connection,
      driverId: connection.driverId,
      sessionLabel: 'Secure daemon',
      mode: 'drive',
      screenReaderFlag: undefined,
    });
    const editor = renderStub.mock.calls[0]?.[0].clientCommands?.commands.find(
      ({ name }) => name === 'editor',
    );
    expect(editor).toBeDefined();
    const result = await editor!.execute({ canHandoffTerminal: () => true } as never, 'draft');
    expect(result).toMatchObject({
      success: false,
      message: expect.stringContaining('unavailable in secure conversations'),
    });
  });

  it('names a skipped theme and preset without the control sequences of their files', async () => {
    const presetsDirectory = join(scratch, '.test-product', 'presets');
    mkdirSync(presetsDirectory, { recursive: true });
    writeFileSync(join(presetsDirectory, 'broken.json'), OUTSIDE);
    const printed = captureWrites(process.stderr);
    const render = createAttachedAppRender(
      {
        renderAttachedApp: async () => 'user',
        createThemeSurface: (...input) => ({
          ...createThemeSurface(...input),
          skipped: [{ id: 'custom:mine', fileName: 'mine.json', reason: OUTSIDE }],
        }),
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter,
        installTuiProcessGuards: vi.fn(),
      },
      {
        productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions: [],
      },
    );
    const { connection } = closingConnection();
    const { driverId } = connection;
    const options = { connection, driverId, sessionLabel: 'Main daemon', mode: 'drive' as const };
    await render({ ...options, screenReaderFlag: undefined });

    expect(printed.text()).toContain(`Skipped theme "mine.json": ${OUTSIDE_SHOWN}\n`);
    expect(printed.text()).toContain('Skipped external preset "');
    expect(printed.text()).not.toContain('\u001b');
  });

  it('leaves out a client command whose module the selected preset disables', async () => {
    // The attached terminal routes by this set: a module the preset turns off must not come back
    // as a command this terminal runs, because a plain TUI with the same settings would not offer it.
    const presetsDirectory = join(scratch, '.test-product', 'presets');
    mkdirSync(presetsDirectory, { recursive: true });
    writeFileSync(
      join(presetsDirectory, 'no-shell.json'),
      JSON.stringify({
        id: 'no-shell',
        title: 'No shell',
        description: 'Every command but /shell',
        disabledCommandModules: ['agent-command-shell'],
      }),
    );
    const settingsPath = join(scratch, '.test-product', 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ preset: 'no-shell' }));
    const renderStub = vi.fn<typeof renderAttachedApp>(async () => 'user');
    const render = createAttachedAppRender(
      {
        renderAttachedApp: renderStub,
        createThemeSurface,
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter,
        installTuiProcessGuards: vi.fn(),
      },
      {
        productRuntime: createTestProductRuntime('test-product', { HOME: process.env['HOME'] }),
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions: [],
      },
    );
    const { connection } = closingConnection();
    const options = {
      connection,
      driverId: connection.driverId,
      sessionLabel: 'Main daemon',
      mode: 'drive' as const,
    };
    await render({ ...options, screenReaderFlag: undefined });

    const names = renderStub.mock.calls[0]?.[0].clientCommands?.commands.map(({ name }) => name);
    expect(names?.sort()).toEqual(['editor', 'keybindings', 'theme']);
  });
});

describe("test-product --attach's prompt history search", () => {
  /** The options the renderer is given, for an attached terminal in `mode`, and where the history file would be. */
  async function renderedOptions(mode: 'plain' | 'secure'): Promise<{
    readonly options: Parameters<typeof renderAttachedApp>[0];
    readonly historyFile: string;
  }> {
    const base = createTestProductRuntime('test-product', { HOME: process.env['HOME'] });
    const productRuntime =
      mode === 'plain'
        ? base
        : createCliRuntimeContext(base.config, base.environment, undefined, 'secure');
    const renderStub = vi.fn<typeof renderAttachedApp>(async () => 'user');
    const render = createAttachedAppRender(
      {
        renderAttachedApp: renderStub,
        createThemeSurface,
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter,
        installTuiProcessGuards: vi.fn(),
      },
      {
        productRuntime,
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions: [],
      },
    );
    const { connection } = closingConnection();
    await render({
      connection,
      driverId: connection.driverId,
      sessionLabel: 'Main daemon',
      mode: 'drive',
      screenReaderFlag: undefined,
    });
    return {
      options: renderStub.mock.calls[0]![0],
      historyFile: productRuntime.layout.userPaths.history,
    };
  }

  it('searches the user history file in plain mode, as the plain TUI does', async () => {
    const { options } = await renderedOptions('plain');
    expect(options.promptHistorySource).toBeDefined();
    expect(options.promptHistoryProject).toBeDefined();
  });

  it('builds no history store and offers no search in secure mode: this terminal holds no key holder', async () => {
    // A secure process given no key holder refuses to build any conversation store, so the
    // attached terminal must not ask for the history file at all.
    const { options, historyFile } = await renderedOptions('secure');
    expect(options.promptHistorySource).toBeUndefined();
    expect(options.promptHistoryProject).toBeUndefined();
    expect(existsSync(historyFile)).toBe(false);
  });
});

describe('the attached terminal lists the providers of this invocation', () => {
  it('hands the TUI the definitions the entry added', async () => {
    const productRuntime = createTestProductRuntime('test-product', { HOME: process.env['HOME'] });
    const providerDefinitions = startProviderDefinitions(
      {
        providerAdditions: {
          definitions: () => [
            {
              type: 'entry-added',
              createProvider: () => {
                throw new Error('not built');
              },
            },
          ],
        },
      },
      productRuntime,
    );
    const adapter = vi.fn(createDefaultTuiCliAdapter);
    const render = createAttachedAppRender(
      {
        renderAttachedApp: vi.fn(async () => 'user' as const),
        createThemeSurface,
        createNodeKeybindingsSource,
        createDefaultTuiCliAdapter: adapter,
        installTuiProcessGuards: vi.fn(),
      },
      {
        productRuntime,
        cwd: scratch,
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', scratch),
        providerDefinitions,
      },
    );
    const { connection } = closingConnection();
    await render({
      connection,
      driverId: connection.driverId,
      sessionLabel: 'Main daemon',
      mode: 'drive' as const,
      screenReaderFlag: undefined,
    });

    expect(adapter.mock.calls[0]?.[0].providerDefinitions?.map(({ type }) => type)).toContain(
      'entry-added',
    );
  });
});
