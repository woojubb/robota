/** What the pages and the server say to each other. `docs/SPEC.md` holds the intent. */
export * from './actions';
export * from './agenda';
export * from './errors';
export * from './limits';
export * from './memory';
export * from './profile';
export * from './thread';

import type { IEntryInput, IEntryView, TReminderAnswer } from './agenda';
import type { IActionView, ILetter } from './actions';
import type { IMemoryInput, IMemoryView } from './memory';
import type { IDeviceInput, IProfile, TProfileChange } from './profile';
import type { IChanges, IItem, ISayInput, IStart } from './thread';

/**
 * Names the person a page was opened for, as `GET /start` told it, on every other request below `/api/me`
 * and on signing out and leaving. A tab outlives its session: without this, one left open would act for
 * whoever signs in next.
 */
export const PERSON_HEADER = 'x-assistant-person';

/**
 * Every route of a signed-in person, as `METHOD /path` under `/api/me`: what it takes and gives.
 * `:id` stands for one path segment. The server's table and the page's client are typed by it.
 */
export interface IRoutes {
  'GET /start': { body: undefined; query: Record<string, never>; answer: IStart };
  /** Waits up to `wait` seconds (25 at most) for something newer than `after`. `looking`: the page is visible. */
  'GET /changes': {
    body: undefined;
    query: { after: string; wait: string; looking: '0' | '1' };
    answer: IChanges;
  };
  'POST /messages': { body: ISayInput; query: Record<string, never>; answer: { rev: number } };
  'GET /thread': {
    body: undefined;
    query: { before: string };
    answer: { items: IItem[]; more: boolean };
  };
  'DELETE /turns/:id/words': {
    body: undefined;
    query: Record<string, never>;
    answer: { rev: number };
  };
  'POST /turns/:id/again': {
    body: undefined;
    query: Record<string, never>;
    answer: { rev: number };
  };
  'POST /turns/:id/stop': {
    body: undefined;
    query: Record<string, never>;
    answer: { rev: number };
  };
  'GET /agenda': {
    body: undefined;
    query: Record<string, never>;
    answer: { entries: IEntryView[] };
  };
  'POST /agenda': {
    body: IEntryInput;
    query: Record<string, never>;
    answer: { entry: IEntryView };
  };
  'PATCH /agenda/:id': {
    body: Partial<IEntryInput> & { state?: 'open' | 'done' };
    query: Record<string, never>;
    answer: { entry: IEntryView };
  };
  'DELETE /agenda/:id': {
    body: undefined;
    query: Record<string, never>;
    answer: { entry: IEntryView };
  };
  'POST /occurrences/:id': {
    body: { answer: TReminderAnswer };
    query: Record<string, never>;
    answer: { entry: IEntryView };
  };
  'GET /memories': {
    body: undefined;
    query: Record<string, never>;
    answer: { memories: IMemoryView[] };
  };
  'POST /memories': {
    body: IMemoryInput;
    query: Record<string, never>;
    answer: { memory: IMemoryView };
  };
  'PUT /memories/:id': {
    body: { text: string };
    query: Record<string, never>;
    answer: { memory: IMemoryView };
  };
  /** The messages that deleting it with its words would remove. */
  'GET /memories/:id/words': {
    body: undefined;
    query: Record<string, never>;
    answer: { items: IItem[] };
  };
  'DELETE /memories/:id': {
    body: undefined;
    query: { words: '0' | '1' };
    answer: { removed: number };
  };
  /** All of them; `confirm` is the word the page asks the person to type. */
  'DELETE /memories': {
    body: { confirm: true };
    query: Record<string, never>;
    answer: { removed: number };
  };
  'POST /actions/:id': {
    body: { approve: true; letter?: ILetter } | { approve: false };
    query: Record<string, never>;
    answer: { action: IActionView };
  };
  'GET /profile': {
    body: undefined;
    query: Record<string, never>;
    answer: { profile: IProfile };
  };
  'PATCH /profile': {
    body: TProfileChange;
    query: Record<string, never>;
    answer: { profile: IProfile };
  };
  'PUT /devices': { body: IDeviceInput; query: Record<string, never>; answer: { devices: number } };
  'DELETE /devices': {
    body: { endpoint: string };
    query: Record<string, never>;
    answer: { devices: number };
  };
  /** A notification with this item was displayed, or the item was seen on a visible page. */
  'POST /shown': {
    body: { pos: number };
    query: Record<string, never>;
    answer: Record<string, never>;
  };
  'GET /export': { body: undefined; query: Record<string, never>; answer: unknown };
}
export type TRouteName = keyof IRoutes;

/** The routes before there is a person: signing in, leaving, the stop links of mails. */
export interface ISessionView {
  signedIn: boolean;
  signUp: boolean;
}
