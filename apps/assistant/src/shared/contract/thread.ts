import type { IBrowserCapture } from '@robota-sdk/agent-platform-robota/contract';

import type { IActionView } from './actions';
import type { IEntryView } from './agenda';
import type { TErrorCode } from './errors';
import type { IMemoryView } from './memory';
import type { IMcpApprovalView } from './mcp-approval';
import type { IProfile } from './profile';

/** Why an item stands in the conversation. `notice`: the app's own words, such as a receipt or a failure. */
export type TCause = 'said' | 'answer' | 'first' | 'reminder' | 'look' | 'briefing' | 'notice';

export type TCard =
  | {
      kind: 'entry';
      entry: IEntryView;
      /** The card is a reminder that was just told: `answers` are the buttons it still has. */
      occurrence?: string;
      answers?: ('done' | 'hour' | 'tomorrow')[];
    }
  | { kind: 'action'; action: IActionView }
  | { kind: 'mcp'; approval: IMcpApprovalView }
  /** Offers to turn notifications on. */
  | { kind: 'push' }
  /** Reference a person's message by position only. No personal values or screenshots on the card. */
  | { kind: 'reading'; focus: 'daily' | 'love'; datePos?: number };

export interface INamedMemory {
  id: string;
  text: string;
}

export interface IItem {
  /** The order of saying. */
  pos: number;
  id: string;
  /** `gone`: removed; the page drops it. */
  who: 'person' | 'assistant' | 'gone';
  cause: TCause;
  text: string;
  at: string;
  turn?: string;
  /** Memories the answer rests on, and those made in this turn. */
  used?: INamedMemory[];
  noted?: INamedMemory[];
  sources?: { title: string; url: string }[];
  cards?: TCard[];
  /** The answer reached its longest length. */
  cut?: true;
  /** It promises something the agenda does not hold. */
  notOnAgenda?: true;
  /** It sounds as if something was saved, changed or removed, and nothing was. The page says so beside it. */
  unchanged?: true;
  /** It should have reached the person by mail, and did not: a limit of the day, or a mail that was refused. */
  undelivered?: true;
}

/** A short excerpt and the position of its original message. */
export interface IThreadMatch {
  pos: number;
  who: 'person' | 'assistant';
  text: string;
  at: string;
}

export type TDoing = 'thinking' | 'recalling' | 'searching' | 'reading' | 'noting' | 'planning';

/** The message being answered now. */
export interface ITurnView {
  id: string;
  /** `waiting`: nothing can be answered for now; it goes on by itself. */
  state: 'waiting' | 'working' | 'failed';
  doing?: TDoing;
  /** What is being looked up. */
  query?: string;
  reason?: TErrorCode;
}

export interface IBrowserFrame {
  action: 'open' | 'follow' | 'scroll' | 'search' | 'click';
  clicked?: { x: number; y: number };
  url?: string;
  site: string;
  title: string;
  capture: IBrowserCapture;
}

/** A transient projection of the person's run. Never part of a message, export or browser storage. */
export interface IBrowserPreview {
  person: string;
  turn: string;
  expiresAt: number;
  frames: IBrowserFrame[];
}

export interface IChanges {
  /** Remaining lifetime at the server snapshot. Browser and server clocks can disagree. */
  browser?: (Omit<IBrowserPreview, 'expiresAt'> & { remainingMs: number })[];
  /** The order of change: ask for what came after it. */
  rev: number;
  items: IItem[];
  turn?: ITurnView;
  /** The line under the input box. */
  next?: { title: string; at: string };
  /** How many more messages the person may send today. */
  messagesLeft: number;
  /** Change numbers of the lists; the page reads a list again when its number moved. */
  lists: { agenda: number; memory: number; profile: number };
}

export interface IStart extends IChanges {
  temporarySearch?: boolean;
  /** Changes with the person; unsent words on this browser belong to it. */
  person: string;
  profile: IProfile;
  entries: IEntryView[];
  memories: IMemoryView[];
  /** The service's public key for notifications. */
  pushKey: string;
  /** Older items exist. */
  more: boolean;
}

export interface ISayInput {
  /**
   * Made by the page: the same id again is the same message. One that begins with `letter-` was composed by
   * the page from a letter, so an address in it does not count as given by the person themself.
   */
  id: string;
  text: string;
  /** When it was written. */
  at: string;
}
