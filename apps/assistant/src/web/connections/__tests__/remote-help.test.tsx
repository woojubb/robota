// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { capture } from '../../../shared/__tests__/browser-capture';
import { LOCALES, type TLocale } from '../../../shared/contract';
import type { TRemoteAnswer, TRemoteRequest } from '../../../shared/remote-browser';
import { standInBrowser } from '../../app/__tests__/browser';
import { Shell } from '../../app/Shell';
import { fill } from '../../app/words';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { words } from '../../messages/browser-handoff';
import { words as thread } from '../../messages/thread';
import { ContinueInBrowser } from '../BrowserHandoff';

const site = new URL('https://shop.example.org/login');
const viewer =
  'https://live.browser.run/ui/view?wss=live.browser.run/api/devtools/browser/11111111-1111-4111-8111-111111111111/page/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA?jwt=example.viewer.signature';
const frame = '72b9a70d-3d6e-4ee2-81b8-a4f45bf24522';
const point = { x: 0, y: 0 };
const instruction = 'Which button expands the sign-in choices?';
const text = 'The button opens the list of available methods.';
const route = 'POST /remote-browser';
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const tap = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const live = () => screen.getByTitle<HTMLIFrameElement>(words.en.remote.viewer);
const answers = {
  start: { status: 'open', viewer, remainingMs: 60_000 },
  stop: { status: 'closed' },
  snapshot: { status: 'captured', frame, capture },
  assist: { status: 'advised', point, text },
  click: { status: 'clicked' },
} as const;
type TReplies = Partial<
  Record<TRemoteRequest['action'], () => TRemoteAnswer | Promise<TRemoteAnswer>>
>;

async function opened(replies: TReplies = {}, locale: TLocale = 'en', draft = false) {
  const say = vi.fn();
  const t = words[locale].remote;
  const { calls, desk } = renderOnDesk(
    draft ? <Shell /> : <ContinueInBrowser url={site} />,
    { items: [], say },
    {
      [route]: ({ body }) => {
        const action = (body as TRemoteRequest).action;
        return replies[action]?.() ?? answers[action];
      },
    },
    locale,
  );
  if (draft)
    fireEvent.change(screen.getByRole('textbox', { name: thread[locale].box.label }), {
      target: { value: site.href },
    });
  await tap(t.control);
  await tap(t.start);
  const current = screen.getByTitle<HTMLIFrameElement>(t.viewer);
  fireEvent.load(current);
  const control = (calls[0]?.body as TRemoteRequest).control;
  return { calls, current, say, desk, control, t };
}

beforeEach(() => {
  vi.useFakeTimers();
  dialogGaps();
  standInBrowser();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/app');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('keeps the current private browser manual until the person requests a snapshot', async () => {
  const { calls, current } = await opened();
  expect(calls).toHaveLength(1);
  expect(current.getAttribute('inert')).toBeNull();
  await tap(words.en.help.capture);
  expect(calls).toHaveLength(2);
  expect(live()).toBe(current);
  expect(current.hasAttribute('inert')).toBe(true);
  expect(screen.getByRole('img').getAttribute('src')).toBe(
    'data:image/jpeg;base64,' + capture.jpeg,
  );
});

function decode(alt: string) {
  const image = screen.getByAltText(alt);
  vi.spyOn(image as HTMLImageElement, 'naturalWidth', 'get').mockReturnValue(capture.width);
  vi.spyOn(image as HTMLImageElement, 'naturalHeight', 'get').mockReturnValue(capture.height);
  fireEvent.load(image);
  return image;
}
async function prepare(t = words.en.help) {
  await tap(t.capture);
  const field = screen.getByRole('textbox', { name: t.question });
  fireEvent.change(field, { target: { value: instruction } });
  expect(button(t.send).disabled).toBe(true);
  const image = decode(t.image);
  expect(button(t.send).disabled).toBe(false);
  return { field, image };
}

