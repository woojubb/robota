import { rmSync } from 'node:fs';

import { stopTestWorkspaceBroker } from './approve-test-workspace.js';
import { createTestProductRuntime } from './product-runtime.js';

import type { ICliRuntimeContext } from '../../product/runtime-context.js';

/**
 * Removes a home that a CLI start has used. A start launches a detached broker for the state in it,
 * which ends first: Windows removes no file a process holds open, and elsewhere the broker would
 * outlive its state. `runtime` is the product whose state the home holds.
 */
export async function removeTestHome(
  home: string,
  runtime: ICliRuntimeContext = createTestProductRuntime('test-product', { HOME: home }),
): Promise<void> {
  await stopTestWorkspaceBroker(runtime);
  rmSync(home, { recursive: true, force: true });
}
