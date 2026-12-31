// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useEffect, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, type IItem, type IStart } from '../../../shared/contract';
import { Conversation } from '..';
import { standInBrowser } from '../../app/__tests__/browser';
import { changes, item, server, start } from '../../app/__tests__/person';
import { CallError } from '../../app/client';
import { DeskContext } from '../../app/desk';
import { createLive, type ILive } from '../../app/live';
import { LocaleContext } from '../../app/words';
import { dialogGaps } from '../../dev/render';
import { NOW } from '../../dev/sample-desk';
import { words } from '../../messages/thread';
import { keepFocus } from '../../ui/focus';
import korean from './__fixtures__/korean.json';

vi.mock('../../agenda', () => ({ EntryCard: () => <p>entry card</p> }));
vi.mock('../../actions', () => ({ ActionCard: () => <p>action card</p> }));
vi.mock('../../push', () => ({ PushCard: () => <p>push card</p> }));

const t = words.en;
const editEntry = vi.fn();
let browser: ReturnType<typeof standInBrowser>;
let end: () => void;

function Around({ live }: { live: ILive }) {
  useEffect(keepFocus, []);
  const desk = useSyncExternalStore(live.subscribe, live.desk);
  return (
    <LocaleContext value="en">
      <DeskContext value={{ ...desk, ...live.actions, editEntry }}>
        <Conversation now={NOW} />
      </DeskContext>
    </LocaleContext>
  );
}

async function open(given: Partial<IStart> = {}, answers: Parameters<typeof server>[0] = {}) {
  const asked = server({ 'POST /messages': () => ({ rev: 99 }), ...answers });
  const live = createLive(start(given), { call: asked.call, signedOut: vi.fn() });
  end = live.begin();
  const page = render(<Around live={live} />);
  await act(async () => undefined);
  const box = () => screen.getByLabelText<HTMLTextAreaElement>(t.box.label);
  return {
    ...asked,
    ...page,
    live,
    box,
    type: (value: string) => fireEvent.change(box(), { target: { value } }),
    enter: (more = {}) => fireEvent.keyDown(box(), { key: 'Enter', keyCode: 13, ...more }),
    bodies: (route: string) => asked.of(route).map(([, input]) => input?.body),
  };
}
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })));
const mine = (pos: number, given: Partial<IItem> = {}) =>
  item(pos, { who: 'person', cause: 'said', at: new Date().toISOString(), ...given });

const letterCard = (state: 'waiting' | 'done') =>
  ({
    kind: 'action',
    action: { id: 'a', kind: 'letter', state, createdAt: '', expiresAt: '' },
  }) as const;

beforeEach(() => {
  dialogGaps();
  browser = standInBrowser();
  localStorage.clear();
  history.replaceState(null, '', '/app');
  editEntry.mockClear();
});
afterEach(() => {
  end();
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the box', () => {
  it('offers an editable example without sending it or overwriting a saved draft', async () => {
    const before = await open();
    const { label, draft } = t.box.examples.agenda;
    await press(label);
    expect(before.box().value).toBe(draft);
    expect(document.activeElement).toBe(before.box());
    expect(before.bodies('POST /messages')).toEqual([]);
    before.type('A reminder of my own');
    end();
    before.unmount();
    const restored = await open();
    expect(restored.box().value).toBe('A reminder of my own');
    expect(screen.queryByRole('button', { name: label })).toBeNull();
    restored.type('');
    await press(t.box.examples.globe.label);
    await press(t.box.send);
    expect(restored.bodies('POST /messages')).toMatchObject([{ text: t.box.examples.globe.draft }]);
  });

  it('sends with Enter, shows the words at once and is empty again', async () => {
    const { box, type, enter, bodies } = await open();
    type('  hello  ');
    // `fireEvent` gives back false when the page took the key for itself.
    expect(enter({ shiftKey: true })).toBe(true);
    expect(bodies('POST /messages')).toEqual([]);
    expect(enter()).toBe(false);
    expect(box().value).toBe('');
    expect(screen.getByText('hello')).toBeTruthy();
    await act(async () => undefined);
    expect(bodies('POST /messages')).toMatchObject([{ text: 'hello' }]);
  });

  it('leaves Enter to the input method while a syllable is being composed', async () => {
    const { box, type, enter, bodies } = await open();
    fireEvent.compositionStart(box());
    type(korean.composing);
    expect(enter({ isComposing: true })).toBe(true);
    fireEvent.compositionEnd(box());
    // Some browsers end the composition first and then report the same key only by its code.
    expect(enter({ keyCode: 229 })).toBe(true);
    type(korean.composed);
    enter();
    await act(async () => undefined);
    expect(bodies('POST /messages')).toMatchObject([{ text: korean.composed }]);
  });

  it('keeps what was begun over a reload', async () => {
    const before = await open();
    before.type('half a thought');
    end();
    before.unmount();
    const { box } = await open();
    expect(box().value).toBe('half a thought');
  });

  it('says how much still fits before it is too much, and does not send more', async () => {
    const { type, enter, bodies } = await open();
    type('a'.repeat(LIMITS.messageChars - 5));
    expect(screen.getByText('5 characters left')).toBeTruthy();
    type('a'.repeat(LIMITS.messageChars + 2));
    expect(screen.getByText('2 characters too long to send')).toBeTruthy();
    enter();
    expect(bodies('POST /messages')).toEqual([]);
  });

  it('says when the messages of the day come to an end, and when they begin again', async () => {
    await open({ items: [mine(1)], messagesLeft: 3 });
    expect(screen.getByText('3 more messages today')).toBeTruthy();
    end();
    cleanup();
    const { type, enter, bodies } = await open({ messagesLeft: 0 });
    type('one more');
    enter();
    expect(bodies('POST /messages')).toEqual([]);
    expect(screen.getByText(/You can go on (today|tomorrow) 9:00/u)).toBeTruthy();
  });

  it('counts what is still on its way to the server', async () => {
    const { type, enter } = await open(
      { messagesLeft: 11 },
      { 'POST /messages': () => new Promise(() => undefined) },
    );
    expect(screen.queryByText(/more messages today/u)).toBeNull();
    type('one');
    enter();
    expect(screen.getByText('10 more messages today')).toBeTruthy();
  });

  it('says when as many messages wait as may wait', async () => {
    const waiting = Array.from({ length: LIMITS.waitingMessages }, (_, i) => mine(i + 1));
    await open({ items: waiting });
    expect(screen.getByText(/10 messages are waiting/u)).toBeTruthy();
  });
});

