// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { UUID } from '../../../shared/remote-browser';
import { readingURL } from '../../../shared/requested-site';
import { RemoteControl } from '../RemoteControl';
import { LOCALES } from '../../../shared/contract';
import { standInBrowser } from '../../app/__tests__/browser';
import { Shell } from '../../app/Shell';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { words } from '../../messages/browser-handoff';
import { words as thread } from '../../messages/thread';
import { BrowserHandoff, ContinueInBrowser } from '../BrowserHandoff';

const site = new URL('https://shop.example.org/login');
const viewer =
  'https://live.browser.run/ui/view?wss=live.browser.run/api/devtools/browser/11111111-1111-4111-8111-111111111111/page/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA?jwt=example.viewer.signature';
const open = { status: 'open', viewer, remainingMs: 12_000 } as const;
const closed = { status: 'closed' } as const;
const route = 'POST /remote-browser';
const button = (name: string) => screen.getByRole('button', { name });
const frame = () => document.querySelector('iframe');
const t = words.en;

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

it('lets the person choose live control without sending a chat message', () => {
  const { calls } = renderOnDesk(<ContinueInBrowser url={site} />);
  expect(button(t.continue)).toBeTruthy();
  fireEvent.click(button('Remote control'));
  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.getByText(site.origin)).toBeTruthy();
  expect(screen.getByText(site.href)).toBeTruthy();
  expect(frame()).toBeNull();
  expect(calls).toEqual([]);
});

const start = async (label = t.remote) => {
  fireEvent.click(button(label.control));
  await act(async () => {
    fireEvent.click(button(label.start));
  });
};

for (const url of [
  site,
  new URL('https://search.naver.com/search.naver?query=weather'),
  new URL('https://www.naver.com/'),
]) {
  it.each(LOCALES)(
    `reviews web access for ${url.hostname} and labels the starting site in %s`,
    async (locale) => {
      const labels = words[locale].remote;
      const { calls } = renderOnDesk(
        <ContinueInBrowser url={url} />,
        {},
        {
          [route]: ({ body }) => ((body as { action: string }).action === 'start' ? open : closed),
        },
        locale,
      );
      fireEvent.click(button(labels.control));
      const review = within(screen.getByRole('dialog'));
      expect(review.getByText(url.href)).toBeTruthy();
      expect(review.queryByRole('list')).toBeNull();
      expect(review.getByText(labels.fresh)).toBeTruthy();
      expect(review.getByText(labels.web)).toBeTruthy();
      expect(review.getByText(labels.originOnly)).toBeTruthy();
      expect(review.getByText(labels.privacy)).toBeTruthy();
      expect(calls).toEqual([]);
      await act(async () => {
        fireEvent.click(button(labels.start));
      });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.body).toEqual({
        action: 'start',
        url: url.href,
        control: expect.any(String),
        network: 'web',
      });
      expect(screen.getByText(labels.startingSite)).toBeTruthy();
      expect(screen.getByText(url.origin)).toBeTruthy();
      expect(frame()?.src).toBe(viewer);
    },
  );
}

