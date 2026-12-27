/**
 * The channel hub: every adapter plugs in here, and the hub keeps the rules no adapter can change.
 *
 * Only the owner speaks to the agent through a channel: each channel is bound to the sender ids the
 * owner verified on it, and a message from anyone else gets no turn and no reply. A turn runs through
 * a port the host supplies once its agent runs, so the hub never chooses a session or a model; until
 * then the hub only sends, and the owner is told the agent cannot answer yet. Approvals go out as
 * structured actions where the platform has them, and as a plain notice pointing to the feed where it
 * does not; an answer counts only as a structured action from the owner.
 */
import type {
  IChannelAdapter,
  IChannelApprovalAnswer,
  IChannelApprovalRequest,
  IChannelMessage,
  TChannelOutcome,
} from './port.js';

/** Only an uninterrupted turn may share its reply. */
export type TChannelTurn = (
  key: { readonly channel: string; readonly conversationId: string },
  text: string,
) => Promise<string | { readonly interrupted: true }>;

/** Answers an approval waiting in the feed. */
export type TChannelApprovalAnswer = (approvalId: string, approve: boolean) => Promise<void>;

export interface IChannelBinding {
  readonly adapter: IChannelAdapter;
  /** The owner's sender ids on this platform, verified when the channel was connected. */
  readonly ownerSenderIds: readonly string[];
  /** A destination for approvals only. If absent, approvals follow notices. */
  readonly approvalConversationId?: string;
  /** Set only when the person wants reports and questions pushed to this conversation. */
  readonly notifyConversationId?: string;
}

/** What the owner's messages become once the agent runs: turns, which the owner's Stop can end. */
export interface IChannelReceiver {
  readonly runTurn: TChannelTurn;
  /** End the turns in progress; their conversations stay open. */
  interrupt(): void;
}

export interface IChannelHubOptions {
  readonly answerApproval: TChannelApprovalAnswer;
  /** Called when a message from someone other than the owner is dropped; for the host's log. */
  readonly onRefused?: (channel: string, senderId: string) => void;
}

export interface IChannelHub {
  connect(binding: IChannelBinding): Promise<void>;
  disconnect(channelId: string): Promise<void>;
  /** Tell the owner on every connected channel that an approval waits, with actions where possible. */
  announceApproval(request: Omit<IChannelApprovalRequest, 'conversationId'>): Promise<void>;
  /** A reply-only channel cannot deliver a push, or count it towards the daily limit. */
  canNotify(): boolean;
  /** Tell the owner something on every channel with a notice destination. */
  notify(text: string): Promise<void>;
  /**
   * From now on the owner's messages become turns of the receiver. Connected once, when the agent starts
   * running; a message that came before was told the agent could not answer.
   */
  receive(receiver: IChannelReceiver): void;
  /** End the turns the owner's messages started; before the agent runs there are none. */
  interrupt(): void;
  channels(): readonly {
    readonly id: string;
    readonly capabilities: IChannelAdapter['capabilities'];
  }[];
}

/** Split text so each part fits the platform's limit, at line or word boundaries where possible. */
export function splitForChannel(text: string, limit: number | undefined): string[] {
  if (limit === undefined || text.length <= limit) return text.trim() === '' ? [] : [text];
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid channel text limit');
  const characters = Array.from(text);
  const parts: string[] = [];
  let from = 0;
  while (from < characters.length) {
    let to = Math.min(from + limit, characters.length);
    if (to < characters.length) {
      const window = characters.slice(from, to);
      const cut = Math.max(window.lastIndexOf('\n'), window.lastIndexOf(' '));
      if (cut > limit / 2) to = from + cut;
    }
    const part = characters.slice(from, to).join('').trimEnd();
    if (part !== '') parts.push(part);
    from = to;
    while (from < characters.length && characters[from]?.trim() === '') from++;
  }
  return parts;
}

const NOT_ANSWERED = 'Your agent could not answer that just now. Try again, or use the web UI.';

