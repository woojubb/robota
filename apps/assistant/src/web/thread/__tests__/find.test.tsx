// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { IThreadMatch } from '../../../shared/contract';
import { standInBrowser } from '../../app/__tests__/browser';
import { item } from '../../app/__tests__/person';
import { Shell } from '../../app/Shell';
import { fill } from '../../app/words';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { words } from '../../messages/thread';
import korean from './__fixtures__/korean.json';

const match: IThreadMatch = {
  pos: 3, text: 'Our train tickets arrive tomorrow.', who: 'person', at: '2026-12-19T00:41:00Z',
};
const route = 'POST /thread/search';
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });

beforeEach(() => {
  dialogGaps();
  standInBrowser();
  localStorage.clear();
  history.replaceState(null, '', '/app');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  const trigger = button('Find in conversation');
  trigger.focus();
  fireEvent.click(trigger);
  const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Words to find' });
  expect(document.activeElement).toBe(input);
  return { trigger, input };
}
const type = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } });
const search = () => act(async () => void fireEvent.click(button('Find')));

it('opens an unloaded message at its position without putting the query into the address or sending a prompt', async () => {
  const loadOlder = vi.fn();
  const say = vi.fn();
  const { made, update } = renderOnDesk(
    <Shell />,
    { items: [item(80)], more: true, from: 80, loadOlder, say },
    { [route]: () => ({ matches: [match] }) },
  );
  open();
  expect(button('Find').disabled).toBe(true);
  type(' train tickets ');
  expect(made(route)).toHaveLength(0);
  await search();
  expect(made(route)).toMatchObject([{ body: { text: 'train tickets' } }]);
  const found = button(/train tickets/u);
  expect(found.querySelector('mark')?.textContent).toBe('train tickets');
  expect(found.textContent).toContain('You');
  expect(found.textContent).toContain('9:41');
  fireEvent.click(found);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(location.search).toBe('?at=3');
  expect(loadOlder).toHaveBeenCalledWith(3);
  update({ items: [item(3, match), item(80)], from: 0, more: false });
  expect(document.activeElement?.textContent).toContain(match.text);
  expect(say).not.toHaveBeenCalled();
  expect(JSON.stringify(localStorage)).not.toContain('train tickets');
});

it('turns a found request into an editable reminder using the whole message only after loading it', async () => {
  const editEntry = vi.fn();
  const say = vi.fn();
  const { update, made } = renderOnDesk(
    <Shell />,
    { items: [item(80)], from: 80, more: true, editEntry, say, loadOlder: vi.fn() },
    { [route]: () => ({ matches: [{ ...match, text: '…train tickets…' }] }) },
  );
  open();
  type('train');
  await search();
  fireEvent.click(button(/train tickets/u));
  expect(editEntry).not.toHaveBeenCalled();
  const text = 'Check  train tickets\n' + '🚆'.repeat(130);
  update({ items: [item(3, { ...match, text }), item(80)], more: false, from: 0 });
  expect(screen.getAllByRole('button', { name: /^Schedule /u })).toHaveLength(1);
  fireEvent.click(button(/^Schedule /u));
  expect(editEntry).toHaveBeenCalledExactlyOnceWith({
    kind: 'remind', title: 'Check train tickets ' + '🚆'.repeat(130),
  });
  expect(say).not.toHaveBeenCalled();
  expect(made('POST /agenda')).toEqual([]);
  expect(JSON.stringify(localStorage)).not.toContain('train tickets');
});

it('never marks a different message when the original disappears before its page loads', async () => {
  const { update } = renderOnDesk(
    <Shell />,
    { items: [item(80)], more: true, from: 80 },
    { [route]: () => ({ matches: [match] }) },
  );
  open();
  type('train');
  await search();
  fireEvent.click(button(/train tickets/u));
  update({ items: [item(4), item(80)], more: false, from: 0 });
  expect(document.querySelector('[data-found]')).toBeNull();
  expect(screen.getByText('This message is no longer available.')).toBeTruthy();
});

it('closes a filled search field on Escape and returns focus without a request', () => {
  const { made } = renderOnDesk(<Shell />);
  const { input, trigger } = open();
  type('tickets');
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true });
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(made(route)).toEqual([]);
});

it('drops an obsolete answer on edit, deletion and cancellation, even if the service replies late', async () => {
  let finish!: (value: { matches: IThreadMatch[] }) => void;
  const answer = () => new Promise<{ matches: IThreadMatch[] }>((resolve) => { finish = resolve; });
  const { update } = renderOnDesk(<Shell />, { rev: 1 }, { [route]: answer });
  const { trigger } = open();
  type('train');
  await search();
  const old = finish;
  type('tickets');
  await search();
  await act(async () => old({ matches: [match] }));
  expect(screen.queryByRole('button', { name: /train tickets/u })).toBeNull();
  await act(async () => finish({ matches: [match] }));
  expect(button(/train tickets/u)).toBeTruthy();
  update({ rev: 2 });
  expect(screen.queryByRole('button', { name: /train tickets/u })).toBeNull();
  expect(screen.getByText(/conversation changed/iu)).toBeTruthy();
  await search();
  update({ rev: 3 });
  await act(async () => finish({ matches: [match] }));
  expect(screen.queryByRole('button', { name: /train tickets/u })).toBeNull();
  await search();
  fireEvent.click(button('Close'));
  expect(document.activeElement).toBe(trigger);
  await act(async () => finish({ matches: [match] }));
  expect(open().input.value).toBe('');
  expect(screen.queryByRole('button', { name: /train tickets/u })).toBeNull();
});

it('highlights the exact accented place name after a dotted capital', async () => {
  renderOnDesk(<Shell />, {}, {
    [route]: () => ({ matches: [{ ...match, text: 'İzmir or Évry?' }] }),
  });
  open();
  type('Évry');
  await search();
  expect(button(/İzmir/u).querySelector('mark')?.textContent).toBe('Évry');
});

it('shows the newest results in Korean as plain text and explains the limit', async () => {
  const t = words.ko.find;
  const matches = Array.from({ length: 20 }, (_, index) => ({
    ...match, pos: 21 - index, text: `<a> ${korean.composed} </a>`,
  }));
  renderOnDesk(<Shell />, {}, { [route]: () => ({ matches }) }, 'ko');
  fireEvent.click(button(t.title));
  type(korean.composed);
  await act(async () => void fireEvent.click(button(t.submit)));
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(fill(t.limit, { count: 20 }))).toBeTruthy();
  expect(dialog.getAllByText(korean.composed)).toHaveLength(20);
  expect(dialog.queryByRole('link')).toBeNull();
});

it('distinguishes a failed search from no matches and lets the person try again', async () => {
  let failed = true;
  renderOnDesk(<Shell />, {}, {
    [route]: () => {
      if (failed) throw new Error('private error');
      return { matches: [] };
    },
  });
  open();
  type('travel');
  await search();
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByRole('alert').textContent).toMatch(/try again/iu);
  failed = false;
  await search();
  expect(dialog.getByText(/No matching messages/u)).toBeTruthy();
  expect(dialog.queryByRole('alert')).toBeNull();
});
