import { vi } from 'vitest';

import type { IAgentView, TErrorCode } from '../../shared/contract';

export interface IRequestSeen {
  method: string;
  path: string;
  body: unknown;
}
type TAnswer = (request: IRequestSeen) => unknown;

/** Answers `fetch` by method and path, such as `GET /agents/a1`, and hands out what was asked for. */
export function fakeApi(given: Record<string, TAnswer>) {
  const answers = { ...given };
  const seen: IRequestSeen[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const path = url.replace(/^\/api/u, '');
    const method = init.method ?? 'GET';
    const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
    const request = { method, path, body };
    seen.push(request);
    const answer = await answers[`${method} ${path}`]?.(request);
    if (answer instanceof Response) return answer;
    return answer === undefined ? refusal('not_found', 404) : Response.json(answer);
  });
  const sent = (method: string, path: string) =>
    seen
      .filter((request) => request.method === method && request.path === path)
      .map(({ body }) => body);
  return { seen, sent, answers };
}

export const refusal = (code: TErrorCode, status = 429) =>
  Response.json({ error: { code, message: '' } }, { status });

/** A promise to settle later, for an answer that is still on its way. */
export function held<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle };
}

export const agentView = (part: Partial<IAgentView> = {}): IAgentView => ({
  id: 'a1',
  slug: 'abcdefghjk',
  name: 'Harbor House',
  purpose: 'Help our guests.',
  greeting: 'Hello.',
  starters: ['Can we check in late?'],
  locale: 'en',
  accent: 'ocean',
  takesMessages: true,
  timeZone: 'Asia/Seoul',
  published: true,
  suspended: false,
  messagesToday: 0,
  unreadMessages: 0,
  knowledgeEntries: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-19T00:00:00.000Z',
  knowledge: [],
  ...part,
});

/** jsdom has neither of these. */
export function browserGaps(): void {
  window.matchMedia = () =>
    Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  window.scrollTo = () => undefined;
}
