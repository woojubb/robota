import { dirname } from 'node:path';

import {
  SECURE_SURFACES,
  readProductConversationMode,
  startListener,
  startWorkspaceRootBroker,
} from '@robota-sdk/agent-local-host';

import { productSecureMode } from '../product/session-sealing.js';

/**
 * Serves a workspace-root broker in this process when its arguments ask for one, settling once the
 * parent was told that it serves; `undefined`, at once, when they do not. A source run starts a
 * process of its own for this, so nothing the broker does not need is imported here: each broker
 * start loads and compiles every import again.
 */
export function serveInternalRootBroker(argv: readonly string[]): Promise<void> | undefined {
  // Compiled Bun adds platform-specific leading argv entries. Our internal launch always puts
  // the marker and its three arguments last, regardless of how the executable names itself.
  const marker = argv.length - 4;
  if (marker < 1 || argv[marker] !== '--internal-root-broker') return undefined;
  const [endpoint, lockDirectory, historyFile] = argv.slice(marker + 1) as [string, string, string];
  return serve(endpoint, lockDirectory, historyFile);
}

async function serve(endpoint: string, lockDirectory: string, historyFile: string): Promise<void> {
  // The mode of the state root this broker serves, which holds the approvals file. This process's own
  // environment may name another product or another home.
  const conversationMode = readProductConversationMode(dirname(historyFile));
  await startListener(
    SECURE_SURFACES['control-socket'],
    productSecureMode({ conversationMode }),
    () => startWorkspaceRootBroker(endpoint, lockDirectory, historyFile),
  );
  process.send?.('ready');
}
