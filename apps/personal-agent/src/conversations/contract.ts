/** The conversations' routes: the chats the person started beside another. */
import { answers, get, post, takes } from '../base/contract/route.js';

export interface ISideChatView {
  /** The side chat's session id. */
  readonly id: string;
  readonly parentId?: string;
  readonly title: string;
  readonly createdAt: string;
}

export interface INewSideChat {
  readonly id: string;
  readonly parentId?: string;
  readonly title?: string;
}

export const CONVERSATION_ROUTES = {
  list: get('side-chats', answers<{ readonly sideChats: readonly ISideChatView[] }>()),
  add: post('side-chats', answers<{ readonly sideChat: ISideChatView }>(), takes<INewSideChat>()),
  remove: post('side-chats/:chatId/remove', answers<{ readonly removed: string }>()),
};
