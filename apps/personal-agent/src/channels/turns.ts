/**
 * Conversations that arrive through a channel. Each channel conversation is one chat of its own,
 * kept among the person's chats, with the agent's tools and limits. Whatever such a chat would ask
 * the person becomes an approval in the feed, announced on their channels, and the turn waits for it.
 */
import { describeCall } from '../goals/runner.js';
import type { IActionCalls } from '../goals/runner.js';
import { UNIT_PAUSED_MESSAGE } from '../base/unit/activity.js';

import type { IChannelReceiver } from './hub.js';
import type { GoalBook } from '../goals/book.js';
import type { IExtraSessionOptions, TPersonalSession } from '../base/sessions/agent.js';
import type { IApprovalRegistry } from '../goals/approvals.js';
import type { IUnitActivity, IUnitPermit } from '../base/unit/activity.js';

type TChannelSession = Pick<
  TPersonalSession,
  'on' | 'off' | 'submit' | 'resolvePermission' | 'shutdown' | 'abort'
>;

export interface IChannelTurnsOptions {
  readonly book: GoalBook;
  readonly approvals: IApprovalRegistry;
  readonly openSession: (extra: IExtraSessionOptions) => TChannelSession;
  /** The tool that acts on a connected service, whose calls are shown by its owner. */
  readonly action: IActionCalls;
  /**
   * Each message holds a permit from its arrival until its reply, through any wait behind earlier
   * messages and any approval it parks on. While the unit is paused a message is refused, not queued.
   */
  readonly activity: IUnitActivity;
  /**
   * Whether a host manages this unit. Only then is a channel conversation held to "start new work only
   * while a message is in process": an unmanaged install is never paused, so its sessions are not gated.
   */
  readonly managed: boolean;
}

export interface IChannelTurns extends IChannelReceiver {
  stop(): Promise<void>;
}

