import { readSync } from 'node:fs';

import { replyOf, startControlEndpoint } from '../../testing/control-endpoint.ts';

/**
 * A registered runtime whose process does nothing, not even take a client, until its stdin says so:
 * what a machine that is held up looks like to whoever asks it.
 */
const [root, id] = process.argv.slice(2);
await startControlEndpoint({
  root,
  id,
  answer: (request, context) =>
    replyOf(context.id, context.generation, request.command === 'attach'
      ? { status: 'attached', driverId: 'attach:1' }
      : { status: 'running' }),
});
process.send('held up', () => {
  readSync(0, Buffer.alloc(1));
});
process.once('disconnect', () => process.exit());
