import { join } from 'node:path';

import {
  createSupervisedTestRoot,
  type ISupervisedTestRoot,
} from '@robota-sdk/agent-local-host/testing';
import { afterEach } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';

let state: ISupervisedTestRoot | undefined;
afterEach(() => {
  state?.remove();
  state = undefined;
});

/** One explicit, disposable product state root per test; no shared durable user state. */
export function createInventoryRuntime() {
  state ??= createSupervisedTestRoot();
  const root = state.scratch;
  return createTestProductRuntime('test-product', {
    PRODUCT_USER_STATE_DIR: root,
    PRODUCT_CACHE_DIR: join(root, 'cache'),
    PRODUCT_LOG_DIR: join(root, 'logs'),
    HOME: process.env['HOME'],
  });
}
