/** What the process holds that a forget must reach: the sessions it runs, and what their saves owe. */
import type { IOwedRedactions } from './owed-redactions.js';

import type { TTextRedactor } from '@robota-sdk/agent-framework';

/** The part of a running session a forget needs. */
export interface ILiveConversation {
  readonly sessionId: string;
  getName(): string | undefined;
  /** `busy` while a turn, a prompt or a parked execution is in progress; nothing is changed then. */
  redactConversation(redact: TTextRedactor): 'redacted' | 'unchanged' | 'busy';
  on(event: 'complete' | 'interrupted' | 'error', handler: () => void): void;
  off(event: 'complete' | 'interrupted' | 'error', handler: () => void): void;
}

/** What the running process holds: the sessions it runs, and what their saves owe. */
export interface IHeldConversations {
  live(): readonly ILiveConversation[];
  readonly owed: IOwedRedactions;
}
