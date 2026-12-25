/** Test-only source entry for the adversary's plain-runtime negative control. */
import { TEST_BROKER_TIMEOUT_MS } from '@robota-sdk/agent-local-host/testing';

import { startCliEntry } from '../cli-entry.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';

const runtime = resolveCliRuntimeContext({ environment: process.env, brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS });
await startCliEntry({ productRuntime: runtime });
