// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITS, type IAgentView, type IKnowledgeView } from '../../shared/contract';
import en from '../messages/en.json';
import { useDraft } from '../site/app/drafts';
import { KnowledgeTab } from '../site/app/KnowledgeTab';
import { createWords, WordsContext } from '../words';
import { agentView, browserGaps, fakeApi, held, refusal } from './fake-api';

const entry = (part: Partial<IKnowledgeView>): IKnowledgeView => ({
  id: 'k1',
  title: 'Opening hours',
  chars: 40,
  updatedAt: '2026-12-03T12:00:00.000Z',
  ...part,
});
const page = 'https://example.com/hours';
const hours = entry({});
const prices = entry({ id: 'k2', title: 'Prices' });
const imported = entry({ id: 'k3', title: 'Our page', sourceUrl: page, cut: true });

function Page({ start }: { start: IAgentView }) {
  const [agent, setAgent] = useState(start);
  return (
    <KnowledgeTab agent={agent} onChange={(change) => setAgent((now) => ({ ...now, ...change }))} />
  );
}
const words = createWords('en', en, {
  zone: 'UTC',
  now: () => Date.parse('2026-12-19T12:00:00.000Z'),
});
const open = (knowledge: IKnowledgeView[] = [hours, prices]) =>
  render(
    <WordsContext value={words}>
      <Page start={agentView({ knowledge })} />
    </WordsContext>,
  );
