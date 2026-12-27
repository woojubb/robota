/**
 * `--serve --open` gives a CLI session an optional local browser view. The CLI assembles
 * `dist/web` from the shared web assets and serves it separately from the WebSocket transport.
 * The injected WebSocket URL contains a credential, so the loopback server requires an access code.
 */

import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { withChildSession } from '@robota-sdk/agent-core/node';
import { startLoopbackGuiServer } from '@robota-sdk/agent-local-host';
import { publicProductConfig } from '@robota-sdk/product-config';

import type { ICliRuntimeContext } from '../product/runtime-context.js';

/** A running monitor-UI HTTP server: its localhost URL + a graceful close. */
export interface IMonitorUiServer {
  url: string;
  accessCode: string;
  close: () => Promise<void>;
}

// The access code must stay with the person opening the local session.
export function requireLocalBrowserTerminal(): void {
  if (!process.stdout.isTTY) {
    throw new Error('Opening the local browser view requires an interactive terminal for its access code.');
  }
}

export function servedAtMessage(url: string, runtime: ICliRuntimeContext): string {
  return `Local browser view for ${runtime.config.identity.displayName} CLI is open at ${url}\n`;
}

/** A separate product serves only assets explicitly packaged by its own entry. */
export function resolveProductWebRoot(runtime: ICliRuntimeContext): string {
  const { artifact } = runtime;
  const root = artifact === undefined
    ? fileURLToPath(new URL('../web', import.meta.url))
    : artifact.webRoot;
  if (root && statSync(join(root, 'index.html'), { throwIfNoEntry: false })?.isFile()) return root;

  const product = runtime.config.identity.displayName;
  if (artifact !== undefined) {
    throw new Error(`${product} CLI has no local browser files. Supply a webRoot containing index.html.`);
  }
  throw new Error(
    `${product} CLI has no local browser files (dist/web). Use the npm CLI or the desktop app.`,
  );
}

/** The CLI's index additions: the live WS URL and the public product configuration. */
function monitorHead(wsUrl: string, runtime: ICliRuntimeContext): string {
  const config = JSON.stringify(publicProductConfig(runtime.config)).replaceAll('<', '\\u003c');
  return `<meta name="ws-url" content="${wsUrl}" /><script id="product-config" type="application/json">${config}</script>`;
}

/**
 * Serve the monitor SPA at `webRoot` on loopback through the shared access-code GUI server,
 * injecting the live WS URL and the product configuration into its index.
 */
export async function startMonitorUiServer(
  webRoot: string,
  wsUrl: string,
  runtime: ICliRuntimeContext,
): Promise<IMonitorUiServer> {
  return startLoopbackGuiServer({
    webRoot,
    headHtml: monitorHead(wsUrl, runtime),
    labels: {
      title: `${runtime.config.identity.displayName} CLI · Local browser`,
      submit: 'Open local session',
    },
  });
}

/** Best-effort open of `url` in the default browser (macOS `open`, Windows `start`, else `xdg-open`). */
export function openInBrowser(url: string): void {
  const cmd =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
  try {
    // Detached and unreferenced in both modes: the opener hands off to the browser and is not ended
    // with this process.
    const child = spawn(cmd, [url], withChildSession({
      stdio: 'ignore',
      detached: true,
      shell: process.platform === 'win32',
    }));
    child.on('error', () => {});
    child.unref();
  } catch {
    // allow-fallback: opening the browser is a convenience — a failure must not crash the serve host.
  }
}
