/**
 * Where the personal agent finds its built web UI (`dist/web`, built from the app's `web/` folder). Serving it behind
 * the access code is the shared loopback GUI server's job (`agent-local-host`), the same one the CLI
 * uses.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The built web UI, or `undefined` when it has not been built. */
export function resolveGuiRoot(): string | undefined {
  try {
    const root = fileURLToPath(new URL('../../../dist/web', import.meta.url));
    readFileSync(join(root, 'index.html'));
    return root;
  } catch {
    return undefined;
  }
}

/** The index markup that describes the runtime connection. The URL carries the WebSocket credential. */
export function guiHeadHtml(wsUrl: string, hosted: boolean): string {
  const wsMeta = `<meta name="ws-url" content="${wsUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" />`;
  return hosted ? `${wsMeta}\n<meta name="personal-agent-hosted" content="true" />` : wsMeta;
}

export const GUI_LABELS = {
  title: 'Personal agent',
  prompt: 'Access code',
  submit: 'Open',
} as const;