export function createChannelHub(options: IChannelHubOptions): IChannelHub {
  const bindings = new Map<string, IChannelBinding>();
  let receiver: IChannelReceiver | undefined;

  const isOwner = (binding: IChannelBinding, senderId: string): boolean =>
    binding.ownerSenderIds.includes(senderId);

  const send = async (
    binding: IChannelBinding,
    conversationId: string,
    text: string,
  ): Promise<void> => {
    for (const part of splitForChannel(text, binding.adapter.capabilities.maxTextLength)) {
      await binding.adapter.send(conversationId, part);
    }
  };

  const handlerFor = (binding: IChannelBinding) => ({
    async onMessage(message: IChannelMessage): Promise<TChannelOutcome> {
      if (!isOwner(binding, message.senderId)) {
        options.onRefused?.(binding.adapter.id, message.senderId);
        return 'ignored';
      }
      // Once a turn starts, even a rejected execution can have effects. Do not send a partial
      // reply, the underlying error or advice to retry. Let the adapter flag the claim for review.
      try {
        const reply =
          receiver === undefined
            ? NOT_ANSWERED
            : await receiver.runTurn(
                { channel: binding.adapter.id, conversationId: message.conversationId },
                message.text,
              );
        if (typeof reply !== 'string') return 'uncertain';
        await send(binding, message.conversationId, reply);
        return 'answered';
      } catch {
        return 'uncertain';
      }
    },
    async onApprovalAnswer(answer: IChannelApprovalAnswer): Promise<void> {
      // Only a structured action from the owner answers an approval; anyone else's is ignored.
      if (!binding.adapter.capabilities.actions) return;
      if (!isOwner(binding, answer.senderId)) {
        options.onRefused?.(binding.adapter.id, answer.senderId);
        return;
      }
      try {
        await options.answerApproval(answer.approvalId, answer.approve);
      } catch {
        if (binding.notifyConversationId !== undefined) {
          await send(
            binding,
            binding.notifyConversationId,
            'That approval is no longer waiting.',
          ).catch(() => undefined);
        }
      }
    },
  });

  return {
    async connect(binding) {
      if (bindings.has(binding.adapter.id))
        throw new Error(`Channel ${binding.adapter.id} is already connected`);
      if (binding.ownerSenderIds.length === 0)
        throw new Error('A channel needs the owner identity it admits');
      const limit = binding.adapter.capabilities.maxTextLength;
      if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
        throw new Error(
          `Channel ${binding.adapter.id} declares a text limit that is not a positive whole number`,
        );
      }
      if (binding.adapter.capabilities.actions && binding.adapter.requestApproval === undefined) {
        throw new Error(
          `Channel ${binding.adapter.id} declares actions but cannot request an approval`,
        );
      }
      await binding.adapter.start(handlerFor(binding));
      bindings.set(binding.adapter.id, binding);
    },
    async disconnect(channelId) {
      const binding = bindings.get(channelId);
      if (binding === undefined) return;
      bindings.delete(channelId);
      await binding.adapter.stop();
    },
    async announceApproval(request) {
      for (const binding of bindings.values()) {
        const conversationId = binding.approvalConversationId ?? binding.notifyConversationId;
        if (conversationId === undefined) continue;
        if (binding.adapter.capabilities.actions && binding.adapter.requestApproval !== undefined) {
          await binding.adapter.requestApproval({ ...request, conversationId });
        } else {
          // Without actions there is no safe way to answer here: free text is never an approval.
          await send(
            binding,
            conversationId,
            'Approval needed. Approve or decline it in your Feed.',
          );
        }
      }
    },
    canNotify: () =>
      [...bindings.values()].some((binding) => binding.notifyConversationId !== undefined),
    async notify(text) {
      for (const binding of bindings.values()) {
        if (binding.notifyConversationId !== undefined)
          await send(binding, binding.notifyConversationId, text);
      }
    },
    channels() {
      return [...bindings.values()].map((binding) => ({
        id: binding.adapter.id,
        capabilities: binding.adapter.capabilities,
      }));
    },
    receive(next) {
      if (receiver !== undefined) throw new Error('The channels already reach the agent');
      receiver = next;
    },
    interrupt() {
      receiver?.interrupt();
    },
  };
}
