import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import {
  OrganizationBroker,
  OrganizationLedger,
  createOrganizationGitActions,
  OrganizationGitAsset,
  createOrganizationHttpHandler,
} from '../index.ts';
import { manualScheduler } from './manual-scheduler.ts';

/** Stops this process for good, with the ledger transaction open, for the test to kill it here. */
function hold() {
  process.send({ kind: 'held' });
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

process.on('message', (message) => {
  const now = () => message.now;
  // Nothing moves this scheduler, so no deadline passes here, and Git may take as long as it needs.
  const scheduler = manualScheduler();
  const ledger = new OrganizationLedger({ ...message.options, now });
  const asset = new OrganizationGitAsset({
    ...message.asset,
    monotonicNow: scheduler.monotonicNow,
    runGit: (file, args, options) => {
      const publishes = args.includes('update-ref');
      if (publishes && message.hold === 'before') hold();
      const output = execFileSync(file, args, { ...options, timeout: undefined });
      if (publishes && message.hold === 'after') hold();
      return output;
    },
  });
  const actions = createOrganizationGitActions(ledger, {
    resource: 'source',
    asset,
    readRoles: ['operator'],
    writeRoles: ['operator'],
    reservation: { tokens: 0, timeMs: 5000, costMicros: 0 },
  });
  const broker = new OrganizationBroker({ ledger, actions, now, scheduler });
  const server = createServer(
    createOrganizationHttpHandler({ broker, audience: message.options.audience }),
  );
  server.listen(0, '127.0.0.1', () =>
    process.send({
      kind: 'initialized',
      endpoint: `http://127.0.0.1:${server.address().port}`,
    }),
  );
});
process.send({ kind: 'ready' });