describe('words that are not sent yet', () => {
  it('asks what to do with old ones, and does it', async () => {
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    const words = ['one', 'two'].map((text) => ({ id: text, text, at }));
    localStorage.setItem('assistant:p1', JSON.stringify({ words, draft: '', shown: [] }));
    const { bodies } = await open();
    expect(bodies('POST /messages')).toEqual([]);
    expect(screen.getAllByText(t.held.old)).toHaveLength(2);
    await act(async () => void fireEvent.click(screen.getAllByText(t.discard)[1]!));
    expect(screen.queryByText('two')).toBeNull();
    await act(async () => void fireEvent.click(screen.getByText(t.sendNow)));
    expect(bodies('POST /messages')).toMatchObject([{ id: 'one' }]);
  });

  it('says that words go out later when there is no connection', async () => {
    vi.useFakeTimers();
    const { type, enter } = await open(
      {},
      { 'POST /messages': () => Promise.reject(new CallError('offline')) },
    );
    type('hello');
    enter();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(screen.getByText(t.offlineWords)).toBeTruthy();
  });
});

describe('what was said', () => {
  it('identifies both speakers to readers without relying on alignment or icons', async () => {
    const at = new Date(NOW).toISOString();
    await open({ items: [mine(1, { at, text: 'Question' }), item(2, { at, text: 'Answer' })] });
    const [question, answer] = screen.getAllByRole('listitem');
    expect(question?.textContent).toContain(`${t.mine} Question`);
    expect(answer?.textContent).toContain(`${t.find.assistant}: Answer`);
  });

  it('shows the memories an answer rests on and those it made, with the way to them', async () => {
    await open({
      items: [item(1, { used: [{ id: 'a', text: 'Yoga' }], noted: [{ id: 'b', text: 'Quiet' }] })],
    });
    for (const name of ['Yoga', 'Quiet'])
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe('/app/memory');
    expect(screen.getByText(t.fromMemory)).toBeTruthy();
    expect(screen.getByText(t.noted)).toBeTruthy();
  });

  it('names a memory once when the answer made it and rests on it', async () => {
    const memory = { id: 'a', text: 'Yoga' };
    await open({ items: [item(1, { used: [memory], noted: [memory] })] });
    expect(screen.getAllByRole('link', { name: 'Yoga' })).toHaveLength(1);
    expect(screen.queryByText(t.fromMemory)).toBeNull();
  });

  it('links its sources with the name of the site, and tells the site nothing', async () => {
    await open({
      items: [
        item(1, {
          sources: [
            { title: 'Hours', url: 'https://www.tea.example/x' },
            { title: 'Old page', url: 'http://plain.example' },
          ],
        }),
      ],
    });
    const link = screen.getByRole('link', { name: /Hours tea\.example/u });
    expect(link.getAttribute('rel')?.split(' ')).toEqual(
      expect.arrayContaining(['noreferrer', 'noopener']),
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByText(t.fromWeb)).toBeTruthy();
    expect(screen.getByText('Old page').closest('a')).toBeNull();
  });

  it('keeps a name from outside from turning the words around it, such as the site of a link', async () => {
    const title = 'bank.example \u202egro.live';
    const { container } = await open({
      items: [
        item(1, {
          text: `see [${title}](https://evil.example/x)`,
          sources: [{ title, url: 'https://evil.example/x' }],
          used: [{ id: 'a', text: title }],
        }),
      ],
    });
    const apart = [...container.querySelectorAll('bdi')].map(({ textContent }) => textContent);
    expect(apart.filter((text) => text === title)).toHaveLength(3);
    for (const site of container.querySelectorAll('.site')) {
      expect(site.querySelector('bdi')?.textContent).toBe('evil.example');
      expect(site.closest('bdi')).toBeNull();
    }
  });

  it('shows the first of many sources and the others on request', async () => {
    const sources = Array.from({ length: 6 }, (_, i) => ({
      title: `Page ${i}`,
      url: `https://a${i}.example`,
    }));
    await open({ items: [item(1, { sources })] });
    expect(screen.queryByText('Page 5')).toBeNull();
    await press('Show 2 more sources');
    expect(screen.getByText('Page 5')).toBeTruthy();
  });

  it('never draws what a model wrote as markup', async () => {
    const { container } = await open({
      items: [item(1, { text: '<img src=x onerror=alert(1)>' })],
    });
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
  });

  it('offers to put on the agenda what the answer only promised, in the words of the person', async () => {
    await open({
      items: [mine(1, { text: 'tell me  again\nthis evening' }), item(2, { notOnAgenda: true })],
    });
    await press(t.putOnAgenda);
    expect(editEntry).toHaveBeenCalledWith({
      kind: 'remind',
      title: 'tell me again this evening',
    });
  });

  it('says under an answer that sounds otherwise that nothing was changed, with nothing to press', async () => {
    await open({ items: [item(1, { unchanged: true })] });
    const line = screen.getByText(t.unchanged);
    expect(line.closest('[data-pos]')?.querySelector('button')).toBeNull();
    cleanup();
    await open({ items: [item(1)] });
    expect(screen.queryByText(t.unchanged)).toBeNull();
  });

  it('says what could not be mailed', async () => {
    await open({ items: [item(1, { cause: 'reminder', undelivered: true })] });
    expect(screen.getByText(t.undelivered)).toBeTruthy();
  });

  it('shows each kind of card', async () => {
    const entry = { id: 'e', kind: 'todo', title: 'a', state: 'open', updatedAt: '' } as const;
    const action = {
      id: 'a',
      kind: 'many',
      state: 'waiting',
      createdAt: '',
      expiresAt: '',
    } as const;
    await open({
      items: [
        item(1, {
          cards: [{ kind: 'entry', entry }, { kind: 'action', action }, { kind: 'push' }],
        }),
      ],
    });
    for (const card of ['entry card', 'action card', 'push card'])
      expect(screen.getByText(card)).toBeTruthy();
  });

  it('names the next thing to come, or says that there is none', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
    const { live } = await open(
      { next: { title: 'Yoga', at: new Date(NOW + 86_400_000).toISOString() } },
      {},
    );
    expect(screen.getByText('Yoga').parentElement?.textContent).toMatch(/^tomorrow .* Yoga$/u);
    expect(live.desk().next?.title).toBe('Yoga');
    end();
    cleanup();
    await open();
    expect(screen.getByText(t.noNext)).toBeTruthy();
  });
});