const inputs = (label: string) => screen.getAllByLabelText<HTMLTextAreaElement>(label);
const add = (label: string) => inputs(label)[0]!;
const write = (element: Element, value: string) => fireEvent.change(element, { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const answers = {
  'GET /agents/a1/knowledge/k1': () => ({ ...hours, text: 'Open at nine.' }),
  'GET /agents/a1/knowledge/k2': () => ({ ...prices, text: 'Two coins.' }),
};

describe('KnowledgeTab', () => {
  beforeEach(() => {
    browserGaps();
    sessionStorage.clear();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('keeps both changes when the title and text are edited before the next render', () => {
    open();
    const text = add(en.knowledge.entryText);
    const title = add(en.knowledge.entryTitle);
    const { result } = renderHook(() => useDraft('a1/knowledge/new'));
    act(() => {
      result.current[1]({ title: '', text: 'Behind the house.', way: 'write', url: '' });
      write(title, 'Parking');
    });
    expect(text.value).toBe('Behind the house.');
    expect(title.value).toBe('Parking');
  });

  it('keeps what is being written while the page is left, until it is saved', async () => {
    const api = fakeApi(answers);
    open();
    write(add(en.knowledge.entryTitle), 'Parking');
    write(add(en.knowledge.entryText), 'Behind the house.');
    cleanup();

    open();
    expect(add(en.knowledge.entryTitle).value).toBe('Parking');
    expect(add(en.knowledge.entryText).value).toBe('Behind the house.');
    api.answers['POST /agents/a1/knowledge'] = () => entry({ id: 'k9', title: 'Parking' });
    press(en.knowledge.add);
    await screen.findByText(/was added/u);
    expect(sessionStorage).toHaveLength(0);
  });

  it('keeps what is written after coming back while an entry is still being added', async () => {
    const answer = held<IKnowledgeView>();
    fakeApi({ ...answers, 'POST /agents/a1/knowledge': () => answer.promise });
    open();
    write(add(en.knowledge.entryTitle), 'Parking');
    write(add(en.knowledge.entryText), 'Behind the house.');
    press(en.knowledge.add);
    cleanup();
    open();
    write(add(en.knowledge.entryText), 'Behind the house, two spots.');
    await act(async () => answer.settle(entry({ id: 'k9', title: 'Parking' })));
    expect(add(en.knowledge.entryText).value).toBe('Behind the house, two spots.');
  });

  it('forgets it when it is discarded', () => {
    fakeApi(answers);
    open();
    write(add(en.knowledge.entryText), 'Behind the house.');
    press(en.knowledge.discard);
    expect(add(en.knowledge.entryText).value).toBe('');
    expect(sessionStorage).toHaveLength(0);
  });

  it('keeps an entry that is being changed when another one is opened, and after the page was left', async () => {
    const api = fakeApi(answers);
    open();
    press(`${en.knowledge.edit}: Opening hours`);
    write(await screen.findByDisplayValue('Open at nine.'), 'Open at ten.');
    press(`${en.knowledge.edit}: Prices`);
    await screen.findByDisplayValue('Two coins.');
    expect(screen.getByDisplayValue('Open at ten.')).toBeTruthy();
    cleanup();

    open();
    const changed = screen.getByDisplayValue('Open at ten.');
    // The other one was only looked at.
    expect(screen.queryByDisplayValue('Two coins.')).toBeNull();
    const form = within(changed.closest('form')!);
    api.answers['PUT /agents/a1/knowledge/k1'] = () => hours;
    const save = form.getByRole<HTMLButtonElement>('button', { name: en.agent.save });
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByDisplayValue('Open at ten.')).toBeNull());
    expect(api.sent('PUT', '/agents/a1/knowledge/k1')).toEqual([
      { title: 'Opening hours', text: 'Open at ten.' },
    ]);
    expect(sessionStorage).toHaveLength(0);
  });

  describe('with changes to an entry that was saved elsewhere meanwhile', () => {
    const later = { ...hours, updatedAt: '2026-12-05T12:00:00.000Z' };
    const saved = { ...later, title: 'Hours', text: 'Open at eight.' };
    const begin = async () => {
      const api = fakeApi(answers);
      open();
      press(`${en.knowledge.edit}: Opening hours`);
      write(await screen.findByDisplayValue('Open at nine.'), 'Open at ten.');
      return api;
    };
    const put = 'PUT /agents/a1/knowledge/k1';

    it('shows both texts when one comes back, and saves over the other only when told to', async () => {
      const api = await begin();
      cleanup();
      api.answers['GET /agents/a1/knowledge/k1'] = () => saved;
      api.answers[put] = () => later;
      open([later, prices]);
      await screen.findByText(/was changed elsewhere.*Dec 5/u);
      expect(screen.getByText('Open at eight.')).toBeTruthy();
      expect(screen.getByDisplayValue('Open at ten.')).toBeTruthy();
      const save = () => screen.queryByRole<HTMLButtonElement>('button', { name: en.agent.save });
      expect(save()).toBeNull();
      const keep = screen.getByRole('button', { name: en.knowledge.keepMine });
      fireEvent.click(keep);
      expect(screen.queryByText('Open at eight.')).toBeNull();
      // Choosing is not saving: a button that became the other one under the click would send the form.
      expect(save()).not.toBe(keep);
      fireEvent.click(save()!);
      await waitFor(() =>
        expect(api.sent('PUT', '/agents/a1/knowledge/k1')).toEqual([
          { title: 'Opening hours', text: 'Open at ten.' },
        ]),
      );
    });

    it('lets the saved text stand', async () => {
      const api = await begin();
      cleanup();
      api.answers['GET /agents/a1/knowledge/k1'] = () => saved;
      open([later, prices]);
      await screen.findByText(/was changed elsewhere/u);
      press(en.knowledge.takeSaved);
      expect(screen.queryByDisplayValue('Open at ten.')).toBeNull();
      expect(sessionStorage.getItem('desk-drafts')).toBeNull();
      expect(api.sent('PUT', '/agents/a1/knowledge/k1')).toEqual([]);
    });

    it('takes the same text for its own save, whose answer was lost', async () => {
      const api = await begin();
      // It arrived, and only the answer did not.
      api.answers[put] = () => Promise.reject(new TypeError('network'));
      press(en.agent.save);
      await screen.findByText(en.errors.offline);
      const own = { ...later, text: 'Open at ten.' };
      api.answers['GET /agents/a1/knowledge/k1'] = () => own;
      press(en.agent.save);
      await waitFor(() => expect(screen.queryByDisplayValue('Open at ten.')).toBeNull());
      expect(screen.queryByText(/was changed elsewhere/u)).toBeNull();
      expect(sessionStorage.getItem('desk-drafts')).toBeNull();
      expect(api.sent('PUT', '/agents/a1/knowledge/k1')).toHaveLength(1);
    });

    it('also when one comes back to it, and when more was written since', async () => {
      const api = await begin();
      cleanup();
      // The server keeps no spaces at the end of a line, nor two blank lines.
      api.answers['GET /agents/a1/knowledge/k1'] = () => ({ ...later, text: 'Open at ten. ' });
      open([later, prices]);
      await waitFor(() => expect(screen.queryByDisplayValue('Open at ten.')).toBeNull());
      expect(sessionStorage.getItem('desk-drafts')).toBeNull();
      cleanup();

      const again = await begin();
      again.answers[put] = () => Promise.reject(new TypeError('network'));
      press(en.agent.save);
      await screen.findByText(en.errors.offline);
      again.answers['GET /agents/a1/knowledge/k1'] = () => ({ ...later, text: 'Open at ten.' });
      again.answers[put] = () => later;
      write(screen.getByDisplayValue('Open at ten.'), 'Open at eleven.');
      press(en.agent.save);
      await waitFor(() =>
        expect(again.sent('PUT', '/agents/a1/knowledge/k1').at(-1)).toMatchObject({
          text: 'Open at eleven.',
        }),
      );
      expect(screen.queryByText(/was changed elsewhere/u)).toBeNull();
    });

    it('finds out before it saves, also while the page stayed open', async () => {
      const api = await begin();
      api.answers['GET /agents/a1/knowledge/k1'] = () => saved;
      api.answers[put] = () => later;
      press(en.agent.save);
      await screen.findByText(/was changed elsewhere/u);
      expect(screen.getByText('Open at eight.')).toBeTruthy();
      expect(api.sent('PUT', '/agents/a1/knowledge/k1')).toEqual([]);
    });
  });

  it('offers what was written to an entry that is gone as a new one, or to drop it', async () => {
    const api = fakeApi(answers);
    const begin = async () => {
      open();
      press(`${en.knowledge.edit}: Opening hours`);
      write(await screen.findByDisplayValue('Open at nine.'), 'Open at ten.');
      cleanup();
      open([prices]);
      await screen.findByText(en.knowledge.lost);
      expect(screen.getByDisplayValue('Open at ten.')).toBeTruthy();
    };
    await begin();
    press(en.knowledge.drop);
    expect(screen.queryByText(en.knowledge.lost)).toBeNull();
    expect(sessionStorage.getItem('desk-drafts')).toBeNull();
    cleanup();

    await begin();
    api.answers['POST /agents/a1/knowledge'] = () => entry({ id: 'k9' });
    press(en.knowledge.addLost);
    await screen.findByText(/was added/u);
    expect(api.sent('POST', '/agents/a1/knowledge')).toEqual([
      { title: 'Opening hours', text: 'Open at ten.' },
    ]);
    expect(screen.queryByText(en.knowledge.lost)).toBeNull();
    expect(sessionStorage.getItem('desk-drafts')).toBeNull();
  });

  it('asks before a file takes the place of what was written', async () => {
    fakeApi(answers);
    open();
    write(add(en.knowledge.entryText), 'Behind the house.');
    const choose = async () => {
      fireEvent.click(screen.getByLabelText(en.knowledge.file));
      const file = new File(['From a file.'], 'directions.txt');
      file.arrayBuffer = async () => new TextEncoder().encode('From a file.').buffer;
      fireEvent.change(screen.getByLabelText(en.knowledge.fileLabel), {
        target: { files: [file] },
      });
      await screen.findByText(en.knowledge.replaceText);
    };
    await choose();
    press(en.knowledge.keep);
    expect(add(en.knowledge.entryText).value).toBe('Behind the house.');
    await choose();
    press(en.knowledge.replace);
    expect(add(en.knowledge.entryText).value).toBe('From a file.');
    expect(add(en.knowledge.entryTitle).value).toBe('directions');
  });

  it('says that importing a page again replaces its entry, and then shows one entry', async () => {
    const api = fakeApi(answers);
    open([hours, imported]);
    fireEvent.click(screen.getByLabelText(en.knowledge.page));
    const address = screen.getByLabelText(en.knowledge.pageLabel);
    write(address, 'example.com/new');
    expect(screen.queryByText(/replaces/u)).toBeNull();
    write(address, 'example.com/hours');
    expect(screen.getByText(/“Our page”.*Dec 3.*replaces/u)).toBeTruthy();
    api.answers['POST /agents/a1/knowledge'] = () => ({ ...imported, title: 'New page' });
    press(en.knowledge.import);
    await screen.findByText(/“New page”.*again/u);
    expect(document.querySelectorAll('.rows > li')).toHaveLength(2);
    expect(screen.queryByText('Our page')).toBeNull();
  });

  describe('with as many entries as there may be', () => {
    const many = [
      imported,
      ...Array.from({ length: LIMITS.knowledgeEntries - 1 }, (_, index) =>
        entry({ id: `n${index}`, title: `Entry ${index}` }),
      ),
    ];
    const rows = () => document.querySelectorAll('.rows > li').length;

    it('still imports a page again, and says that anything new needs room', async () => {
      const api = fakeApi(answers);
      open(many);
      expect(screen.getByText(/already here.*room/u).textContent).toContain('50');
      // Nothing can be written or uploaded.
      expect(screen.queryByLabelText(en.knowledge.entryText)).toBeNull();
      expect(screen.queryByLabelText(en.knowledge.file)).toBeNull();
      const address = screen.getByLabelText(en.knowledge.pageLabel);
      write(address, 'example.com/hours');
      expect(screen.getByText(/“Our page”.*replaces/u)).toBeTruthy();
      api.answers['POST /agents/a1/knowledge'] = () => ({ ...imported, title: 'New page' });
      press(en.knowledge.import);
      await screen.findByText(/“New page”.*again/u);
      expect(rows()).toBe(LIMITS.knowledgeEntries);

      // Only the server knows where an address leads, so it has the last word about a new one.
      api.answers['POST /agents/a1/knowledge'] = () => refusal('limit_reached', 409);
      write(address, 'example.com/new');
      press(en.knowledge.import);
      await screen.findByText(en.errors.limit_reached);
      expect(rows()).toBe(LIMITS.knowledgeEntries);
    });

    it('leaves a new address where it was typed once there is room', async () => {
      const api = fakeApi({ ...answers, 'DELETE /agents/a1/knowledge/n0': () => ({}) });
      open(many);
      write(screen.getByLabelText(en.knowledge.pageLabel), 'example.com/new');
      press(`${en.agent.delete}: Entry 0`);
      fireEvent(window, new Event('pagehide'));
      await waitFor(() => expect(screen.queryByText(/already here.*room/u)).toBeNull());
      const address = screen.getByLabelText<HTMLInputElement>(en.knowledge.pageLabel);
      expect(address.value).toBe('example.com/new');
      expect(api.sent('POST', '/agents/a1/knowledge')).toEqual([]);
    });

    it('takes a new page at once when an entry was just deleted for it', async () => {
      let room = false;
      const api = fakeApi({
        ...answers,
        'DELETE /agents/a1/knowledge/n0': () => {
          room = true;
          return {};
        },
        'POST /agents/a1/knowledge': () =>
          room ? entry({ id: 'k9', title: 'New page' }) : refusal('limit_reached', 409),
      });
      open(many);
      press(`${en.agent.delete}: Entry 0`);
      write(screen.getByLabelText(en.knowledge.pageLabel), 'example.com/new');
      press(en.knowledge.import);
      await screen.findByText(/“New page”/u);
      expect(screen.queryByText(en.errors.limit_reached)).toBeNull();
      expect(api.sent('DELETE', '/agents/a1/knowledge/n0')).toHaveLength(1);
      expect(rows()).toBe(LIMITS.knowledgeEntries);
    });

    it('keeps in sight what was written before the list was full', () => {
      fakeApi(answers);
      open();
      write(add(en.knowledge.entryText), 'Behind the house.');
      cleanup();
      open(many);
      expect(add(en.knowledge.entryText).value).toBe('Behind the house.');
    });
  });

  it('says what a page that was too long is missing, and when an import was last changed', () => {
    fakeApi(answers);
    open([imported]);
    const row = document.querySelector('.entry')!.textContent;
    expect(row).toContain(LIMITS.knowledgeChars.toLocaleString('en'));
    expect(row).toMatch(/end.*missing/u);
    expect(row).toContain('Dec 3');
  });

  it('keeps the text when the server refuses it', async () => {
    fakeApi({ ...answers, 'POST /agents/a1/knowledge': () => refusal('limit_reached', 409) });
    open();
    write(add(en.knowledge.entryTitle), 'Parking');
    write(add(en.knowledge.entryText), 'Behind the house.');
    press(en.knowledge.add);
    await screen.findByText(en.errors.limit_reached);
    expect(add(en.knowledge.entryText).value).toBe('Behind the house.');
  });
});
