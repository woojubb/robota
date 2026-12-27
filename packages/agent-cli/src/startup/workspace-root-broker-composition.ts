import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BrokeredWorkspaceTrustService,
  workspaceRootBrokerEndpoint,
  ensureWorkspaceRootBroker as ensureLocalWorkspaceRootBroker,
} from '@robota-sdk/agent-local-host';

import type { TWorkspaceRootBrokerLauncher } from '@robota-sdk/agent-local-host';
import type { ICliRuntimeContext } from '../product/runtime-context.js';

const START_MS = 5_000;

/** Runs this CLI as the broker: its own binary re-entered, or from source the entry that serves only it. */
export const launchCliBroker: TWorkspaceRootBrokerLauncher = ({
  endpoint,
  lockDirectory,
  historyFile,
}) => {
  const sourceEntry = fileURLToPath(new URL('../broker-bin.ts', import.meta.url));
  const loaderUrl = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url);
  const source = existsSync(sourceEntry) && existsSync(loaderUrl);
  // The CLI runs under Bun only as a compiled executable. Re-enter its embedded main directly;
  // forwarding Bun's platform-specific virtual entry as a script would turn it into an argument.
  const compiledBun = process.versions.bun !== undefined;
  const script = source
    ? ['--import', loaderUrl.href, '--conditions=product-source', sourceEntry]
    : !compiledBun &&
        process.argv[1] !== undefined &&
        existsSync(process.argv[1]) &&
        resolve(process.argv[1]) !== resolve(process.execPath)
      ? [process.argv[1]]
      : [];
  return {
    executable: process.execPath,
    args: [
      ...(source || compiledBun ? [] : process.execArgv),
      ...script,
      '--internal-root-broker',
      endpoint,
      lockDirectory,
      historyFile,
    ],
    startMs: START_MS,
  };
};

/** Start this product's workspace-root broker once, or attach to the live one; resolves to its endpoint. */
export function ensureWorkspaceRootBroker(runtime: ICliRuntimeContext): Promise<string> {
  return ensureLocalWorkspaceRootBroker(
    {
      userRoot: runtime.layout.userRoot,
      historyFile: runtime.layout.userPaths.workspaceTrust,
      requestTimeoutMs: runtime.brokerTimeoutMs,
    },
    launchCliBroker,
  );
}

/** What the person is told when a broker an older CLI started refuses an operation added since. */
export function staleBrokerMessage(operation: string): string {
  return (
    `The running workspace-root broker is older than this CLI and cannot ${operation}. ` +
    'Restart the workspace-root broker: end its process (started with --internal-root-broker), ' +
    'then run the command again so a current broker starts.'
  );
}

/** The trust service over this product's live broker, laid out by this product's project state directories. */
export function createBrokeredWorkspaceTrust(
  runtime: ICliRuntimeContext,
  mode: 'start-or-attach' | 'attach-only' = 'start-or-attach',
): Promise<BrokeredWorkspaceTrustService> {
  return BrokeredWorkspaceTrustService.create({
    projectStateDirectories: runtime.layout.projectStateDirectories,
    // A native desktop host cannot re-enter its own executable as the CLI broker.
    ensureBroker: mode === 'attach-only'
      ? async () => workspaceRootBrokerEndpoint(runtime.layout.userRoot)
      : () => ensureWorkspaceRootBroker(runtime),
    staleBrokerMessage,
    requestTimeoutMs: runtime.brokerTimeoutMs,
  });
}