it.each(LOCALES)(
  'sends a reviewed still only on request and confirms one marked point on the same browser in %s',
  async (locale) => {
    const { calls, current, say, desk, control } = await opened({}, locale, true);
    const t = words[locale].help;
    const { field, image } = await prepare(t);
    expect(field.getAttribute('maxlength')).toBe('500');
    expect(screen.getByText(t.review)).toBeTruthy();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toEqual({ action: 'snapshot', control });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(calls).toHaveLength(2);
    await tap(t.send);
    expect(calls.map((c) => c.route)).toEqual([route, route, route]);
    expect(calls[2]?.body).toEqual({ action: 'assist', control, frame, instruction });
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByAltText(t.image)).toBe(image);
    const marker = screen.getByRole('img', {
      name: fill(t.mark, { ...point, width: 1, height: 1 }),
    });
    expect(marker.getAttribute('viewBox')).toBe('0 0 1 1');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(button(t.clickOnce).disabled).toBe(false);
    expect(calls).toHaveLength(3);
    const confirm = button(t.clickOnce);
    await act(async () => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    expect(calls).toHaveLength(4);
    expect(calls[3]?.body).toEqual({ action: 'click', control, frame });
    expect(screen.getByTitle(words[locale].remote.viewer)).toBe(current);
    expect(current.hasAttribute('inert')).toBe(false);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByText(text)).toBeNull();
    expect(screen.getByText(t.clicked)).toBeTruthy();
    expect(say).not.toHaveBeenCalled();
    expect(desk.kept.read().draft).toBe(site.href);
    for (const privateData of [capture.jpeg, instruction, text, viewer]) {
      expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(privateData);
    }
  },
);

it('allows returning to manual control before sharing without keeping the image or question', async () => {
  const { calls, current } = await opened();
  const t = words.en.help;
  await prepare();
  await tap(t.resume);
  expect(live()).toBe(current);
  expect(current.hasAttribute('inert')).toBe(false);
  expect(screen.queryByRole('img')).toBeNull();
  expect(calls).toHaveLength(2);
  await tap(t.capture);
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: t.question }).value).toBe('');
});

it('does not send a frame if decoding fails', async () => {
  const { calls } = await opened();
  const t = words.en.help;
  await tap(t.capture);
  fireEvent.error(screen.getByAltText(t.image));
  expect(screen.queryByRole('button', { name: t.send })).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(t.unavailable);
  expect(calls).toHaveLength(2);
});

it('drops late advice after returning to manual control', async () => {
  let finish: (answer: TRemoteAnswer) => void = () => {};
  const waiting = new Promise<TRemoteAnswer>((resolve) => {
    finish = resolve;
  });
  const { calls, current } = await opened({ assist: () => waiting });
  const t = words.en.help;
  await prepare();
  await tap(t.send);
  const running = calls.at(-1);
  expect(running?.signal?.aborted).toBe(false);
  await tap(t.resume);
  expect(running?.signal?.aborted).toBe(true);
  await act(async () => finish(answers.assist));
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByText(text)).toBeNull();
  expect(live()).toBe(current);
  expect(current.hasAttribute('inert')).toBe(false);
});

it.each(['no-point', 'outside', 'fractional'] as const)(
  'cannot authorize a click for %s advice',
  async (kind) => {
    const t = words.en.help;
    const { calls } = await opened({
      assist: () => ({
        status: 'advised',
        text,
        ...(kind === 'no-point' ? {} : { point: { x: kind === 'outside' ? 1 : 0.1, y: 0 } }),
      }),
    });
    await prepare();
    await tap(t.send);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.clickOnce })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(calls).toHaveLength(3);
  },
);
it.each(['stale', 'lost'] as const)(
  'drops a %s click without automatic retries',
  async (reason) => {
    const { calls, current } = await opened({
      click: () => {
        if (reason === 'lost') throw new Error('offline');
        return { status: 'stale' };
      },
    });
    const t = words.en.help;
    await prepare();
    await tap(t.send);
    await tap(t.clickOnce);
    expect(screen.getByRole('alert').textContent).toContain(
      reason === 'lost' ? t.uncertain : t.stale,
    );
    expect(current.hasAttribute('inert')).toBe(reason === 'lost');
    expect(screen.queryByRole('button', { name: t.clickOnce })).toBeNull();
    expect(calls).toHaveLength(4);
  },
);

