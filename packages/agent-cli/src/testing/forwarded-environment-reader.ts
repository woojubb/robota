import { receiveForwardedEnvironment } from '../startup/forwarded-environment.js';

try {
  const admission = await receiveForwardedEnvironment(process.argv);
  process.send?.({ result: 'accepted', ...admission });
} catch (error) {
  process.send?.({ result: 'refused', message: error instanceof Error ? error.message : 'failed' });
  process.exitCode = 1;
}
