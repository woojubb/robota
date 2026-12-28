import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { workspaceRootBrokerEndpoint } from '@robota-sdk/agent-local-host';
import { startTestWorkspaceRootBroker } from '@robota-sdk/agent-local-host/testing';
import { expect, it, onTestFinished } from 'vitest';

import { fromSource } from './helpers/source-run.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';
import { askTestBroker } from './helpers/test-workspace-root-broker.js';
import { launchCliBroker } from '../startup/workspace-root-broker-composition.js';

it('can re-enter the serve-only executable to check a fresh workspace', async () => {
  const userRoot = makeCanonicalTempDir('headless-broker-');
  onTestFinished(() => rmSync(userRoot, { recursive: true, force: true }));
  const entry = fileURLToPath(new URL('../headless-bin.ts', import.meta.url));
  const broker = await startTestWorkspaceRootBroker(
    { userRoot, historyFile: join(userRoot, 'trust.json') },
    (serve) => {
      // A compiled executable runs its own entry with the launcher's four trailing arguments.
      const launch = launchCliBroker(serve);
      return { ...launch, args: [...fromSource(entry), ...launch.args.slice(-4)] };
    },
  );
  onTestFinished(() => broker.close());
  const reply = await askTestBroker(workspaceRootBrokerEndpoint(userRoot), { op: 'ping' });
  expect(reply.status).toBe('ready');
});
