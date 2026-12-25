import { receiveForwardedEnvironment } from '../startup/forwarded-environment.js';

try {
  const timeoutMs = process.env.FORWARDED_TEST_TIMEOUT_MS;
  const admission = await receiveForwardedEnvironment(process.argv, timeoutMs === undefined ? {} : { timeoutMs: Number(timeoutMs) });
  process.send?.({ result: 'accepted', ...admission });
} catch (error) {
  process.send?.({ result: 'refused', message: error instanceof Error ? error.message : 'failed' });
  process.exitCode = 1;
}
