/**
 * Which chats are side chats, and the chat each was started beside. The conversations themselves are
 * ordinary sessions; this record only lets the menu list side chats apart and reopen them.
 */
import { containsSensitiveMemoryContent } from '@robota-sdk/agent-framework';

import { RefusedError } from '../base/kernel/refused.js';

import type { IStateFiles } from '../base/host/host.js';

export interface ISideChat {
  /** The side chat's session id. */
  readonly id: string;
  /** The chat it was started beside, when there was one. */
  readonly parentId?: string;
  readonly title: string;
  readonly createdAt: string;
}

export interface ISideChatBook {
  list(): readonly ISideChat[];
  add(input: {
    readonly id: string;
    readonly parentId?: string;
    readonly title: string;
  }): ISideChat;
  remove(id: string): boolean;
  /**
   * Replace text in the titles the person was shown for their side chats; `redactFor` gives the
   * replacement for one chat's title, or nothing to leave it. Returns the ids whose title changed.
   */
  redactTitles(
    redactFor: (id: string) => ((value: string) => string) | undefined,
  ): readonly string[];
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;
const TITLE_LENGTH = 80;
const UNTITLED = 'Side chat';

export class SideChatRefusedError extends RefusedError {
  constructor(reason: string) {
    super(reason);
    this.name = 'SideChatRefusedError';
  }
}

/** A one-line title; a question that carries a secret is not kept as a title. */
function title(text: string): string {
  const line = text.replace(/\s+/gu, ' ').trim();
  if (line === '' || containsSensitiveMemoryContent(line)) return UNTITLED;
  return line.length <= TITLE_LENGTH ? line : `${line.slice(0, TITLE_LENGTH - 1)}…`;
}

const FILE = 'side-chats.json';

/** Side chats in one owner-only `side-chats.json`, newest first, rewritten atomically. */
export function createSideChatBook(
  files: IStateFiles,
  now: () => Date = () => new Date(),
): ISideChatBook {
  const read = (): ISideChat[] => {
    const text = files.read(FILE);
    return text === undefined ? [] : (JSON.parse(text) as ISideChat[]);
  };
  const write = (chats: readonly ISideChat[]): void => {
    files.write(FILE, `${JSON.stringify(chats, null, 2)}\n`);
  };
  return {
    list: () => read(),
    add: (input) => {
      for (const id of [input.id, input.parentId]) {
        if (id !== undefined && !SESSION_ID.test(id))
          throw new SideChatRefusedError(`Invalid session id: ${id}`);
      }
      const chats = read();
      const known = chats.find((chat) => chat.id === input.id);
      if (known !== undefined) return known;
      const chat: ISideChat = {
        id: input.id,
        ...(input.parentId !== undefined && { parentId: input.parentId }),
        title: title(input.title),
        createdAt: now().toISOString(),
      };
      write([chat, ...chats]);
      return chat;
    },
    remove: (id) => {
      const chats = read();
      const rest = chats.filter((chat) => chat.id !== id);
      if (rest.length === chats.length) return false;
      write(rest);
      return true;
    },
    redactTitles: (redactFor) => {
      const changed: string[] = [];
      const chats = read().map((chat) => {
        const redact = redactFor(chat.id);
        const next = redact === undefined ? chat.title : redact(chat.title);
        if (next === chat.title) return chat;
        changed.push(chat.id);
        return { ...chat, title: next };
      });
      if (changed.length > 0) write(chats);
      return changed;
    },
  };
}
