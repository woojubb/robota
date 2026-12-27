// @vitest-environment jsdom
/**
 * One web frontend, several hosts. The desktop app hands the page its sidecar through the
 * Electron preload bridge; in a browser the address comes from the page itself. The frontend never
 * needs to know which one it runs in beyond this seam.
 */

import { describe, expect, it, vi } from 'vitest';

import { resolveBrowserHost, resolveDesktopHost } from '../gui-host.js';

function page(
  options: { meta?: string; search?: string; host?: string; protocol?: string } = {},
): Parameters<typeof resolveDesktopHost>[0] {
  const pageDocument = document.implementation.createHTMLDocument();
  if (options.meta !== undefined) {
    const meta = pageDocument.createElement('meta');
    meta.name = 'ws-url';
    meta.content = options.meta;
    pageDocument.head.append(meta);
  }
  return {
    document: pageDocument,
    location: {
      search: options.search ?? '',
      host: options.host ?? 'localhost:5173',
      protocol: options.protocol ?? 'http:',
    },
  };
}

function desktopBridge() {
  return {
    getEndpoint: vi.fn(async () => 'ws://127.0.0.1:1?token=t'),
    signalReady: vi.fn(),
    onState: vi.fn(() => () => {}),
    restartRuntime: vi.fn(async () => {}),
    recoverRuntime: vi.fn(async () => 'retry' as const),
    trustQuestion: vi.fn(async () => null),
    answerTrust: vi.fn(async () => ({})),
    pickFiles: vi.fn(async () => [{ path: '/repo/a.ts', name: 'a.ts', size: 10 }]),
    getPathForFile: vi.fn(() => '/repo/dropped.ts'),
    onOpenSettings: vi.fn(() => () => {}),
    openPath: vi.fn(async () => ({})),
  };
}

describe('resolveDesktopHost', () => {
  it('uses the desktop bridge when the Electron preload provides one', async () => {
    const bridge = desktopBridge();
    const host = resolveDesktopHost({ ...page(), bridge });
    expect(host.kind).toBe('desktop');
    await expect(host.getEndpoint()).resolves.toBe('ws://127.0.0.1:1?token=t');
    host.signalReady();
    expect(bridge.signalReady).toHaveBeenCalled();
    expect(bridge.getEndpoint.mock.contexts[0]).toBe(bridge);
    expect(bridge.signalReady.mock.contexts[0]).toBe(bridge);
    await host.restartRuntime?.();
    expect(bridge.restartRuntime).toHaveBeenCalled();
    await expect(host.trustQuestion?.()).resolves.toBeNull();
    await host.answerTrust?.('restricted');
    expect(bridge.answerTrust).toHaveBeenCalledWith('restricted');
    // The composer's attach button and drop handler reach the bridge through these two.
    await expect(host.pickFiles?.()).resolves.toEqual([
      { path: '/repo/a.ts', name: 'a.ts', size: 10 },
    ]);
    const file = new File(['x'], 'dropped.ts');
    expect(host.getPathForFile?.(file)).toBe('/repo/dropped.ts');
    expect(bridge.getPathForFile).toHaveBeenCalledWith(file);
    const listener = vi.fn();
    host.onOpenSettings(listener);
    expect(bridge.onOpenSettings).toHaveBeenCalledWith(listener);
    // The Project panel's Memory "Open in editor" reaches the bridge's openPath.
    host.openMemoryInEditor?.('.fixture-state/memory/MEMORY.md');
    expect(bridge.openPath).toHaveBeenCalledWith('.fixture-state/memory/MEMORY.md');
  });

  it('only an explicitly local desktop workspace can recover in the background', async () => {
    const bridge = desktopBridge();
    expect(resolveDesktopHost({ ...page(), bridge }).recoverRuntime).toBeUndefined();
    const local = { ...bridge, runtimeMode: 'local' as const };
    const host = resolveDesktopHost({ ...page(), bridge: local });
    await expect(host.recoverRuntime?.()).resolves.toBe('retry');
    expect(bridge.recoverRuntime.mock.contexts[0]).toBe(local);
  });

  it('keeps remote task paths outside the local desktop filesystem', () => {
    const bridge = { ...desktopBridge(), runtimeMode: 'remote' as const };
    const host = resolveDesktopHost({ ...page(), bridge });
    expect(host.pickFiles).toBeUndefined();
    expect(host.getPathForFile).toBeUndefined();
    expect(host.openMemoryInEditor).toBeUndefined();
    expect(host.trustQuestion).toBeUndefined();
    expect(host.answerTrust).toBeUndefined();
    expect(host.restartRuntime).toBeDefined();
    expect(host.recoverRuntime).toBeUndefined();
  });

  it('routes secure desktop sessions only through the admitted port', async () => {
    const bridge = { ...desktopBridge(), runtimeMode: 'secure' as const };
    const session = {
      subscribe: vi.fn(() => () => {}), send: vi.fn(() => true), close: vi.fn(),
    };
    const host = resolveDesktopHost({
      ...page({ meta: 'ws://localhost:8765', search: '?ws=ws://localhost:6543' }),
      bridge,
      desktopSession: session,
    });
    expect(host.secureMode).toBe(true);
    expect(host.makeSessionClient).toBeDefined();
    await expect(host.getEndpoint()).resolves.toBeNull();
    expect(bridge.getEndpoint).not.toHaveBeenCalled();
    expect(host.openMemoryInEditor).toBeUndefined();
    expect(bridge.openPath).not.toHaveBeenCalled();
    expect(host.trustQuestion).toBeUndefined();
    expect(host.answerTrust).toBeUndefined();
    expect(host.restartRuntime).toBeUndefined();
    expect(host.recoverRuntime).toBeUndefined();
    await host.pickFiles?.();
    host.getPathForFile?.(new File(['x'], 'dropped.ts'));
    expect(bridge.pickFiles.mock.contexts[0]).toBe(bridge);
    expect(bridge.getPathForFile.mock.contexts[0]).toBe(bridge);
    const client = host.makeSessionClient!({ onMessage: () => {}, onStatusChange: () => {} });
    client.connect();
    expect(session.subscribe).toHaveBeenCalledOnce();
    client.disconnect();
  });

  it('refuses a secure desktop window without its admitted session bridge', () => {
    const bridge = { ...desktopBridge(), runtimeMode: 'secure' as const };
    expect(() => resolveDesktopHost({ ...page(), bridge })).toThrow('Secure desktop session bridge is missing.');
  });

  it('never uses a browser URL as a substitute for the desktop preload', () => {
    expect(() => resolveDesktopHost(page({ search: '?ws=ws://localhost:7890' }))).toThrow('Desktop bridge is missing');
  });
});

