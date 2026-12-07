/**
 * The executor alone, for the hosted server's container image. It holds no gateway, console or data
 * code, so a change to those builds the same image and replaces no running container.
 */
import { composeExecutor } from './executor.js';
import { serve } from './serve.js';

serve((config) => {
  if (config.role !== 'executor')
    throw new Error('This build serves only ROBOTA_SERVER_ROLE=executor');
  return composeExecutor(config);
});
