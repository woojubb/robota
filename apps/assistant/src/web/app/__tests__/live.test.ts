// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import type { IStart } from '../../../shared/contract';
import { CallError } from '../client';
import { PERSON_HEADER } from '../../../shared/contract';
import { createLive } from '../live';
import { changes, item, profile, server, start } from './person';

const settle = () => vi.advanceTimersByTimeAsync(0);
let end: (() => void) | undefined;

function open(given: Partial<IStart>, answers: Parameters<typeof server>[0]) {
  const asked = server(answers);
  const out = vi.fn();
  const live = createLive(start(given), { call: asked.call, signedOut: out });
  end = live.begin();
  return { live, out, ...asked };
}
const quiet = ({ signal }: { signal?: AbortSignal }) =>
  new Promise((_resolve, reject) =>
    signal?.addEventListener('abort', () => reject(new CallError('offline'))),
  );
/** Answers once and is quiet afterwards. */
const once = (answer: unknown) => {
  let left = 1;
  return (input: { signal?: AbortSignal }) => (left-- > 0 ? answer : quiet(input));
};
function hide(state: 'hidden' | 'visible') {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

const notifications = vi.hoisted(() => ({
  unsubscribe: vi.fn(async (_person: string) => undefined),
}));
vi.mock('../../push/browser', () => notifications);

describe('the desk of a person', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 19, 1) });
    localStorage.clear();
  });
  afterEach(() => {
    end?.();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('takes in what is new and asks for what came after it', async () => {
    const { live, of } = open(
      { items: [item(1)] },
      { 'GET /changes': once(changes({ items: [item(2)] })) },
    );
    await settle();
    expect(live.desk().items.map(({ pos }) => pos)).toEqual([1, 2]);
    expect(of('GET /changes').map(([, input]) => input?.query)).toEqual([
      { after: '10', wait: '25', looking: '1' },
      { after: '11', wait: '25', looking: '1' },
    ]);
  });

  it('reads a list again only when its number moved', async () => {
    const entry = { id: 'e', kind: 'todo', title: 'a', state: 'open', updatedAt: '' };
    const { live, of } = open(
      {},
      {
        'GET /changes': once(changes({ lists: { agenda: 2, memory: 1, profile: 2 } })),
        'GET /agenda': () => ({ entries: [entry] }),
        'GET /profile': () => ({ profile: { ...profile, callMe: 'Jiwoo' } }),
      },
    );
    await settle();
    expect(live.desk().entries).toEqual([entry]);
    expect(live.desk().profile.callMe).toBe('Jiwoo');
    expect(of('GET /agenda')).toHaveLength(1);
    expect(of('GET /memories')).toHaveLength(0);
  });

  it('reads a list later when it failed the first time', async () => {
    let failing = true;
    const { live } = open(
      {},
      {
        'GET /changes': once(changes({ lists: { agenda: 1, memory: 2, profile: 1 } })),
        'GET /memories': () => {
          if (failing) throw new CallError('unavailable');
          return { memories: [{ id: 'm' }] };
        },
      },
    );
    await settle();
    expect(live.desk().memories).toEqual([]);
    failing = false;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(live.desk().memories).toEqual([{ id: 'm' }]);
  });

  it('says that it is offline after the second failure, and no longer when it is back', async () => {
    let failing = true;
    const { live } = open(
      {},
      {
        'GET /changes': (input) => {
          if (failing) throw new CallError('offline');
          return once(changes())(input);
        },
      },
    );
    await settle();
    expect(live.desk().offline).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(live.desk().offline).toBe(true);
    failing = false;
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(live.desk().offline).toBe(false);
  });

  it('shows what was said at once, and reads the conversation as soon as it was taken', async () => {
    const { live, of } = open({}, { 'POST /messages': () => ({ rev: 11 }) });
    await settle();
    live.actions.say('hello');
    expect(live.desk().unsent.map(({ text }) => text)).toEqual(['hello']);
    await settle();
    expect(of('POST /messages')).toHaveLength(1);
    expect(of('GET /changes')).toHaveLength(2);
  });

  it('does not show words twice that were taken just before a reload', async () => {
    const at = new Date().toISOString();
    const words = [{ id: 'a', text: 'hello', at }];
    localStorage.setItem('assistant:p1', JSON.stringify({ words, draft: '', shown: [] }));
    const { live, of } = open({ items: [item(3, { id: 'a', who: 'person' })] }, {});
    await settle();
    expect(live.desk().unsent).toEqual([]);
    expect(of('POST /messages')).toHaveLength(0);
  });

  it('counts the words that came while nobody looked', async () => {
    const { live } = open(
      { items: [item(1)], turn: { id: 't', state: 'working' } },
      {
        'GET /changes': (input) =>
          input.query?.['looking'] === '0' && input.query['after'] === '10'
            ? changes({ items: [item(2, { who: 'person' }), item(3)] })
            : quiet(input),
      },
    );
    await settle();
    expect(live.desk().unread).toBe(0);
    hide('hidden');
    await settle();
    expect(live.desk().unread).toBe(1);
    live.actions.seen();
    expect(live.desk().unread).toBe(0);
  });

  it('reads older words, as far back as it is asked to', async () => {
    const { live, of } = open(
      { items: [item(50)], more: true },
      {
        'GET /thread': ({ query }) => {
          const before = Number(query?.['before']);
          return { items: [item(before - 1), item(before - 10)], more: before > 20 };
        },
      },
    );
    live.actions.loadOlder(25);
    expect(live.desk().older).toBe('loading');
    await settle();
    expect(of('GET /thread').map(([, input]) => input?.query?.['before'])).toEqual([
      '50',
      '40',
      '30',
    ]);
    expect(live.desk()).toMatchObject({ older: 'idle', from: 20, more: true });
  });

  it('says when older words could not be read', async () => {
    const { live } = open(
      { items: [item(50)], more: true },
      { 'GET /thread': () => Promise.reject(new CallError('unavailable')) },
    );
    live.actions.loadOlder();
    await settle();
    expect(live.desk().older).toBe('failed');
  });

  it('reports what the assistant said once when it was seen, also over a reload', async () => {
    const at = new Date().toISOString();
    const reminder = item(7, { cause: 'reminder', at });
    const first = open({ items: [reminder] }, { 'POST /shown': () => ({}) });
    first.live.actions.shown(item(6, { at }));
    first.live.actions.shown(reminder);
    first.live.actions.shown(reminder);
    first.live.actions.shown(item(8, { who: 'person', at }));
    first.live.actions.shown(item(9, { at: '2026-12-01T00:00:00Z' }));
    await settle();
    expect(first.of('POST /shown').map(([, input]) => input?.body)).toEqual([
      { pos: 6 },
      { pos: 7 },
    ]);
    end?.();
    const second = open({ items: [reminder] }, { 'POST /shown': () => ({}) });
    second.live.actions.shown(reminder);
    await settle();
    expect(second.of('POST /shown')).toHaveLength(0);
  });

  it('reports a reminder again when the report did not get through', async () => {
    const reminder = item(7, { cause: 'look', at: new Date().toISOString() });
    let failing = true;
    const { live, of } = open(
      { items: [reminder] },
      {
        'GET /changes': () => (failing ? Promise.reject(new CallError('offline')) : changes()),
        'POST /shown': () => {
          if (failing) throw new CallError('offline');
          return {};
        },
      },
    );
    live.actions.shown(reminder);
    await settle();
    failing = false;
    await vi.advanceTimersByTimeAsync(1_500);
    expect(of('POST /shown')).toHaveLength(2);
  });

  it('is signed out for itself when somebody else is signed in here by now', async () => {
    const asked = vi.fn(async (_path: string, _init: RequestInit) =>
      Response.json({ error: { code: 'signed_out', message: '' } }, { status: 401 }),
    );
    vi.stubGlobal('fetch', asked);
    const { live, out } = open({}, {});
    live.actions.kept.change((kept) => ({ ...kept, draft: 'a secret' }));
    await live.actions.signOut();
    const [path, init] = asked.mock.calls[0] ?? [];
    expect([path, init?.method]).toEqual(['/api/session', 'DELETE']);
    expect(new Headers(init?.headers).get(PERSON_HEADER)).toBe('p1');
    expect(notifications.unsubscribe).toHaveBeenCalledWith('p1');
    expect(Object.keys(localStorage)).toEqual([]);
    expect(out).toHaveBeenCalledTimes(1);
    notifications.unsubscribe.mockClear();
    vi.unstubAllGlobals();
  });

  it('clears this browser when the person leaves for good, and only once the service agreed', async () => {
    history.replaceState(null, '', '/app/settings');
    let refuses = true;
    const asked = vi.fn(async (_path: string, _init: RequestInit) =>
      refuses
        ? Response.json({ error: { code: 'invalid', message: '' } }, { status: 400 })
        : Response.json({}),
    );
    vi.stubGlobal('fetch', asked);
    const { live, out } = open({}, {});
    live.actions.kept.change((kept) => ({ ...kept, draft: 'a secret' }));
    await expect(live.actions.leave('wrong')).rejects.toThrow('invalid');
    expect([out.mock.calls.length, live.actions.kept.read().draft]).toEqual([0, 'a secret']);
    expect(notifications.unsubscribe).not.toHaveBeenCalled();
    refuses = false;
    await live.actions.leave('jiwoo@example.com');
    expect(asked.mock.calls.at(-1)).toMatchObject([
      '/api/account',
      { method: 'DELETE', body: '{"confirm":"jiwoo@example.com"}' },
    ]);
    expect(notifications.unsubscribe).toHaveBeenCalledTimes(1);
    expect(Object.keys(localStorage)).toEqual([]);
    expect(location.pathname).toBe('/app');
    expect(out).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it('leads to signing in when any request finds the session gone', async () => {
    const { live, out } = open(
      {},
      { 'GET /memories': () => Promise.reject(new CallError('signed_out')) },
    );
    await live.actions.call('GET /memories').catch(() => undefined);
    expect(out).toHaveBeenCalledTimes(1);
  });

  function previews() {
    return [
      {
        person: 'p1',
        turn: 't',
        remainingMs: 5_000,
        frames: [{ action: 'open' as const, title: 'Tea', site: 'tea.example.org', capture }],
      },
    ];
  }

  it.each([-600000, 600000])(
    'expires offline views independently of a %i ms wall-clock skew',
    async (skew) => {
      const browser = previews();
      vi.setSystemTime(Date.now() + skew);
      const { live } = open({ browser }, { 'GET /changes': once(changes({ browser })) });
      expect(live.desk().browser).toHaveLength(1);
      await settle();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(live.desk().browser).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(live.desk().browser).toBeUndefined();
    },
  );

  it('revalidates a preview from a hidden start on first visibility even at the same revision', async () => {
    hide('hidden');
    const browser = previews();
    const { live, of } = open(
      { browser },
      { 'GET /changes': once(changes({ rev: 10, browser })) },
    );
    await settle();
    expect(live.desk().browser).toBeUndefined();
    expect(of('GET /changes')).toHaveLength(0);
    hide('visible');
    await settle();
    expect(of('GET /changes').map(([, input]) => input?.query)).toEqual([
      { after: '10', wait: '0', looking: '1' },
    ]);
    expect(live.desk().browser).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(live.desk().browser).toBeUndefined();
  });

  it('never restores a discarded preview when the server has withdrawn it', async () => {
    hide('hidden');
    const { live } = open(
      { browser: previews() },
      { 'GET /changes': once(changes({ rev: 10 })) },
    );
    hide('visible');
    expect(live.desk().browser).toBeUndefined();
    await settle();
    expect(live.desk().browser).toBeUndefined();
  });

  it('drops the live view when hidden and ignores a late, aborted response', async () => {
    const browser = previews();
    let finish: (() => void) | undefined;
    const { live } = open(
      { browser },
      {
        'GET /changes': () =>
          new Promise((resolve) => {
            finish = () => resolve(changes({ browser }));
          }),
      },
    );
    await settle();
    expect(live.desk().browser).toHaveLength(1);
    hide('hidden');
    hide('visible');
    finish?.();
    await settle();
    expect(live.desk().browser).toBeUndefined();
  });
});