it.each(LOCALES)(
  'shows the reviewed host in a private control frame without changing the draft in %s',
  async (locale) => {
    const say = vi.fn();
    const { calls, desk } = renderOnDesk(
      <Shell />,
      { items: [], say },
      { [route]: ({ body }) => ((body as { action: string }).action === 'start' ? open : closed) },
      locale,
    );
    const labels = words[locale];
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: thread[locale].box.label,
    });
    const draft = 'Open ' + site.href;
    fireEvent.change(box, { target: { value: draft } });
    const trigger = button(labels.remote.control);
    trigger.focus();
    fireEvent.click(trigger);
    const review = screen.getByRole('dialog');
    expect(within(review).getByText(site.href)).toBeTruthy();
    expect(within(review).getByText(labels.remote.web)).toBeTruthy();
    expect(within(review).queryByRole('list')).toBeNull();
    expect(within(review).getByText(labels.draft)).toBeTruthy();
    expect(within(review).getByText(labels.remote.privacy)).toBeTruthy();
    expect(document.activeElement).toBe(within(review).getByText(site.origin));
    expect(calls).toEqual([]);
    expect(frame()).toBeNull();
    await act(async () => {
      fireEvent.click(button(labels.remote.start));
    });
    expect(calls).toHaveLength(1);
    const control = (calls[0]?.body as { control: string }).control;
    expect(control).toMatch(/^[0-9a-f-]{36}$/u);
    expect(calls[0]).toMatchObject({
      route,
      body: { action: 'start', url: site.href, control, network: 'web' },
    });
    const current = screen.getByTitle<HTMLIFrameElement>(labels.remote.viewer);
    expect(current.src).toBe(viewer);
    expect(current.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(current.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(screen.getByText(site.origin)).toBeTruthy();
    expect(screen.getByText('0:12')).toBeTruthy();
    act(() => vi.advanceTimersByTime(2_000));
    expect(screen.getByText('0:10')).toBeTruthy();
    expect(document.body.textContent).not.toContain(viewer);
    expect(document.querySelector('a[href*="live.browser.run"]')).toBeNull();
    expect(screen.queryByRole('textbox', { name: /password/i })).toBeNull();
    expect(
      [localStorage, sessionStorage].map((storage) => JSON.stringify(storage)).join(''),
    ).not.toContain(viewer);
    expect(location.href).not.toContain(viewer);
    await act(async () => {
      fireEvent.click(button(labels.remote.end));
    });
    expect(frame()).toBeNull();
    expect(current.getAttribute('src')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({ route, body: { action: 'stop', control } });
    expect(say).not.toHaveBeenCalled();
    expect(box.value).toBe(draft);
    expect(desk.kept.read().draft).toBe(draft);
    expect(document.activeElement).toBe(trigger);
  },
);

it('offers the same explicit control and local alternative from the service sign-in settings', async () => {
  const { calls } = renderOnDesk(<BrowserHandoff />, {}, { [route]: () => open });
  const field = screen.getByLabelText(t.address);
  fireEvent.change(field, { target: { value: site.href } });
  fireEvent.click(button(t.prepare));
  expect(screen.getByRole('link', { name: t.open }).getAttribute('href')).toBe(site.href);
  expect(calls).toEqual([]);
  await start();
  expect(frame()?.src).toBe(viewer);
  fireEvent.change(field, { target: { value: 'https://other.example.org/login' } });
  expect(frame()).toBeNull();
  expect(calls[1]).toMatchObject({ route, body: { action: 'stop' } });
});

it.each(['pagehide', 'hide', 'owner', 'unmount', 'expiry', 'cancel'])(
  'releases the private browser on %s',
  async (cause) => {
    const { calls, unmount, update } = renderOnDesk(
      <ContinueInBrowser url={site} />,
      {},
      { [route]: ({ body }) => ((body as { action: string }).action === 'start' ? open : closed) },
    );
    await start();
    expect(frame()?.src).toBe(viewer);
    await act(async () => {
      switch (cause) {
        case 'pagehide':
          fireEvent(window, new Event('pagehide'));
          break;
        case 'hide':
          vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          fireEvent(document, new Event('visibilitychange'));
          break;
        case 'owner':
          update({ person: 'another' });
          break;
        case 'unmount':
          unmount();
          break;
        case 'expiry':
          vi.advanceTimersByTime(12_001);
          break;
        case 'cancel':
          fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
          break;
      }
    });
    expect(frame()).toBeNull();
    expect(calls).toHaveLength(2);
    expect(calls[1]).toMatchObject({
      route,
      body: { action: 'stop', control: (calls[0]?.body as { control: string }).control },
    });
  },
);

it('ignores a late launch and refuses a duplicate start after cancellation', async () => {
  let finish: (answer: typeof open) => void = () => {};
  const pending = new Promise<typeof open>((resolve) => {
    finish = resolve;
  });
  const { calls } = renderOnDesk(
    <ContinueInBrowser url={site} />,
    {},
    { [route]: ({ body }) => ((body as { action: string }).action === 'start' ? pending : closed) },
  );
  fireEvent.click(button(t.remote.control));
  const trigger = button(t.remote.start);
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(calls).toHaveLength(1);
  expect(screen.getByText(t.remote.starting)).toBeTruthy();
  await act(async () => {
    fireEvent.click(button(t.remote.end));
  });
  expect(calls[1]).toMatchObject({ route, body: { action: 'stop' } });
  await act(async () => finish(open));
  expect(frame()).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(calls.filter(({ body }) => (body as { action: string }).action === 'start')).toHaveLength(
    1,
  );
});

it.each(['busy', 'unavailable', 'limit'] as const)(
  'explains %s and offers a local browser',
  async (status) => {
    const { calls } = renderOnDesk(
      <ContinueInBrowser url={site} />,
      {},
      { [route]: () => ({ status }) },
    );
    await start();
    expect(screen.getByRole('alert').textContent).toContain(t.remote[status]);
    expect(frame()).toBeNull();
    expect(screen.getByRole('link', { name: t.visit }).getAttribute('href')).toBe(site.href);
    expect(calls).toHaveLength(1);
  },
);

it('discards an unsafe viewer and requests immediate closure', async () => {
  const { calls } = renderOnDesk(
    <ContinueInBrowser url={site} />,
    {},
    {
      [route]: ({ body }) =>
        (body as { action: string }).action === 'start'
          ? { ...open, viewer: 'https://malicious.example/' }
          : closed,
    },
  );
  await start();
  expect(frame()).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(t.remote.unavailable);
  expect(calls[1]).toMatchObject({ route, body: { action: 'stop' } });
});

it('removes the frame immediately and explains an uncertain stop without claiming success', async () => {
  renderOnDesk(
    <ContinueInBrowser url={site} />,
    {},
    {
      [route]: ({ body }) =>
        (body as { action: string }).action === 'start' ? open : { status: 'unavailable' },
    },
  );
  await start();
  await act(async () => {
    fireEvent.click(button(t.remote.end));
  });
  expect(frame()).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(t.remote.uncertain);
});

it.each(['https://shop.example.org/checkout', 'https://desk.robota.io/'])(
  'keeps %s in the local flow',
  (url) => {
    const { calls } = renderOnDesk(<ContinueInBrowser url={new URL(url)} />);
    expect(screen.queryByRole('button', { name: t.remote.control })).toBeNull();
    expect(button(t.continue)).toBeTruthy();
    expect(calls).toEqual([]);
  },
);

it('does not close the next review when the old stop settles after returning to this tab', async () => {
  let finish: (answer: typeof closed) => void = () => {};
  const pending = new Promise<typeof closed>((resolve) => {
    finish = resolve;
  });
  const { calls } = renderOnDesk(
    <ContinueInBrowser url={site} />,
    {},
    { [route]: ({ body }) => ((body as { action: string }).action === 'start' ? open : pending) },
  );
  await start();
  fireEvent.click(button(t.remote.end));
  expect(frame()).toBeNull();
  fireEvent(window, new Event('pagehide'));
  fireEvent.click(button(t.remote.control));
  expect(button(t.remote.start)).toBeTruthy();
  await act(async () => finish(closed));
  expect(button(t.remote.start)).toBeTruthy();
  expect(calls).toHaveLength(2);
});

it('does not display an expired viewer delivered after a slow launch', async () => {
  const { calls } = renderOnDesk(
    <ContinueInBrowser url={site} />,
    {},
    {
      [route]: ({ body }) => {
        if ((body as { action: string }).action === 'stop') return closed;
        vi.advanceTimersByTime(open.remainingMs);
        return open;
      },
    },
  );
  await start();
  expect(frame()).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(t.remote.unavailable);
  expect(calls[1]).toMatchObject({ route, body: { action: 'stop' } });
});

it('tries to stop the same control when a launch response is lost', async () => {
  const { calls } = renderOnDesk(
    <ContinueInBrowser url={site} />,
    {},
    {
      [route]: ({ body }) => {
        if ((body as { action: string }).action === 'stop') return closed;
        throw new Error('network');
      },
    },
  );
  await start();
  expect(frame()).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain(t.remote.unavailable);
  expect(calls[1]).toMatchObject({
    route,
    body: { action: 'stop', control: (calls[0]?.body as { control: string }).control },
  });
});

const reading = (focus: 'love' | 'daily', url = readingURL()) => (
  <RemoteControl url={url} reading={focus} address={<strong>{url.href}</strong>} local="Local" />
);

const click = async (label: string) => {
  await act(async () => {
    fireEvent.click(button(label));
  });
};

const seen = { status: 'interpreted', text: 'From the visible result only' } as const;

for (const scope of ['person', 'service'] as const) {
  it.each(LOCALES)(
    'explains the ' + scope + ' launch limit and daily reset in %s',
    async (locale) => {
      const labels = words[locale].remote;
      const { calls } = renderOnDesk(
        scope === 'person' ? <ContinueInBrowser url={site} /> : reading('love'),
        {},
        { [route]: () => ({ status: 'limit', scope }) },
        locale,
      );
      if (scope === 'person') await start(labels);
      else await click(labels.readingStart);
      const alert = screen.getByRole('alert').textContent;
      expect(alert).toContain(locale === 'ko' ? '09:00' : '00:00 UTC');
      if (scope === 'person') expect(alert).toBe(labels.personLimit.replace('{count}', '12'));
      else {
        expect(alert).toBe(labels.serviceLimit);
        expect(alert).not.toContain('12');
        expect(alert).not.toContain('40');
      }
      expect(frame()).toBeNull();
      expect(calls).toHaveLength(1);
    },
  );
}

it.each(LOCALES)(
  'opens the disclosed query once and reads only a chosen frame in %s',
  async (locale) => {
    const focus = locale === 'ko' ? 'love' : 'daily';
    const labels = words[locale].remote;
    const { calls, update } = renderOnDesk(
      reading(focus),
      {},
      {
        [route]: ({ body }) => {
          const action = (body as { action: string }).action;
          return action === 'start' ? open : action === 'interpret' ? seen : closed;
        },
      },
      locale,
    );
    const query = readingURL().searchParams.get('query');
    expect(document.body.textContent).toContain('search.naver.com');
    expect(document.body.textContent).toContain(query);
    expect(document.body.textContent).not.toContain(encodeURIComponent(query ?? ''));
    expect(screen.getByText(labels.readingNotice)).toBeTruthy();
    expect(calls).toEqual([]);
    await click(labels.readingStart);
    const first = calls[0]?.body as { control: string };
    expect(first).toEqual({
      action: 'start',
      control: expect.any(String),
      network: 'web',
      url: readingURL().href,
    });
    const tab = frame();
    if (!tab) throw new Error('No live tab');
    const label = focus === 'love' ? labels.readLove : labels.readDaily;
    const heading = focus === 'love' ? labels.loveTitle : labels.dailyTitle;
    const panel = within(screen.getByRole('region', { name: heading }));
    expect(panel.getByRole('button', { name: label, description: labels.readingShare })).toBe(
      button(label),
    );
    expect(screen.getByRole('timer', { name: labels.remaining }).textContent).toBe('0:12');
    expect(button(label).getAttribute('aria-disabled')).toBe('true');
    await click(label);
    expect(calls).toHaveLength(1);
    fireEvent.load(tab);
    fireEvent.load(tab);
    expect(calls).toHaveLength(1);
    expect(screen.getByText(labels.readingShare)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: words[locale].task.start })).toBeNull();
    await click(label);
    expect(calls[1]?.body).toEqual({
      action: 'interpret',
      focus,
      control: first.control,
      locale,
      ticket: expect.stringMatching(UUID),
    });
    expect(frame()).toBe(tab);
    expect(panel.getByText(seen.text)).toBeTruthy();
    expect(panel.getByText(labels.readingShare)).toBeTruthy();
    expect(panel.queryByText(labels.dateManual)).toBeNull();
    await click(labels.end);
    expect(frame()).toBeNull();
    expect(calls[2]?.body).toEqual({ action: 'stop', control: first.control });
    expect(screen.getByText(seen.text)).toBeTruthy();
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain(seen.text);
    update({ person: 'another' });
    expect(screen.queryByText(seen.text)).toBeNull();
    expect(calls).toHaveLength(3);
  },
);

