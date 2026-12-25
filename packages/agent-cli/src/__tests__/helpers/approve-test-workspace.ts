import { createBrokeredWorkspaceTrust } from '../../startup/workspace-root-broker-composition.js';
import { spawn } from '@homebridge/node-pty-prebuilt-multiarch';
import { requestWorkspaceRootBroker, workspaceRootBrokerEndpoint } from '@robota-sdk/agent-local-host';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';

import { createBuiltInBinaryRuntime } from './product-runtime.js';
import { startTestRuntimeBroker } from './test-workspace-root-broker.js';

import type { ICliRuntimeContext } from '../../product/runtime-context.js';

/** Supplies a test-owned approval directly to the brokered service. */
export async function approveTestWorkspace(cwd: string, runtime: ICliRuntimeContext): Promise<number> {
  const brokered = await createBrokeredWorkspaceTrust(runtime);
  try {
    const candidate = await brokered.prepare(cwd);
    return (await brokered.grant(cwd, candidate)).status === 'trusted' ? 0 : 1;
  } finally {
    brokered.close();
  }
}

/**
 * Stop the broker of this fixture's disposable state, whether a product start launched it or
 * `approveTestWorkspaceCommand` did. A product's is a detached process, so its end is followed through
 * its answer, which it sends once it has closed and holds nothing any more. A test that can start the
 * broker itself owns one with `startTestRuntimeBroker`.
 */
export async function stopTestWorkspaceBroker(runtime: ICliRuntimeContext | string): Promise<void> {
  const endpoint = workspaceRootBrokerEndpoint(typeof runtime === 'string' ? runtime : runtime.layout.userRoot);
  try {
    const answer = await requestWorkspaceRootBroker(endpoint, { op: 'stop' });
    if (answer.status !== 'stopped') throw new Error(`The test broker did not stop: ${JSON.stringify(answer)}.`);
  } catch (error) {
    // No broker was started for this state, or it has ended.
    if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  }
  // On Windows the endpoint is a pipe name and the broker's directory lies in the disposable state.
  if (process.platform !== 'win32') rmSync(dirname(endpoint), { recursive: true, force: true });
}

/**
 * Test-owned terminal enters an affirmative answer through the normal CLI prompt. The broker of the
 * built-in product's state in `env.HOME` runs before the command does, so the command attaches to it:
 * the product gives a broker it launches itself a few seconds, which a loaded machine can exceed from
 * source. `stopTestWorkspaceBroker` ends it.
 */
export async function approveTestWorkspaceCommand(
  command: string,
  cwd: string,
  env: Record<string, string> & { readonly HOME: string },
  prefix: readonly string[] = [],
): Promise<{ code: number; status: number; stdout: string; stderr: string }> {
  await startTestRuntimeBroker(createBuiltInBinaryRuntime(env.HOME));
  return new Promise((resolve, reject) => {
    let terminal;
    try {
      terminal = spawn(command, [...prefix, 'trust', '--yes'], { cwd, env, cols: 100, rows: 30 });
    } catch (error) {
      reject(error);
      return;
    }
    let output = '';
    let answered = false;
    terminal.onData((chunk) => {
      output += chunk;
      if (!answered && output.includes('Trust this exact folder? [y/N]')) {
        answered = true;
        terminal.write('y\r');
      }
    });
    // A command that ends without asking settles too, with its own exit code and output.
    terminal.onExit(({ exitCode }) => {
      resolve({ code: exitCode, status: exitCode, stdout: output, stderr: output });
    });
  });
}
