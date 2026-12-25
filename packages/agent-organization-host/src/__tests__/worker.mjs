import { appendFileSync } from 'node:fs';
import { OrganizationLedger, OrganizationRefused } from '../index.ts';

process.on('message', (message) => {
  const ledger = new OrganizationLedger({ ...message.options, now: () => message.now });
  let result;
  try {
    result = ledger.reserve(
      message.call.request,
      message.reservation,
      message.call.approval,
      false,
    ).kind;
    if (message.effectPath !== undefined && result === 'reserved')
      appendFileSync(message.effectPath, 'external-effect\n');
  } catch (error) {
    if (!(error instanceof OrganizationRefused)) throw error;
    result = error.reason;
  } finally {
    ledger.close();
  }
  process.send({ kind: 'result', result });
});
process.send({ kind: 'ready' });
