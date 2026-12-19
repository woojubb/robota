/** The conversations' routes: the chats the person started beside another. */
import { optionalText, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';

import type { THandlers } from '../base/contract/route.js';
import type { CONVERSATION_ROUTES } from './contract.js';
import type { ISideChatBook } from './side-chats.js';

export function createConversationRoutes(
  sideChats: ISideChatBook,
): THandlers<typeof CONVERSATION_ROUTES> {
  return {
    list: { run: async () => ({ sideChats: sideChats.list() }) },
    add: {
      input(raw) {
        const body = record(raw);
        const parentId = body.parentId === undefined ? undefined : text(body, 'parentId');
        return {
          id: text(body, 'id'),
          ...(parentId !== undefined && { parentId }),
          title: optionalText(body, 'title'),
        };
      },
      run: async ({ input }) => ({
        sideChat: sideChats.add({ ...input, title: input.title ?? '' }),
      }),
    },
    remove: {
      async run({ params }) {
        if (!sideChats.remove(params.chatId)) throw new RefusedError('no such side chat', 404);
        return { removed: params.chatId };
      },
    },
  };
}
