/** What the pages and the server say to each other. `docs/SPEC.md` holds the intent. */
export * from './actions';
export * from './agenda';
export * from './connections';
export * from './companions';
export * from './errors';
export * from './limits';
export * from './memory';
export * from './mcp-approval';
export * from './profile';
export * from './thread';

import { answers, del, get, patch, post, put, takes } from '@robota-sdk/service-kit/contract';

import type { TRemoteAnswer, TRemoteRequest } from '../remote-browser';
import type { IRoute } from '@robota-sdk/service-kit/contract';
import type { IEntryInput, IEntryView, TReminderAnswer } from './agenda';
import type { IActionView, ILetter } from './actions';
import type { IConnectionView } from './connections';
import type {
  ICompanionJob,
  ICompanionPairCode,
  ICompanionServiceView,
  ICompanionTool,
  ICompanionView,
} from './companions';
import type { IMemoryInput, IMemoryView } from './memory';
import type { IMcpApprovalView } from './mcp-approval';
import type { IDeviceInput, IProfile, TProfileChange } from './profile';
import type { IChanges, IItem, ISayInput, IStart, IThreadMatch } from './thread';

/**
 * Names the person a page was opened for, as `GET /start` told it, on every other request below `/api/me`
 * and on signing out and leaving. A tab outlives its session: without this, one left open would act for
 * whoever signs in next.
 */
export const PERSON_HEADER = 'x-assistant-person';

export const TEMPORARY_SEARCH_TERMS = '2026-12-28' as const;
export interface ITemporaryResult {
  title: string;
  url: string;
  description: string;
}

