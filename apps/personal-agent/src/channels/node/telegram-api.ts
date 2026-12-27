import { postWithEgressPolicy } from '@robota-sdk/agent-core/node';
import { z } from 'zod';
import type { IEgressDeps } from '@robota-sdk/agent-core/node';

export const TEXT_LIMIT = 4096;
export const UPDATE_LIFETIME = 24 * 60 * 60;
export type TBotRequest =
  { action: 'identify' } | { action: 'poll'; offset?: number } | { action: 'send'; text: string };
type TFailure =
  { kind: 'retry'; seconds: number } | { kind: 'unavailable' | 'refused' | 'conflict' };
export type TBotResponse =
  | { kind: 'bot'; id: number }
  | { kind: 'idle' | 'sent' }
  | { kind: 'update'; id: number; text?: string }
  | TFailure;
export type TBotCall = (request: TBotRequest) => Promise<TBotResponse>;

const direct = z.object({
  date: z.int().positive(),
  message_id: z.int().positive(),
  text: z.string(),
  from: z.object({ id: z.int().positive(), is_bot: z.literal(false) }),
  chat: z.object({ id: z.int().positive(), type: z.literal('private') }),
  forward_origin: z.undefined().optional(),
  forward_date: z.undefined().optional(),
  forward_from: z.undefined().optional(),
  forward_from_chat: z.undefined().optional(),
  is_automatic_forward: z.undefined().optional(),
  sender_chat: z.undefined().optional(),
  via_bot: z.undefined().optional(),
  business_connection_id: z.undefined().optional(),
  edit_date: z.undefined().optional(),
});
const updates = z
  .array(z.object({ update_id: z.int().positive(), message: z.unknown().optional() }))
  .max(1);
const unavailable = { kind: 'unavailable' } as const;
const refused = { kind: 'refused' } as const;
const conflict = { kind: 'conflict' } as const;
const fits = (text: string) => text.trim() !== '' && Array.from(text).length <= TEXT_LIMIT;

/** Only the broker sees the token, the HTTP transaction and unfiltered updates. */
export function createTelegramApi(
  token: string,
  owner: number,
  network: IEgressDeps = {},
  seconds: () => number = () => Math.floor(Date.now() / 1000),
): TBotCall {
  async function post(
    method: 'getMe' | 'getWebhookInfo' | 'getUpdates' | 'sendMessage',
    body: object = {},
  ): Promise<TFailure | { kind: 'ok'; result: unknown }> {
    try {
      const response = await postWithEgressPolicy(
        `https://api.telegram.org/bot${token}/${method}`,
        {
          body: JSON.stringify(body),
          headers: { 'content-type': 'application/json' },
          timeoutMs: method === 'getUpdates' ? 35_000 : 10_000,
          maxResponseBytes: 512 * 1024,
        },
        {},
        network,
      );
      if (!response.ok) return unavailable;
      if (response.status === 409) return conflict;
      if ([400, 401, 403, 404].includes(response.status)) return refused;
      const data = z
        .object({
          ok: z.boolean(),
          result: z.unknown().optional(),
          parameters: z.object({ retry_after: z.int().positive() }).optional(),
        })
        .parse(JSON.parse(new TextDecoder().decode(response.body)));
      if (response.status === 429 && !data.ok && data.parameters !== undefined) {
        return { kind: 'retry', seconds: data.parameters.retry_after };
      }
      return response.status === 200 && data.ok ? { kind: 'ok', result: data.result } : unavailable;
    } catch {
      // The shared egress error and even the successful response URL can contain the token.
      return unavailable;
    }
  }
  return async (request) => {
    if (request.action === 'identify') {
      const me = await post('getMe');
      if (me.kind !== 'ok') return me;
      const bot = z
        .object({ id: z.int().positive(), is_bot: z.literal(true) })
        .safeParse(me.result);
      if (!bot.success || bot.data.id === owner) return refused;
      const hook = await post('getWebhookInfo');
      if (hook.kind !== 'ok') return hook;
      if (!z.object({ url: z.literal('') }).safeParse(hook.result).success) return conflict;
      return { kind: 'bot', id: bot.data.id };
    }
    if (request.action === 'send') {
      if (!fits(request.text) || request.text.includes(token)) return refused;
      const reply = await post('sendMessage', {
        chat_id: owner,
        text: request.text,
        link_preview_options: { is_disabled: true },
      });
      if (reply.kind !== 'ok') return reply;
      const delivered = z.object({
        message_id: z.int().positive(),
        chat: z.object({ id: z.literal(owner), type: z.literal('private') }),
      });
      return delivered.safeParse(reply.result).success ? { kind: 'sent' } : unavailable;
    }
    const response = await post('getUpdates', {
      offset: request.offset,
      timeout: 25,
      limit: 1,
      allowed_updates: ['message'],
    });
    if (response.kind !== 'ok') return response;
    const parsed = updates.safeParse(response.result);
    if (!parsed.success) return unavailable;
    const update = parsed.data[0];
    if (update === undefined) return { kind: 'idle' };
    const message = direct.safeParse(update.message);
    const skipped = { kind: 'update', id: update.update_id } as const;
    if (!message.success) return skipped;
    const { from, chat, text, date } = message.data;
    const age = seconds() - date;
    if (
      from.id !== owner ||
      chat.id !== owner ||
      !fits(text) ||
      text.includes(token) ||
      age < -60 ||
      age >= UPDATE_LIFETIME
    )
      return skipped;
    return { ...skipped, text };
  };
}
