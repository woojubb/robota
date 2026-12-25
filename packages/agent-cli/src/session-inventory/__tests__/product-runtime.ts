import { join } from 'node:path';

import {
  createSupervisedTestRoot,
  type ISupervisedTestRoot,
} from '@robota-sdk/agent-local-host/testing';
import { afterEach } from 'vitest';

import { stopTestWorkspaceBroker } from '../../__tests__/helpers/approve-test-workspace.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';

let state: ISupervisedTestRoot | undefined;
afterEach(async () => {
  const ended = state;
  state = undefined;
  if (ended === undefined) return;
  try {
    await stopTestWorkspaceBroker(inventoryRuntime(ended.scratch));
  } finally {
    ended.remove();
  }
});

/**
 * One explicit, disposable product state root per test; no shared durable user state. A broker that a test
 * starts for it ends with it.
 */
export function createInventoryRuntime() {
  state ??= createSupervisedTestRoot();
  return inventoryRuntime(state.scratch);
}

function inventoryRuntime(root: string) {
  return createTestProductRuntime('test-product', {
    PRODUCT_USER_STATE_DIR: root,
    PRODUCT_CACHE_DIR: join(root, 'cache'),
    PRODUCT_LOG_DIR: join(root, 'logs'),
    HOME: process.env['HOME'],
  });
}