/** Every signed-in route below `/api/me`, named by its method and path. */
export const ROUTES = {
  'GET /start': get('/start', answers<IStart>()),
  /** Waits for something newer than `after`; `looking` says whether the page is visible. */
  'GET /changes': get(
    '/changes',
    answers<IChanges>(),
    takes<{ after: string; wait: string; looking: '0' | '1' }>(),
  ),
  'POST /messages': post('/messages', answers<{ rev: number }>(), takes<ISayInput>()),
  'POST /remote-browser': post('/remote-browser', answers<TRemoteAnswer>(), takes<TRemoteRequest>()),
  'POST /temporary-search': post(
    '/temporary-search',
    answers<{ results: ITemporaryResult[] }>(),
    takes<{ query: string; terms: typeof TEMPORARY_SEARCH_TERMS }>(),
  ),
  'POST /thread/search': post(
    '/thread/search',
    answers<{ matches: IThreadMatch[] }>(),
    takes<{ text: string }>(),
  ),
  'GET /thread': get(
    '/thread',
    answers<{ items: IItem[]; more: boolean }>(),
    takes<{ before: string }>(),
  ),
  'DELETE /turns/:id/words': del('/turns/:id/words', answers<{ rev: number }>()),
  'POST /turns/:id/again': post('/turns/:id/again', answers<{ rev: number }>()),
  'POST /turns/:id/stop': post('/turns/:id/stop', answers<{ rev: number }>()),
  'GET /agenda': get('/agenda', answers<{ entries: IEntryView[] }>()),
  'POST /agenda': post('/agenda', answers<{ entry: IEntryView }>(), takes<IEntryInput>()),
  'PATCH /agenda/:id': patch(
    '/agenda/:id',
    answers<{ entry: IEntryView }>(),
    takes<Partial<IEntryInput> & { state?: 'open' | 'done' }>(),
  ),
  'DELETE /agenda/:id': del('/agenda/:id', answers<{ entry: IEntryView }>()),
  'POST /occurrences/:id': post(
    '/occurrences/:id',
    answers<{ entry: IEntryView }>(),
    takes<{ answer: TReminderAnswer }>(),
  ),
  'GET /memories': get('/memories', answers<{ memories: IMemoryView[] }>()),
  'POST /memories': post('/memories', answers<{ memory: IMemoryView }>(), takes<IMemoryInput>()),
  'PUT /memories/:id': put(
    '/memories/:id',
    answers<{ memory: IMemoryView }>(),
    takes<{ text: string }>(),
  ),
  /** The messages that deleting it with its words would remove. */
  'GET /memories/:id/words': get('/memories/:id/words', answers<{ items: IItem[] }>()),
  'DELETE /memories/:id': del(
    '/memories/:id',
    answers<{ removed: number }>(),
    takes<{ words: '0' | '1' }>(),
    undefined,
    'query',
  ),
  /** All of them; `confirm` is the word the page asks the person to type. */
  'DELETE /memories': del('/memories', answers<{ removed: number }>(), takes<{ confirm: true }>()),
  'POST /actions/:id': post(
    '/actions/:id',
    answers<{ action: IActionView }>(),
    takes<{ approve: true; letter?: ILetter } | { approve: false }>(),
  ),
  'POST /mcp-approvals/:id': post(
    '/mcp-approvals/:id',
    answers<{ approval: IMcpApprovalView }>(),
    takes<{ approve: boolean }>(),
  ),
  'GET /connections': get('/connections', answers<{ connections: IConnectionView[] }>()),
  'POST /connections': post(
    '/connections',
    answers<{ connection: IConnectionView }>(),
    takes<
      | { name: string; url: string; token?: string }
      | { name: string; method: 'github-issues'; token: string }
    >(),
  ),
  'POST /connections/oauth/start': post(
    '/connections/oauth/start',
    answers<{ url: string; issuer: string; scope: string }>(),
    takes<{ name: string; url: string }>(),
  ),
  'POST /connections/oauth/finish': post(
    '/connections/oauth/finish',
    answers<{ connection: IConnectionView }>(),
    takes<{ state: string; code?: string; issuer?: string }>(),
  ),
  'PUT /connections/:id/token': put(
    '/connections/:id/token',
    answers<{ connection: IConnectionView }>(),
    takes<{ token: string }>(),
  ),
  'PATCH /connections/:id': patch(
    '/connections/:id',
    answers<{ connection: IConnectionView }>(),
    takes<{ enabledTools: string[] }>(),
  ),
  'DELETE /connections/:id': del('/connections/:id', answers<{ removed: true; remoteRevocation?: 'unsupported' | 'confirmed' | 'unconfirmed' }>()),
  'GET /companions': get('/companions', answers<{ companions: ICompanionView[] }>()),
  'POST /companion-pair-code': post('/companion-pair-code', answers<ICompanionPairCode>()),
  'DELETE /companions/:id': del('/companions/:id', answers<{ removed: true }>()),
  /** Only the public bearer endpoint calls this route, without a browser session. */
  'POST /companion-claim': post(
    '/companion-claim',
    answers<{ id: string; token: string }>(),
    takes<{ code: string; name: string }>(),
  ),
  /** A paired process checks that its stored credential has not been revoked. */
  'POST /companion-verify': post(
    '/companion-verify',
    answers<{ paired: true }>(),
    takes<{ token: string }>(),
  ),
  'GET /companion-services': get(
    '/companion-services', answers<{ services: ICompanionServiceView[] }>(),
  ),
  'PATCH /companion-services/:id': patch(
    '/companion-services/:id',
    answers<{ service: ICompanionServiceView }>(),
    takes<{ enabledTools: string[] }>(),
  ),
  'DELETE /companion-services/:id': del(
    '/companion-services/:id', answers<{ removed: true }>(),
  ),
  /** These routes are reachable only through a paired bearer, never a browser session. */
  'POST /companion-service': post(
    '/companion-service',
    answers<{ service: ICompanionServiceView }>(),
    takes<{
      token: string; alias: string; displayName: string; manifestDigest: string;
      tools: ICompanionTool[];
    }>(),
  ),
  'POST /companion-job-claim': post(
    '/companion-job-claim',
    answers<{ job: ICompanionJob | null }>(),
    takes<{ token: string }>(),
  ),
  'POST /companion-job-complete/:id': post(
    '/companion-job-complete/:id',
    answers<{ accepted: true }>(),
    takes<{ token: string; attemptId: string; output: string; isError?: boolean }>(),
  ),
  'GET /profile': get('/profile', answers<{ profile: IProfile }>()),
  'PATCH /profile': patch('/profile', answers<{ profile: IProfile }>(), takes<TProfileChange>()),
  'PUT /devices': put('/devices', answers<{ devices: number }>(), takes<IDeviceInput>()),
  'DELETE /devices': del('/devices', answers<{ devices: number }>(), takes<{ endpoint: string }>()),
  /** A notification with this item was displayed, or the item was seen on a visible page. */
  'POST /shown': post('/shown', answers<Record<string, never>>(), takes<{ pos: number }>()),
  'GET /export': get('/export', answers<unknown>()),
} as const;

type TFields<R> =
  R extends IRoute<string, infer I, infer A, infer _Rules, infer Source>
    ? {
        body: Source extends 'body' ? I : undefined;
        query: Source extends 'query'
          ? [I] extends [undefined]
            ? Record<string, never>
            : I
          : Record<string, never>;
        answer: A;
      }
    : never;

export type IRoutes = { [K in keyof typeof ROUTES]: TFields<(typeof ROUTES)[K]> };
export type TRouteName = keyof IRoutes;

/** The routes before there is a person: signing in, leaving, the stop links of mails. */
export interface ISessionView {
  signedIn: boolean;
  signUp: boolean;
}