it('refuses a mismatched address before any reading can be opened', () => {
  const { calls } = renderOnDesk(
    reading('love', new URL('https://search.naver.com/search.naver?query=other')),
  );
  expect(screen.queryByRole('button')).toBeNull();
  expect(calls).toEqual([]);
});

for (const locale of LOCALES) {
  const labels = words[locale];
  it.each([
    ['incomplete', labels.remote.readingIncomplete],
    ['rejected', labels.remote.readingRejected],
    ['model', labels.remote.readingFailed],
    [undefined, labels.help.unavailable],
  ] as const)('retains the tab on %s reading failure in ' + locale, async (reason, message) => {
    const { calls } = renderOnDesk(
      reading('love'),
      {},
      {
        [route]: ({ body }) => {
          const action = (body as { action: string }).action;
          if (action === 'interpret') return { status: 'unavailable', reason };
          return action === 'start' ? open : closed;
        },
      },
      locale,
    );
    await click(labels.remote.readingStart);
    const tab = frame();
    if (!tab) throw new Error('No live tab');
    fireEvent.load(tab);
    await click(labels.remote.readLove);
    expect(screen.getByRole('alert').textContent).toBe(message);
    expect(frame()).toBe(tab);
    expect(calls).toHaveLength(2);
    await click(labels.remote.end);
  });
}