it.each(['busy', 'limit', 'closed', 'unavailable'] as const)(
  'reports %s without retrying the snapshot',
  async (status) => {
    const { calls } = await opened({ snapshot: () => ({ status }) });
    const t = words.en.help;
    await tap(t.capture);
    expect(screen.getByRole('alert').textContent).toContain(
      status === 'unavailable' ? t.captureUncertain : t[status],
    );
    expect(calls).toHaveLength(2);
    await tap(words.en.remote.end);
    expect(calls.at(-1)?.body).toMatchObject({ action: 'stop' });
  },
);

it('keeps manual input paused during a dispatched click and discards delivery after ending', async () => {
  let finish: (reply: TRemoteAnswer) => void = () => {};
  const pending = new Promise<TRemoteAnswer>((resolve) => {
    finish = resolve;
  });
  const { calls, current } = await opened({ click: () => pending });
  const t = words.en.help;
  await prepare();
  await tap(t.send);
  await tap(t.clickOnce);
  expect(screen.queryByRole('button', { name: t.resume })).toBeNull();
  expect(current.hasAttribute('inert')).toBe(true);
  const dispatch = calls.at(-1);
  await tap(words.en.remote.end);
  expect(dispatch?.signal?.aborted).toBe(true);
  expect(calls.at(-1)?.body).toMatchObject({ action: 'stop' });
  await act(async () => finish(answers.click));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText(t.clicked)).toBeNull();
  expect(calls).toHaveLength(5);
});

it('drops a pending review on tab hide and never restores the screenshot', async () => {
  const { calls } = await opened();
  const t = words.en.help;
  await prepare();
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  visibility.mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
  expect(calls.map((call) => (call.body as TRemoteRequest).action)).toEqual([
    'start',
    'snapshot',
    'stop',
  ]);
});

function onlyEnd(iframe: HTMLIFrameElement) {
  const dialog = screen.getByRole('dialog');
  expect(iframe.hasAttribute('inert')).toBe(true);
  expect(dialog.querySelectorAll('button')).toHaveLength(1);
  expect(button(words.en.remote.end).disabled).toBe(false);
}

it('pauses input before dispatch and only offers manual control after a completed snapshot', async () => {
  const t = words.en.help;
  let finish: (reply: TRemoteAnswer) => void = () => {};
  const pending = new Promise<TRemoteAnswer>((resolve) => {
    finish = resolve;
  });
  let pausedAtDispatch = false;
  const { current } = await opened({
    snapshot: () => {
      pausedAtDispatch = live().hasAttribute('inert');
      return pending;
    },
  });
  await tap(t.capture);
  expect(pausedAtDispatch).toBe(true);
  onlyEnd(current);
  await act(async () => finish(answers.snapshot));
  expect(current.hasAttribute('inert')).toBe(true);
  await tap(t.resume);
  expect(current.hasAttribute('inert')).toBe(false);
});

it.each(['snapshot', 'click'] as const)(
  'does not re-enable input after %s times out, even on late success',
  async (action) => {
    const t = words.en.help;
    let finish: (reply: TRemoteAnswer) => void = () => {};
    const pending = new Promise<TRemoteAnswer>((resolve) => {
      finish = resolve;
    });
    const { current, calls } = await opened({ [action]: () => pending });
    if (action === 'click') {
      await prepare();
      await tap(t.send);
    }
    await tap(action === 'snapshot' ? t.capture : t.clickOnce);
    const dispatch = calls.at(-1);
    onlyEnd(current);
    await act(async () => {
      vi.advanceTimersByTime(15_001);
    });
    expect(dispatch?.signal?.aborted).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain(
      action === 'snapshot' ? t.captureUncertain : t.uncertain,
    );
    onlyEnd(current);
    await act(async () => finish(answers[action]));
    onlyEnd(current);
    expect(screen.queryByRole('img')).toBeNull();
    await tap(words.en.remote.end);
    expect(calls.at(-1)?.body).toMatchObject({ action: 'stop' });
  },
);

it('only offers End when the snapshot reply was lost', async () => {
  const { current } = await opened({
    snapshot: () => {
      throw new Error('offline');
    },
  });
  await tap(words.en.help.capture);
  onlyEnd(current);
  expect(screen.getByRole('alert').textContent).toContain(words.en.help.captureUncertain);
});
