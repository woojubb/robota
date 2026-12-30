import { formatExternalEventGrant } from '@robota-sdk/agent-product/command';

import type { IExternalEventGrantRow } from './external-event-grant-host.js';

/** One line per grant: label, principal kind, state and counts. No principal value is ever shown. */
export function formatExternalEventGrantRows(rows: readonly IExternalEventGrantRow[]): string {
  if (rows.length === 0) return 'No external event grants.\n';
  return `${rows.map(formatExternalEventGrant).join('\n')}\n`;
}
