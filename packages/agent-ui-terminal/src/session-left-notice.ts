import { sanitizeTerminalText } from './sanitize-terminal-text.js';

import type { TSessionShutdownOutcome } from '@robota-sdk/agent-framework';

const MS_PER_SECOND = 1000;

/**
 * What the person is told about a session this terminal left: nothing when it shut down in time, else
 * the only sign that the end of its last turn may be missing.
 */
export function sessionLeftNotice(end: TSessionShutdownOutcome): string | undefined {
  switch (end.outcome) {
    case 'finished':
      return undefined;
    case 'left':
      return (
        `The session you left had not finished shutting down after ` +
        `${end.afterMs / MS_PER_SECOND} seconds. A hook or turn of it may still be running, and the ` +
        'end of that turn may not be saved.'
      );
    case 'failed': {
      const reason = end.error instanceof Error ? end.error.message : String(end.error);
      return `The session you left did not shut down properly: ${sanitizeTerminalText(reason)}`;
    }
  }
}