it('retains the same result page on missing evidence and clears a previous interpretation', async () => {
  let results = 0;
  const { calls } = renderOnDesk(
    reading('love'),
    {},
    {
      [route]: ({ body }) => {
        const action = (body as { action: string }).action;
        if (action === 'interpret') return results++ ? { status: 'noResult' } : seen;
        return action === 'start' ? open : closed;
      },
    },
  );
  await click(t.remote.readingStart);
  const tab = frame();
  if (!tab) throw new Error('No live tab');
  fireEvent.load(tab);
  await click(t.remote.readLove);
  expect(screen.getByText(seen.text)).toBeTruthy();
  await click(t.remote.readLove);
  expect(calls[2]?.body).not.toEqual(calls[1]?.body);
  expect(screen.getByText(t.remote.noResult)).toBeTruthy();
  expect(screen.queryByText(seen.text)).toBeNull();
  expect(frame()).toBe(tab);
  await click(t.remote.end);
  expect(screen.queryByText(seen.text)).toBeNull();
  expect(calls).toHaveLength(4);
});

it('does not replay or display an interpretation after the viewer closes', async () => {
  let finish: (answer: typeof seen) => void = () => {};
  const pending = new Promise<typeof seen>((resolve) => {
    finish = resolve;
  });
  const { calls } = renderOnDesk(
    reading('love'),
    {},
    {
      [route]: ({ body }) => {
        const action = (body as { action: string }).action;
        return action === 'start' ? open : action === 'interpret' ? pending : closed;
      },
    },
  );
  await click(t.remote.readingStart);
  const tab = frame();
  if (!tab) throw new Error('No live tab');
  fireEvent.load(tab);
  await click(t.remote.readLove);
  expect(button(t.remote.readLove).getAttribute('aria-disabled')).toBe('true');
  await click(t.remote.readLove);
  expect(calls).toHaveLength(2);
  expect(tab.hasAttribute('inert')).toBe(true);
  await click(t.remote.end);
  await click(t.remote.readingStart);
  await act(async () => finish(seen));
  expect(screen.queryByText(seen.text)).toBeNull();
  expect(calls).toHaveLength(4);
});

