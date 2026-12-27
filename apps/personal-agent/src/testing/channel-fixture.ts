/**
 * An in-memory channel: what a messenger adapter does, without a messenger. Tests and contract checks
 * drive it as a platform would, and read what the agent sent back.
 */
import type {
  IChannelAdapter,
  IChannelApprovalRequest,
  IChannelCapabilities,
  IChannelHandler,
} from '../channels/port.js';

export interface IFixtureChannel extends IChannelAdapter {
  /** Deliver a message as the platform would. */
  deliver(conversationId: string, senderId: string, text: string): Promise<void>;
  /** Press an approval's action as the platform would. */
  press(approvalId: string, approve: boolean, senderId: string): Promise<void>;
  readonly sent: readonly { readonly conversationId: string; readonly text: string }[];
  readonly approvalRequests: readonly IChannelApprovalRequest[];
  /** The first approval the agent asks for here, once it has. */
  readonly approvalRequested: Promise<IChannelApprovalRequest>;
}

export function createFixtureChannel(
  options: { readonly id?: string; readonly capabilities?: Partial<IChannelCapabilities> } = {},
): IFixtureChannel {
  const capabilities: IChannelCapabilities = {
    actions: true,
    attachments: false,
    voice: false,
    ...options.capabilities,
  };
  const sent: { conversationId: string; text: string }[] = [];
  const approvalRequests: IChannelApprovalRequest[] = [];
  let announce!: (request: IChannelApprovalRequest) => void;
  const approvalRequested = new Promise<IChannelApprovalRequest>((resolve) => {
    announce = resolve;
  });
  let handler: IChannelHandler | undefined;
  const running = (): IChannelHandler => {
    if (handler === undefined) throw new Error('The channel is not started');
    return handler;
  };
  const channel: IFixtureChannel = {
    id: options.id ?? 'fixture',
    capabilities,
    sent,
    approvalRequests,
    approvalRequested,
    start: async (next) => {
      handler = next;
    },
    stop: async () => {
      handler = undefined;
    },
    send: async (conversationId, text) => {
      sent.push({ conversationId, text });
    },
    deliver: async (conversationId, senderId, text) => {
      await running().onMessage({ conversationId, senderId, text });
    },
    press: (approvalId, approve, senderId) =>
      running().onApprovalAnswer({ approvalId, approve, senderId }),
  };
  if (capabilities.actions) {
    return {
      ...channel,
      requestApproval: async (request) => {
        approvalRequests.push(request);
        announce(request);
      },
    };
  }
  return channel;
}
