import { createServer } from 'node:http';
import {
  OrganizationBroker,
  OrganizationLedger,
  createOrganizationStateActions,
  createOrganizationHttpHandler,
} from '../index.ts';
import { manualScheduler } from './manual-scheduler.ts';

process.on('message', (message) => {
  const now = () => message.now;
  const ledger = new OrganizationLedger({ ...message.options, now });
  const installed = createOrganizationStateActions(ledger, {
    resource: 'board',
    readRoles: ['operator'],
    writeRoles: ['operator'],
    writeRequiresApproval: false,
    reservation: { tokens: 0, timeMs: 1000, costMicros: 0 },
  });
  const actions = installed.map((action) =>
    message.loseWriteAck && action.operation === 'state.write'
      ? {
          ...action,
          execute: async (operation, context) => {
            await action.execute(operation, context);
            process.send({ kind: 'committed' });
            return new Promise(() => {});
          },
        }
      : action,
  );
  // Nothing moves this scheduler, so no deadline passes here.
  const broker = new OrganizationBroker({ ledger, actions, now, scheduler: manualScheduler() });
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
