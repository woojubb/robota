// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CODE_LIFETIME_MS, CODE_RESEND_MS } from '../../sign-in/code.js';
import { looksLikeAddress, useMailedCode } from '../mailed-code.js';

const MINA = 'mina@example.com';
const KEY = 'codes';
const OPTIONS = { storage: () => sessionStorage, key: KEY, locale: 'en', resumes: true };
interface ISeen {
  path: string;
  body: Record<string, string>;
}

/** Answers requests for codes with `r1`, `r2` and so on, and codes as told. */
function server(open: (body: Record<string, string>) => string | undefined = () => undefined) {
  const seen: ISeen[] = [];
  let count = 0;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    seen.push({ path, body });
    if (path.endsWith('/code')) return Response.json({ requestId: `r${(count += 1)}` });
    const code = open(body);
    return code
      ? Response.json({ error: { code, message: '' } }, { status: 401 })
      : Response.json({ isNew: false });
  });
  return {
    asked: () => seen.filter(({ path }) => path === '/api/session/code').map(({ body }) => body),
    tried: () =>
      seen.filter(({ path }) => path === '/api/session').map(({ body }) => body['requestId']),
    seen,
  };
}
const show = (more: Partial<typeof OPTIONS> = {}) =>
  renderHook(() => useMailedCode<{ isNew: boolean }>({ ...OPTIONS, ...more })).result;
const kept = () => JSON.parse(sessionStorage.getItem(KEY) ?? '[]') as { requestId: string }[];
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('signing in with a mailed code', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-19T01:00:00Z') });
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks for a code, opens the session together with its request, and keeps nothing after that', async () => {
    const { asked, seen } = server();
    const page = show();
    expect(page.current.entering).toBeUndefined();
    await act(() => page.current.begin(MINA));
    expect(asked()).toEqual([{ email: MINA, locale: 'en' }]);
    expect(page.current.entering).toBe(MINA);
    expect(kept()).toHaveLength(1);
    const opened = await act(() => page.current.open('123456', { zone: 'UTC' }));
    expect(opened).toEqual({ isNew: false });
    expect(seen.at(-1)?.body).toEqual({
      email: MINA,
      requestId: 'r1',
      code: '123456',
      zone: 'UTC',
    });
    expect(sessionStorage).toHaveLength(0);
  });

  it('counts down until another mail is sent to the address, by the rule of the server', async () => {
    server();
    const page = show();
    await act(() => page.current.begin(MINA));
    expect(page.current.wait).toBe(CODE_RESEND_MS / 1_000);
    await pass(CODE_RESEND_MS - 12_000);
    expect(page.current.wait).toBe(12);
    await pass(12_000);
    expect(page.current.wait).toBe(0);
    await act(() => page.current.again());
    expect(page.current.wait).toBe(CODE_RESEND_MS / 1_000);
  });

  it('tries the requests before as well, because the newest may have brought no mail', async () => {
    const { tried } = server(({ requestId }) => (requestId === 'r1' ? undefined : 'code_expired'));
    const page = show();
    await act(() => page.current.begin(MINA));
    for (let more = 0; more < 2; more += 1) {
      await pass(CODE_RESEND_MS);
      await act(() => page.current.again());
    }
    await act(() => page.current.open('123456'));
    expect(tried()).toEqual(['r3', 'r2', 'r1']);
  });

  it('stops at a wrong code, which is a spent try, and asks no more about requests that are over', async () => {
    let wrong = true;
    const { tried } = server(({ requestId }) =>
      requestId === 'r2' ? 'code_expired' : wrong ? 'code_wrong' : undefined,
    );
    const page = show();
    await act(() => page.current.begin(MINA));
    await pass(CODE_RESEND_MS);
    await act(() => page.current.again());
    const refused = (code: string) =>
      act(() => page.current.open(code).catch((error: Error) => error.message));
    expect(await refused('111111')).toBe('code_wrong');
    // Also after a reload.
    cleanup();
    const later = show();
    wrong = false;
    await act(() => later.current.open('123456'));
    expect(tried()).toEqual(['r2', 'r1', 'r1']);
  });

  it('says that the code is of no use once nothing is left to try', async () => {
    const { tried } = server(() => 'code_expired');
    const page = show();
    await act(() => page.current.begin(MINA));
    for (const _ of [1, 2])
      await act(() => expect(page.current.open('123456')).rejects.toThrow('code_expired'));
    expect(tried()).toEqual(['r1']);
    expect(sessionStorage).toHaveLength(0);
  });

  it('goes back for another address, and does not mail the first one twice within the minute', async () => {
    const { asked } = server();
    const page = show();
    await act(() => page.current.begin(MINA));
    act(() => page.current.other());
    expect(page.current.entering).toBeUndefined();
    expect(sessionStorage).toHaveLength(0);
    await act(() => page.current.begin('mino@example.com'));
    act(() => page.current.other());
    await act(() => page.current.begin(MINA.toUpperCase()));
    expect(asked().map(({ email }) => email)).toEqual([MINA, 'mino@example.com']);
    expect(kept().map(({ requestId }) => requestId)).toEqual(['r1']);
  });

  it('comes back to the code after a reload as long as it lives, in the one form that resumes', async () => {
    server();
    const page = show();
    await act(() => page.current.begin(MINA));
    cleanup();
    expect(show({ resumes: false }).current.entering).toBeUndefined();
    cleanup();
    await pass(CODE_LIFETIME_MS - 1);
    expect(show().current.entering).toBe(MINA);
    cleanup();
    await pass(1);
    expect(show().current.entering).toBeUndefined();
    expect(sessionStorage).toHaveLength(0);
  });

  it('goes on without a storage, and past something else that stands in its place', async () => {
    const { tried } = server();
    sessionStorage.setItem(KEY, '[{"email":1}]');
    expect(show().current.entering).toBeUndefined();
    const page = show({
      storage: () => {
        throw new Error('not allowed here');
      },
    });
    await act(() => page.current.begin(MINA));
    await act(() => page.current.open('123456'));
    expect(tried()).toEqual(['r1']);
  });

  it('asks nobody about what cannot be an address', () => {
    expect(['mina', 'a@b', 'a b@c.de', MINA].map(looksLikeAddress)).toEqual([
      false,
      false,
      false,
      true,
    ]);
  });
});
