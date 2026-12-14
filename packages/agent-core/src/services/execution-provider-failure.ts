import { announceAppend } from './execution-event-helpers';
import type { TExecutionEventCallback, TExecutionEventData } from '../interfaces/agent';
import type { TUniversalMessageMetadata } from '../interfaces/messages';
import type { ConversationStore } from '../managers/conversation-history-manager';

/**
 * The one record a failed provider call leaves in the conversation: an assistant message flagged as
 * a provider error, announced like every other append. The sentence is the host's own words; the
 * failure's representation is the thrown value, carried by the caller.
 */
export function commitProviderFailure(input: {
  store: ConversationStore;
  context: { onExecutionEvent?: TExecutionEventCallback };
  executionId: string;
  conversationId: string | undefined;
  content: string;
  /** The identity a provider attested for the message; the store mints one otherwise. */
  messageId?: string;
  /** The identity fields the message and its announcement share. */
  event: TExecutionEventData;
  /** Carried on the message only, beside what the announcement states. */
  messageOnly?: TUniversalMessageMetadata;
}): void {
  const { store, context, executionId, conversationId, content, messageId } = input;
  const metadata = { ...input.event, ...input.messageOnly, providerError: true };
  if (messageId === undefined) store.addAssistantMessage(content, [], metadata);
  else
    store.addMessage({
      id: messageId,
      role: 'assistant',
      content,
      timestamp: new Date(),
      state: 'complete',
      metadata,
    });
  announceAppend(store, context, executionId, conversationId, {
    ...input.event,
    providerError: true,
  });
}
