import { rmSync } from 'node:fs';

import { stopTestWorkspaceBroker } from './approve-test-workspace.js';
import { createTestProductRuntime } from './product-runtime.js';
import { startTestRuntimeBroker } from './test-workspace-root-broker.js';

import type { ICliRuntimeContext } from '../../product/runtime-context.js';

/**
 * Runs the broker of the state in `home` before a CLI start asks for one. The start attaches to it; a
 * broker it launched itself would have five seconds to come up, and a start without one runs untrusted.
 * `removeTestHome` ends it.
 */
export async function startTestHomeBroker(
  home: string,
  runtime: ICliRuntimeContext = createTestProductRuntime('test-product', { HOME: home }),
): Promise<void> {
  await startTestRuntimeBroker(runtime);
}

/**
 * Removes a home that a CLI start has used. The broker of the state in it, the test's own or one the
 * start launched, ends first: Windows removes no file a process holds open, and elsewhere the broker would
 * outlive its state. `runtime` is the product whose state the home holds.
 */
export async function removeTestHome(
  home: string,
  runtime: ICliRuntimeContext = createTestProductRuntime('test-product', { HOME: home }),
): Promise<void> {
  await stopTestWorkspaceBroker(runtime);
  rmSync(home, { recursive: true, force: true });
}
