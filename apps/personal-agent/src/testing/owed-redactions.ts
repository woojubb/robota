import { vi } from 'vitest';

import type { IOwedRedactions } from '../base/sessions/owed-redactions.js';

/**
 * Resolves when what a session owes is paid, which comes after the session was cleaned and saved. Ask
 * before the debt can be paid.
 */
export function debtPaid(owed: IOwedRedactions, sessionId: string): Promise<void> {
  const settle = owed.settle.bind(owed);
  return new Promise((resolve) => {
    vi.spyOn(owed, 'settle').mockImplementation((id) => {
      settle(id);
      if (id === sessionId) resolve();
    });
  });
}