it('locks input on a lost reply and ignores an interpretation that arrives after timeout', async () => {
  let finish: (answer: typeof seen) => void = () => {};
  const pending = new Promise<typeof seen>((resolve) => {
    finish = resolve;
  });
  const { calls } = renderOnDesk(
    reading('daily'),
    {},
    {
      [route]: ({ body }) => {
        const action = (body as { action: string }).action;
        return action === 'start'
          ? { ...open, remainingMs: 90_000 }
          : action === 'interpret'
            ? pending
            : closed;
      },
    },
  );
  await click(t.remote.readingStart);
  const tab = frame();
  if (!tab) throw new Error('No live tab');
  fireEvent.load(tab);
  await click(t.remote.readDaily);
  await act(async () => vi.advanceTimersByTimeAsync(45_001));
  await act(async () => finish(seen));
  expect(screen.getByRole('alert').textContent).toBe(t.help.captureUncertain);
  expect(screen.queryByText(seen.text)).toBeNull();
  expect(tab.hasAttribute('inert')).toBe(true);
  expect(button(t.remote.readDaily).getAttribute('aria-disabled')).toBe('true');
  await click(t.remote.end);
  expect(calls).toHaveLength(3);
});

it('forgets the temporary reply if the person leaves and comes back', async () => {
  const { calls } = renderOnDesk(
    reading('love'),
    {},
    {
      [route]: ({ body }) => {
        const action = (body as { action: string }).action;
        return action === 'start' ? open : action === 'interpret' ? seen : closed;
      },
    },
  );
  await click(t.remote.readingStart);
  const tab = frame();
  if (!tab) throw new Error('No live tab');
  fireEvent.load(tab);
  await click(t.remote.readLove);
  await click(t.remote.end);
  expect(screen.getByText(seen.text)).toBeTruthy();
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  visibility.mockReturnValue('hidden');
  fireEvent(document, new Event('visibilitychange'));
  visibility.mockReturnValue('visible');
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.queryByText(seen.text)).toBeNull();
  expect(calls).toHaveLength(3);
});
