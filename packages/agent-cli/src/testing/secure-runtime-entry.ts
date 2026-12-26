/** Test-only source entry: exercise the real startup with secure mode enabled for this runtime. */
import { TEST_BROKER_TIMEOUT_MS } from '@robota-sdk/agent-local-host/testing';

import { NO_TIMEOUT } from '../__tests__/helpers/start-deadline.js';
import { startCliEntry } from '../cli-entry.js';
import { overrideProductSecureMode } from '../product/session-sealing.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';

const runtime = resolveCliRuntimeContext({
  environment: process.env,
  brokerTimeoutMs: TEST_BROKER_TIMEOUT_MS,
  // This runtime does not end the opening of a link for the time it takes: the side that opens the link has its own limit.
  linkHandshakeTimeoutMs: NO_TIMEOUT.timeoutMs,
});
overrideProductSecureMode(runtime, true);
// The test that runs this entry decides how long a start it forwards may take: until the test ends, or no time at all.
const outOfTime = process.env.TEST_FORWARDED_START === 'out-of-time';
const forwardedStartDeadline = outOfTime ? AbortSignal.abort() : new AbortController().signal;
await startCliEntry({ productRuntime: runtime, forwardedStartDeadline });
