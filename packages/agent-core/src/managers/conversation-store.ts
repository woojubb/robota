/**
 * ConversationStore — streaming state management and API format conversion.
 *
 * In-memory history classes live in ./conversation-store-history.ts.
 */

import { SimpleConversationHistory } from './conversation-store-history';
import { isAssistantMessage, isToolMessage } from '../interfaces/messages';
import { randomId } from '../utils/random-id.js';

import type {
  TUniversalMessageMetadata,
  IToolCall,
  TUniversalMessagePart,
  IAssistantMessage,
  TMessageState,
} from '../interfaces/messages';

/** API message format for provider consumption */
export interface IProviderApiMessage {
  role: string;
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

/** State of an in-progress assistant response being streamed */
interface IStreamingState {
  id: string;
  content: string;
  toolCalls: IToolCall[];
}

/**
 * Conversation store with duplicate prevention and API format conversion.
 * @public
 */
export class ConversationStore extends SimpleConversationHistory {
  private pendingAssistant: IStreamingState | null = null;

  // `maxMessages` defaults to 0 = unbounded (append-only). History records everything; context size
  // is managed by size-based compaction, never by count-based truncation. A positive value is an
  // explicit opt-in for a bounded buffer only.
  constructor(maxMessages: number = 0) {
    super({ maxMessages });
  }

  addToolMessage(
    content: string,
    toolCallId: string,
    toolName?: string,
    metadata?: TUniversalMessageMetadata,
    parts?: TUniversalMessagePart[],
  ): void {
    this.addToolMessageWithId(content, toolCallId, toolName || 'unknown', metadata, parts);
  }

  private ensurePending(): IStreamingState {
    this.pendingAssistant ??= { id: randomId(), content: '', toolCalls: [] };
    return this.pendingAssistant;
  }

  /** Start a response even when the provider emits no deltas. */
  beginAssistant(): void {
    this.ensurePending();
  }

  appendStreaming(delta: string): void {
    this.ensurePending().content += delta;
  }

  appendToolCall(toolCall: IToolCall): void {
    const pending = this.ensurePending();
    if (!pending.toolCalls.some((tc) => tc.id === toolCall.id)) {
      pending.toolCalls.push(toolCall);
    }
  }

  /**
   * Commit pending assistant response to history.
   * Precondition: beginAssistant() must have been called before the provider call.
   * History is append-only — this always adds a message.
   */
  commitAssistant(state: TMessageState, metadata?: TUniversalMessageMetadata): void {
    if (!this.pendingAssistant) return; // No pending state — error paths use addAssistantMessage directly
    const pending = this.pendingAssistant;
    const hasToolCalls = pending.toolCalls.length > 0;
    // History records everything — text is always preserved.
    // Context savings is compaction's responsibility, not history's.
    const content = pending.content;
    const message: IAssistantMessage = {
      id: pending.id,
      role: 'assistant',
      content,
      state,
      timestamp: new Date(),
      ...(hasToolCalls && { toolCalls: pending.toolCalls }),
      ...(metadata && { metadata }),
    };
    this.addMessage(message);
    this.pendingAssistant = null;
  }

  /** Discard pending assistant response without saving */
  discardPending(): void {
    this.pendingAssistant = null;
  }

  /** Returns true if there is accumulated pending assistant state (streaming or tool calls) */
  hasPendingAssistant(): boolean {
    return this.pendingAssistant !== null;
  }

  /** Get pending assistant content (empty string if no content streamed yet) */
  getPendingContent(): string {
    return this.pendingAssistant?.content ?? '';
  }

  getMessagesForAPI(): IProviderApiMessage[] {
    return this.getMessages().map((msg) => {
      const apiMsg: IProviderApiMessage = { role: msg.role, content: msg.content };
      // Annotate interrupted assistant messages for model awareness
      if (isAssistantMessage(msg) && msg.state === 'interrupted') {
        apiMsg.content = (apiMsg.content || '') + '\n\n[This response was interrupted by the user]';
      }
      if (isAssistantMessage(msg) && msg.toolCalls) {
        apiMsg.tool_calls = msg.toolCalls;
      }
      if (isToolMessage(msg)) {
        apiMsg.tool_call_id = msg.toolCallId;
      }
      return apiMsg;
    });
  }
}
