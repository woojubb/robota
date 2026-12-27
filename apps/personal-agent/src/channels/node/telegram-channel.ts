import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { RefusedError } from '../../base/kernel/refused.js';
import { TEXT_LIMIT, UPDATE_LIFETIME } from './telegram-api.js';
import type { IHeldLock, IStateFiles } from '../../base/host/host.js';
import type { IChannelBinding } from '../hub.js';
import type { IChannelHandler } from '../port.js';
import type { ITelegramBroker } from './telegram-broker.js';

interface IOptions {
  readonly owner: number;
  readonly notifications: boolean;
  readonly files: IStateFiles;
  readonly broker: ITelegramBroker;
  readonly notice: (text: string) => Promise<void>;
  readonly seconds?: () => number;
  readonly wait?: (seconds: number, signal: AbortSignal) => Promise<void>;
}

const UNCERTAIN =
  'A direct message or reply was interrupted. Check your chats and Feed before repeating a request. The agent will not repeat it automatically.';
const CONFLICT = 'Use a dedicated bot without a webhook or another poller.';
const INVALID =
  'Invalid or reassigned bot checkpoint. Check the owner and restore the original private state.';
const checkpoint = z.strictObject({
  owner: z.int().positive(),
  offset: z.int().positive(),
  at: z.int().positive(),
  pending: z.boolean(),
});
type TCheckpoint = z.infer<typeof checkpoint>;

function restore(files: IStateFiles, name: string, owner: number): TCheckpoint | undefined {
  const entry = files.inspect(name);
  if (entry === undefined) return undefined;
  if (entry.kind !== 'file' || !entry.ownerOnly) throw new Error(INVALID);
  try {
    const value = checkpoint.parse(JSON.parse(files.read(name, 1024) ?? ''));
    if (value.owner !== owner) throw new Error(INVALID);
    return value;
  } catch {
    throw new Error(INVALID);
  }
}

/** One outstanding update. A crash may lose a reply but cannot repeat the owner's action. */
export function privateBotChannel(options: IOptions): IChannelBinding {
  const { broker, owner, notice, files } = options;
  const id = String(owner);
  const clock = options.seconds ?? (() => Math.floor(Date.now() / 1000));
  const wait = options.wait ?? ((s, signal) => delay(s * 1000, undefined, { signal }));
  const stopping = new AbortController();
  const { signal } = stopping;
  let lock: IHeldLock | undefined;
  let receiving: Promise<void> | undefined;
  let sending = Promise.resolve();

  async function send(text: string): Promise<void> {
    signal.throwIfAborted();
    let result = await broker.request({ action: 'send', text });
    // A flood-control response is an explicit refusal. A timeout could mean delivery.
    if (result.kind === 'retry' && result.seconds <= 30) {
      await wait(result.seconds, signal);
      result = await broker.request({ action: 'send', text });
    }
    if (result.kind !== 'sent') throw new Error('Direct message delivery is unconfirmed.');
  }

  function deliver(text: string): Promise<void> {
    const sent = sending.then(() => send(text));
    sending = sent.catch(() => undefined);
    return sent;
  }

  async function poll(
    handler: IChannelHandler,
    name: string,
    previous?: TCheckpoint,
  ): Promise<void> {
    let offset = previous?.offset;
    let at = previous?.at ?? 0;
    let backoff = 1;
    while (!signal.aborted) {
      // Updates expire after a day. A quiet bot can later receive a lower, randomized ID.
      if (clock() - at > UPDATE_LIFETIME + 60) offset = undefined;
      const update = await broker.request({
        action: 'poll',
        ...(offset !== undefined && { offset }),
      });
      if (signal.aborted) return;
      if (update.kind === 'unavailable' || update.kind === 'retry') {
        const pause = update.kind === 'retry' ? update.seconds : backoff;
        if (pause > UPDATE_LIFETIME) throw new Error('Bot polling paused');
        await wait(pause, signal);
        backoff = Math.min(60, backoff * 2);
        continue;
      }
      backoff = 1;
      if (update.kind === 'idle') continue;
      if (update.kind !== 'update') throw new Error('Bot polling stopped');
      if (offset !== undefined && update.id < offset) continue;
      offset = update.id + 1;
      at = clock();
      if (update.text === undefined) continue;
      // Flush before submitting, then confirm by including the offset in the next poll.
      const claim = { owner, offset, at };
      files.write(name, JSON.stringify({ ...claim, pending: true }));
      let uncertain = false;
      try {
        if (update.text === '/start') {
          await deliver(
            'Connected. Send your request here. Review and approve actions in the web Feed.',
          );
        } else {
          const outcome = await handler.onMessage({
            conversationId: id,
            senderId: id,
            text: update.text,
          });
          uncertain = outcome === 'uncertain';
        }
      } catch {
        uncertain = true;
      }
      if (uncertain) await notice(UNCERTAIN);
      files.write(name, JSON.stringify({ ...claim, pending: false }));
    }
  }

  async function stop(): Promise<void> {
    stopping.abort();
    try {
      await broker.close();
      await Promise.allSettled([receiving, sending]);
    } finally {
      lock?.release();
      lock = undefined;
    }
  }

  return {
    ownerSenderIds: [id],
    approvalConversationId: id,
    ...(options.notifications && { notifyConversationId: id }),
    adapter: {
      id: 'telegram',
      capabilities: { actions: false, attachments: false, voice: false, maxTextLength: TEXT_LIMIT },
      async start(handler) {
        try {
          const bot = await broker.request({ action: 'identify' });
          if (bot.kind === 'conflict') throw new Error(CONFLICT);
          if (bot.kind !== 'bot')
            throw new Error('Cannot verify the bot. Check the private token file and connection.');
          const name = `telegram-${bot.id}.json`;
          lock = files.tryLock(name, (reason) => new RefusedError(reason));
          if (!lock) throw new Error('This bot is already connected.');
          const previous = restore(files, name, owner);
          if (previous?.pending) {
            await notice(UNCERTAIN);
            files.write(name, JSON.stringify({ ...previous, pending: false }));
          }
          receiving = poll(handler, name, previous).catch(async () => {
            if (signal.aborted) return;
            stopping.abort();
            await broker.close();
            await notice(
              `Direct messages stopped. Check the private state and restart. ${CONFLICT}`,
            );
          });
          // A failed Feed write must not turn a stopped poller into an unhandled rejection.
          void receiving.catch(() => undefined);
        } catch (error) {
          await stop();
          throw error;
        }
      },
      stop,
      async send(conversationId, text) {
        if (conversationId !== id) throw new Error('Only the owner may receive messages.');
        await deliver(text);
      },
    },
  };
}