describe('resolveBrowserHost', () => {
  it('ignores desktop properties supplied by a web page', async () => {
    const environment = { ...page({ meta: 'ws://localhost:7070' }), bridge: desktopBridge() };
    const host = resolveBrowserHost(environment);
    expect(host.kind).toBe('browser');
    await expect(host.getEndpoint()).resolves.toBe('ws://localhost:7070');
    expect(host.pickFiles).toBeUndefined();
  });

  it('in a browser, prefers the address the CLI injected into the page', async () => {
    const host = resolveBrowserHost(
      page({ protocol: 'https:', meta: '  wss://127.0.0.1:4321?token=a  ', search: '?ws=ws%3A%2F%2Fother' }),
    );
    expect(host.kind).toBe('browser');
    expect(host.restartRuntime).toBeUndefined();
    expect(host.recoverRuntime).toBeUndefined();
    // A browser page is served by a runtime that already started; there is nothing to ask first.
    expect(host.trustQuestion).toBeUndefined();
    await expect(host.getEndpoint()).resolves.toBe('wss://127.0.0.1:4321?token=a');
    // A plain browser has no native picker and no way to resolve a File's real path — the
    // composer reads the absence of these two as "attach only shows the plain sentence".
    expect(host.pickFiles).toBeUndefined();
    expect(host.getPathForFile).toBeUndefined();
    // A plain browser cannot open a file in an external editor — the Project panel's
    // Memory section reads this absence as "hide 'Open in editor' entirely".
    expect(host.openMemoryInEditor).toBeUndefined();
  });

  it('in a browser without an injected address, takes ?ws= from the page URL', async () => {
    const url = 'ws://127.0.0.1:7070?token=dev';
    const host = resolveBrowserHost(page({ search: `?ws=${encodeURIComponent(url)}` }));
    await expect(host.getEndpoint()).resolves.toBe(url);
  });

  it('falls back to the page host, where HTTP and WS share a port', async () => {
    const host = resolveBrowserHost(page({ host: '127.0.0.1:9000' }));
    await expect(host.getEndpoint()).resolves.toBe('ws://127.0.0.1:9000');
  });

  it('uses TLS on HTTPS pages with no usable address override', async () => {
    const host = resolveBrowserHost(page({ protocol: 'https:', meta: ' ', search: '?ws=%20' }));
    await expect(host.getEndpoint()).resolves.toBe('wss://localhost:5173');
  });

  it('a browser host has no process to supervise: ready is a no-op and no state ever arrives', () => {
    const host = resolveBrowserHost(page());
    const listener = vi.fn();
    const off = host.onState(listener);
    host.signalReady();
    off();
    expect(listener).not.toHaveBeenCalled();
  });

  it('a browser host has no menu: onOpenSettings is a harmless no-op', () => {
    const host = resolveBrowserHost(page());
    const listener = vi.fn();
    const off = host.onOpenSettings(listener);
    off();
    expect(listener).not.toHaveBeenCalled();
  });
});
