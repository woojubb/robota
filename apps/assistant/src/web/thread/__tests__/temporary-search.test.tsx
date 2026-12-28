// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { LIMITS, LOCALES, TEMPORARY_SEARCH_TERMS, type TLocale } from '../../../shared/contract';
import { staticPath } from '../../../shared/static-pages';
import { standInBrowser } from '../../app/__tests__/browser';
import { go } from '../../app/address';
import { CallError } from '../../app/client';
import { Shell } from '../../app/Shell';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { words } from '../../messages/thread';

const route = 'POST /temporary-search';
const result = {
  title: 'Sample page',
  url: 'https://example.org/path',
  description: 'A temporary snippet.',
};
const answer = { results: [result] };
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const type = (value: string) =>
  fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
const t = words.en.temporary;

beforeEach(() => {
  dialogGaps();
  standInBrowser();
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/app');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(locale: TLocale = 'en') {
  const labels = words[locale].temporary;
  fireEvent.click(button(labels.title));
  const form = within(screen.getByRole('dialog', { name: labels.title }));
  return {
    input: form.getByRole<HTMLInputElement>('searchbox', { name: labels.label }),
    agreement: form.getByRole<HTMLInputElement>('checkbox', { name: labels.agree }),
    submit: button(labels.submit),
    panel: form,
  };
}

async function search() {
  const { agreement, submit } = open();
  type('quiet park');
  fireEvent.click(agreement);
  await act(async () => void fireEvent.click(submit));
}

it('requires an explicit capability and drops an open search if it goes away', () => {
  const { update } = renderOnDesk(<Shell />);
  expect(screen.queryByRole('button', { name: t.title })).toBeNull();
  update({ temporarySearch: true });
  open();
  update({ temporarySearch: false });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(LOCALES)(
  'requires explicit consent and keeps results out of the conversation in %s',
  async (locale) => {
    const say = vi.fn();
    const { made } = renderOnDesk(
      <Shell />,
      { temporarySearch: true, say },
      { [route]: () => answer },
      locale,
    );
    const labels = words[locale].temporary;
    const draft = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: words[locale].box.label,
    });
    fireEvent.change(draft, { target: { value: 'private draft' } });
    const { input, agreement, submit, panel } = open(locale);
    expect(document.activeElement).toBe(input);
    expect(input.maxLength).toBe(LIMITS.temporarySearchChars);
    expect(input.autocomplete).toBe('off');
    expect(input.name).toBe('');
    expect(agreement.checked).toBe(false);
    expect(panel.getByRole('link', { name: labels.terms }).getAttribute('href')).toBe(
      staticPath('terms', locale),
    );
    expect(panel.getByRole('link', { name: labels.restrictions }).getAttribute('href')).toBe(
      'https://api-dashboard.search.brave.com/terms-of-service',
    );
    type(' quiet park ');
    expect(submit.disabled).toBe(true);
    fireEvent.submit(panel.getByRole('search'));
    expect(made(route)).toHaveLength(0);
    fireEvent.click(agreement);
    expect(made(route)).toHaveLength(0);
    await act(async () => void fireEvent.click(submit));
    expect(made(route).map(({ body }) => body)).toEqual([
      { query: 'quiet park', terms: TEMPORARY_SEARCH_TERMS },
    ]);
    expect(panel.getByText(result.description)).toBeTruthy();
    expect(draft.value).toBe('private draft');
    expect(say).not.toHaveBeenCalled();
    expect(location.href).toMatch(/\/app$/u);
    expect(JSON.stringify([localStorage, sessionStorage, history.state])).not.toMatch(
      /quiet park|temporary snippet/u,
    );
    fireEvent.click(button(labels.close));
    expect(screen.queryByText(result.description)).toBeNull();
    const again = open(locale);
    expect(again.input.value).toBe('');
    expect(again.agreement.checked).toBe(false);
    expect(screen.queryByText(result.description)).toBeNull();
  },
);

it('uses safe links and renders untrusted titles and descriptions as text', async () => {
  const title = '<script>bad()</script>';
  const description = '<img src="https://example.org/track">';
  renderOnDesk(
    <Shell />,
    { temporarySearch: true },
    {
      [route]: () => ({
        results: [result, { title, description, url: 'javascript:bad()' }],
      }),
    },
  );
  await search();
  const dialog = screen.getByRole('dialog');
  const link = within(dialog).getByRole('link', { name: /Sample page/u });
  expect(link.getAttribute('href')).toBe(result.url);
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toContain('noreferrer');
  expect(within(dialog).getByText(title).closest('a')).toBeNull();
  expect(within(dialog).getByText(description)).toBeTruthy();
  expect(dialog.querySelector('img,script')).toBeNull();
  fireEvent.click(screen.getByRole('checkbox'));
  expect(screen.queryByText(description)).toBeNull();
});

it.each(['pagehide', 'navigation', 'person', 'escape'])(
  'forgets the search on %s',
  async (action) => {
    const { update } = renderOnDesk(
      <Shell />,
      { temporarySearch: true },
      { [route]: () => answer },
    );
    await search();
    expect(screen.getByText(result.description)).toBeTruthy();
    if (action === 'pagehide') act(() => void window.dispatchEvent(new Event('pagehide')));
    if (action === 'navigation') act(() => go('/app?at=42'));
    if (action === 'person') update({ person: 'p2' });
    if (action === 'escape') fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(open().input.value).toBe('');
    expect(screen.queryByText(result.description)).toBeNull();
  },
);

it('cancels on edits and close, with no duplicate submission or late results', async () => {
  let finish!: (result: typeof answer) => void;
  const pending = new Promise<typeof answer>((resolve) => {
    finish = resolve;
  });
  const { made } = renderOnDesk(<Shell />, { temporarySearch: true }, { [route]: () => pending });
  await search();
  fireEvent.submit(screen.getByRole('search'));
  expect(made(route)).toHaveLength(1);
  type('other question');
  expect(made(route)[0].signal?.aborted).toBe(true);
  fireEvent.click(button(t.submit));
  fireEvent.click(button(t.close));
  expect(made(route)[1].signal?.aborted).toBe(true);
  open();
  await act(async () => finish(answer));
  expect(screen.queryByText(result.description)).toBeNull();
});

it.each(['invalid', 'person_daily_limit', 'service_daily_limit', 'unavailable'] as const)(
  'surfaces %s without retrying',
  async (code) => {
    const { made } = renderOnDesk(
      <Shell />,
      { temporarySearch: true },
      {
        [route]: () => Promise.reject(new CallError(code)),
      },
    );
    await search();
    expect(screen.getByRole('alert').textContent).toBe(code === 'unavailable' ? t.failed : t[code]);
    expect(made(route)).toHaveLength(1);
  },
);