export function createChannelTurns(options: IChannelTurnsOptions): IChannelTurns {
  const { book, approvals } = options;
  const sessions = new Map<string, TChannelSession>();
  const notices = new Set<Promise<void>>();
  /** Turns run one at a time per conversation, in the order their messages arrived. */
  const queues = new Map<string, Promise<unknown>>();
  const approvalFailures = new Set<string>();
  const track = (work: Promise<unknown>): void => {
    const done = work.then(
      () => undefined,
      () => undefined,
    );
    notices.add(done);
    void done.then(() => notices.delete(done));
  };
  let stopped = false;
  let stopping: Promise<void> | undefined;
  /** The permits of the messages in flight, by conversation. */
  const admitted = new Map<string, Set<IUnitPermit>>();

  const sessionFor = (channel: string, conversationId: string): TChannelSession => {
    const key = `${channel}\u0000${conversationId}`;
    let session = sessions.get(key);
    if (session !== undefined) return session;
    const opened = options.openSession({
      sessionName: `${channel} conversation`,
      instructions: `This conversation arrives through ${channel}. Keep replies short enough for a messenger.`,
      permissionMode: 'acceptEdits',
      keepWith: 'chats',
      // A message that was admitted runs to its end even if the unit is paused while it waits its turn.
      ...(options.managed && {
        activity: {
          enter: () => ((admitted.get(key)?.size ?? 0) > 0 ? () => undefined : undefined),
        },
      }),
    });
    const ownPrompts = new Map<string, string>();
    /** Prompts settled before their approval was posted, such as by a shutdown: never offered. */
    const settledEarly = new Set<string>();
    opened.on('permission_request', ((event: {
      id: string;
      toolName: string;
      toolArgs: Record<string, unknown>;
    }) => {
      let postedId: string | undefined;
      let registered = false;
      const donePreparing = approvals.preparing();
      track(
        (async () => {
          const detail = describeCall(options.action, event.toolName, event.toolArgs);
          if (detail === undefined) {
            opened.resolvePermission(event.id, false);
            settledEarly.delete(event.id);
            // A failed notice does not undo the refusal. A pending write must settle before shutdown.
            track(
              book.post({
                kind: 'notice',
                title: `A message on ${channel}`,
                body: 'The connector action was refused because its complete details are too long or cannot be shown safely.',
              }),
            );
            return;
          }
          const item = await book.post({
            kind: 'approval',
            title: `A message on ${channel}`,
            body: `Your agent wants to use ${event.toolName} to answer you on ${channel}.`,
            approval: { tool: event.toolName, detail, state: 'pending' },
          });
          postedId = item.id;
          ownPrompts.set(event.id, item.id);
          if (settledEarly.delete(event.id)) {
            await book.setApproval(item.id, 'expired');
            return;
          }
          approvals.register(item, {
            session: opened,
            promptId: event.id,
            recordAnswer: (approve) => book.setApproval(item.id, approve ? 'approved' : 'denied'),
          });
          registered = true;
        })()
          .catch(async () => {
            if (postedId === undefined && settledEarly.delete(event.id)) return;
            if (postedId === undefined || !registered || approvals.release(postedId) || stopped) {
              approvalFailures.add(key);
              opened.resolvePermission(event.id, false);
              settledEarly.delete(event.id);
              if (postedId !== undefined)
                await book.setApproval(postedId, 'expired').catch(() => undefined);
            }
          })
          .finally(donePreparing),
      );
    }) as never);
    // A prompt settled by anything but the person's answer can no longer be approved.
    opened.on('prompt_resolved', ((event: { id: string }) => {
      const feedId = ownPrompts.get(event.id);
      if (feedId === undefined) {
        settledEarly.add(event.id);
        return;
      }
      if (approvals.release(feedId)) track(book.setApproval(feedId, 'expired'));
    }) as never);
    sessions.set(key, opened);
    return opened;
  };

  return {
    runTurn(key, text) {
      if (stopped) return Promise.reject(new Error('Channel turns are stopping'));
      const permit = options.activity.admit();
      if (permit === undefined) {
        return Promise.reject(new Error(UNIT_PAUSED_MESSAGE));
      }
      const queueKey = `${key.channel}\u0000${key.conversationId}`;
      const release = (): void => {
        admitted.get(queueKey)?.delete(permit);
        permit.release();
      };
      admitted.set(queueKey, (admitted.get(queueKey) ?? new Set()).add(permit));
      let session: TChannelSession;
      try {
        session = sessionFor(key.channel, key.conversationId);
      } catch (error) {
        release();
        throw error;
      }
      const run = (queues.get(queueKey) ?? Promise.resolve()).then(async () => {
        if (stopped) throw new Error('Channel turns are stopping');
        try {
          const handle = await session.submit(text);
          const result = await handle.completed;
          if (result.interrupted) return { interrupted: true } as const;
          if (approvalFailures.has(queueKey))
            return 'The action was refused because its approval could not be shown or recorded.';
          return result.response.trim() === '' ? '(no reply)' : result.response.trim();
        } finally {
          approvalFailures.delete(queueKey);
        }
      });
      const turn = permit === undefined ? run : run.finally(release);
      queues.set(
        queueKey,
        turn.catch(() => undefined),
      );
      return turn;
    },
    interrupt() {
      for (const session of sessions.values()) session.abort();
    },
    stop() {
      if (stopping !== undefined) return stopping;
      stopped = true;
      const active = [...sessions.values()];
      const cancelling = active.map((session) => approvals.cancelSession(session));
      for (const session of active) session.abort();
      stopping = (async () => {
        await Promise.allSettled(cancelling);
        await Promise.allSettled(active.map((session) => session.shutdown()));
        await Promise.allSettled([...queues.values()]);
        while (notices.size > 0) await Promise.allSettled([...notices]);
        await approvals.settleFailed();
        sessions.clear();
      })();
      return stopping;
    },
  };
}