describe("taking back one's own words", () => {
  const said = [
    mine(1, { text: 'a secret', turn: 't1' }),
    item(2, { text: 'noted', turn: 't1', cards: [letterCard('waiting')] }),
    mine(3, { text: 'just now', turn: 't2' }),
    mine(4, { text: 'not answered yet' }),
  ];
  const takeBack = (text: string) => ({ name: `Delete: ${text}` });

  it('says what goes, and removes the words with their answer', async () => {
    const { of } = await open({ items: said }, { 'DELETE /turns/:id/words': () => ({ rev: 12 }) });
    await act(async () => void fireEvent.click(screen.getByRole('button', takeBack('a secret'))));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('a secret');
    expect(dialog.textContent).toContain(t.takeBack.letter);
    expect(of('DELETE /turns/:id/words')).toHaveLength(0);
    await press(t.takeBack.confirm);
    expect(of('DELETE /turns/:id/words')[0]?.[1]?.params).toEqual(['t1']);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByLabelText(t.box.label));
  });

  it('is offered only for words that are not being answered', async () => {
    await open({ items: said, turn: { id: 't2', state: 'working' } });
    expect(screen.getByRole('button', takeBack('a secret'))).toBeTruthy();
    expect(screen.queryByRole('button', takeBack('just now'))).toBeNull();
    expect(screen.queryByRole('button', takeBack('not answered yet'))).toBeNull();
  });

  it('leaves them when the person thinks again, and says when it did not work', async () => {
    const { of } = await open(
      { items: said },
      { 'DELETE /turns/:id/words': () => Promise.reject(new CallError('offline')) },
    );
    const button = () => screen.getByRole('button', takeBack('a secret'));
    await act(async () => void fireEvent.click(button()));
    await press(t.takeBack.keep);
    expect(of('DELETE /turns/:id/words')).toHaveLength(0);
    await act(async () => void fireEvent.click(button()));
    await press(t.takeBack.confirm);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('the answer on its way', () => {
  it('says in words what it does, and can be stopped', async () => {
    const { of } = await open(
      { turn: { id: 't1', state: 'working', doing: 'searching', query: 'tea' } },
      { 'POST /turns/:id/stop': () => ({ rev: 11 }) },
    );
    expect(screen.getByText(/Looking up “tea”/u)).toBeTruthy();
    screen.getByRole('button', { name: t.stop }).focus();
    await press(t.stop);
    expect(document.activeElement).toBe(screen.getByLabelText(t.box.label));
    expect(of('POST /turns/:id/stop')[0]?.[1]?.params).toEqual(['t1']);
  });

  it('says that it waits and goes on by itself', async () => {
    await open({ turn: { id: 't1', state: 'waiting', reason: 'service_daily_limit' } });
    expect(screen.getByText(/go on by myself (today|tomorrow) 9:00/u)).toBeTruthy();
  });

  it('says what happened and tries again when the person wants to', async () => {
    let failing = true;
    const { of } = await open(
      { turn: { id: 't1', state: 'failed', reason: 'unavailable' } },
      {
        'POST /turns/:id/again': () => {
          if (failing) throw new CallError('offline');
          return { rev: 11 };
        },
      },
    );
    expect(screen.getByText(t.failed.other)).toBeTruthy();
    await press(t.again);
    expect(screen.getByRole('alert').textContent).toBe(t.actFailed);
    failing = false;
    await press(t.again);
    expect(of('POST /turns/:id/again')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a failure the conversation tells already', () => {
  it('is not told twice, and can still be tried again', async () => {
    await open({
      items: [mine(1, { turn: 't1' }), item(2, { cause: 'notice', text: 'No answer', turn: 't1' })],
      turn: { id: 't1', state: 'failed' },
    });
    expect(screen.queryByText(t.failed.other)).toBeNull();
    expect(screen.getByRole('button', { name: t.again })).toBeTruthy();
  });
});

describe('where one reads', () => {
  it('opens at the item the address names, and reads older words for it', async () => {
    history.replaceState(null, '', '/app?at=3');
    const { of } = await open(
      { items: [item(50)], more: true },
      { 'GET /thread': () => ({ items: [item(2), item(3)], more: false }) },
    );
    expect(of('GET /thread')).toHaveLength(1);
    expect(document.activeElement?.textContent).toContain('words 3');
  });

  it('waits for an item that is still on its way', async () => {
    history.replaceState(null, '', '/app?at=7');
    let left = 2;
    const { live } = await open(
      { items: [item(5)] },
      {
        'GET /changes': () => {
          left -= 1;
          return left === 0 ? changes({ items: [item(7)] }) : new Promise(() => undefined);
        },
      },
    );
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      end();
      end = live.begin();
    });
    expect(document.activeElement?.textContent).toContain('words 7');
  });

  it('offers to try again when older words could not be read', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    let failing = true;
    await open(
      { items: [item(50)], more: true },
      {
        'GET /thread': () => {
          if (failing) throw new CallError('offline');
          return { items: [item(1)], more: false };
        },
      },
    );
    expect(screen.getByRole('alert').textContent).toContain(t.olderFailed);
    failing = false;
    await press(t.again);
    expect(screen.getByText('words 1')).toBeTruthy();
    height.mockRestore();
  });

  it('reports a reminder once it was in view, and not before', async () => {
    const told = item(5, { cause: 'reminder', at: new Date().toISOString() });
    const { of } = await open({ items: [told] }, { 'POST /shown': () => ({}) });
    expect(of('POST /shown')).toHaveLength(0);
    const element = document.querySelector('[data-pos="5"]')!;
    await act(async () => browser.view(element));
    await act(async () => browser.view(element));
    expect(of('POST /shown').map(([, input]) => input?.body)).toEqual([{ pos: 5 }]);
  });

  it('drops what was removed on another device', async () => {
    let left = 1;
    await open(
      { items: [item(1), item(2)] },
      {
        'GET /changes': () =>
          left-- > 0
            ? changes({ items: [item(1, { who: 'gone', text: '' })] })
            : new Promise(() => undefined),
      },
    );
    expect(screen.queryByText('words 1')).toBeNull();
    expect(screen.getByText('words 2')).toBeTruthy();
  });
});
