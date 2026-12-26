import { rmSync } from 'node:fs';

import { onTestFinished } from 'vitest';

import { stopTestWorkspaceBroker } from './approve-test-workspace.js';
import { createTestProductRuntime } from './product-runtime.js';
import { startTestRuntimeBroker } from './test-workspace-root-broker.js';

import type { ICliRuntimeContext } from '../../product/runtime-context.js';

/**
 * Runs the broker of the state in `home` before a CLI start asks for one. The start attaches to it; a
 * broker it launched itself would have five seconds to come up, and a start without one runs untrusted.
 * `removeTestHome` ends it; `openTestHome` does both for a home of one test.
 */
export async function startTestHomeBroker(
  home: string,
  runtime: ICliRuntimeContext = createTestProductRuntime('test-product', { HOME: home }),
): Promise<void> {
  await startTestRuntimeBroker(runtime);
}

/**
 * Runs the broker of a home that one test uses, and removes the home when the test is over. The removal
 * is the test runner's to call, so it also comes after a failure before the test's own `try` and after a
 * time limit, which leaves the test waiting where it was.
 */
export async function openTestHome(home: string, runtime?: ICliRuntimeContext): Promise<void> {
  onTestFinished(() => removeTestHome(home, runtime));
  await startTestHomeBroker(home, runtime);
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
