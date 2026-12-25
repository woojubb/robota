// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { CallError } from '../../app/client';
import { dialogGaps, renderOnDesk } from '../../dev/render';
import { NOW, sampleDesk, sampleMemories, sampleWords } from '../../dev/sample-desk';
import { MemoryPanel, MemoryScreen } from '..';

const { coffee, friend } = sampleMemories('en');
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const at = (label: string) =>
  screen.getByLabelText<HTMLInputElement>((text) => text.startsWith(label));
const write = (label: string, value: string) => fireEvent.change(at(label), { target: { value } });
const refuse = (code: CallError['code']) => () => {
  throw new CallError(code);
};
/** A dialog stays until what was asked for in it is done. */
const dialogGone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
const sentences = () =>
  screen.getAllByRole('listitem').map((row) => row.querySelector('p')?.textContent);

beforeAll(dialogGaps);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('what is remembered', () => {
  it('stands whole and in groups, each with where it came from', () => {
    renderOnDesk(<MemoryScreen />);
    expect(screen.getByText(/^This is everything I remember about you, Jiwoo\./u)).toBeTruthy();
    const groups = screen.getAllByRole('region').map((group) => [
      within(group).getByRole('heading').textContent,
      ...within(group)
        .getAllByRole('listitem')
        .map(
          (row) =>
            `${row.querySelector('p')?.textContent} / ${row.querySelector('small')?.textContent}`,
        ),
    ]);
    const talk = 'From the conversation of December 19';
    expect(groups).toEqual([
      ['You', `A designer who works in Seoul / ${talk}`, `Does not drink coffee / ${talk}`],
      ['What repeats', `Yoga on Thursdays at 7 in the evening / ${talk}`],
      ['People', 'Minsu, a friend from university / Written by you'],
      ['Places', `Seongsu, a tea house that takes walk-ins / ${talk}`],
    ]);
  });

  it('is found while one types, by the words and by the name', () => {
    renderOnDesk(<MemoryScreen />);
    write('Find a memory', 'COFFEE drink');
    expect(sentences()).toEqual(['Does not drink coffee']);
    expect(screen.getByRole('status').textContent).toBe('Found: 1.');
    write('Find a memory', 'minsu');
    expect(sentences()).toEqual(['Minsu, a friend from university']);
    write('Find a memory', 'tennis');
    expect(screen.getByRole('status').textContent).toBe('I remember nothing like that.');
  });

  it('says what will stand here when there is nothing yet', () => {
    renderOnDesk(<MemoryScreen />, { memories: [] });
    expect(screen.getByText(/^I remember nothing yet\./u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete all' })).toBeNull();
  });
});

describe('correcting a memory', () => {
  it('happens where it stands', async () => {
    const { calls } = renderOnDesk(
      <MemoryScreen />,
      {},
      { 'PUT /memories/:id': () => ({ memory: coffee! }) },
    );
    press('Correct: Does not drink coffee');
    write('What to remember', ' Drinks coffee only in the morning ');
    press('Save');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(calls).toEqual([
      {
        route: 'PUT /memories/:id',
        params: ['m2'],
        body: { text: 'Drinks coffee only in the morning' },
      },
    ]);
  });

  it('gives the keyboard back to where it was when it is given up', () => {
    renderOnDesk(<MemoryScreen />);
    const edit = () => screen.getAllByRole('button', { name: /^Correct: /u })[0]!;
    fireEvent.click(edit());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(edit());
    fireEvent.click(edit());
    fireEvent.keyDown(screen.getByLabelText('What to remember'), { key: 'Escape' });
    expect(document.activeElement).toBe(edit());
  });

  it('keeps what was typed and says why when it is a secret', async () => {
    renderOnDesk(<MemoryScreen />, {}, { 'PUT /memories/:id': refuse('invalid') });
    press('Correct: Does not drink coffee');
    write('What to remember', 'the code of the door');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /password, a card number or a key/u,
    );
    expect(at('What to remember').value).toBe('the code of the door');
  });
});

describe('writing a memory', () => {
  it('asks for the name of a person and tells the service what it is about', async () => {
    const { calls } = renderOnDesk(
      <MemoryScreen />,
      {},
      { 'POST /memories': () => ({ memory: friend! }) },
    );
    press('Write one');
    fireEvent.click(screen.getByRole('radio', { name: 'People' }));
    write('What to remember', 'my sister');
    press('Save');
    expect(screen.getByRole('alert').textContent).toBe('Write the name.');
    write('Who?', 'Seoyeon');
    press('Save');
    await dialogGone();
    expect(calls).toEqual([
      { route: 'POST /memories', body: { text: 'my sister', about: 'person', name: 'Seoyeon' } },
    ]);
  });
});

describe('deleting a memory', () => {
  const words = { 'GET /memories/:id/words': () => ({ items: sampleWords('en') }) };
  const removed = { 'DELETE /memories/:id': () => ({ removed: 2 }) };

  it('shows exactly which messages would go with it, and takes them along', async () => {
    const { made } = renderOnDesk(<MemoryScreen />, {}, { ...words, ...removed });
    press('Delete: Does not drink coffee');
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText('I do not drink coffee')).toBeTruthy();
    expect(within(dialog).getByText('I will remember tea instead of coffee.')).toBeTruthy();
    expect(dialog.textContent).toContain('What is on the agenda because of it stays.');
    press('Delete');
    await dialogGone();
    expect(made('DELETE /memories/:id')).toEqual([
      { route: 'DELETE /memories/:id', params: ['m2'], query: { words: '1' } },
    ]);
  });

  it('leaves the messages when the person wants them', async () => {
    const { made } = renderOnDesk(<MemoryScreen />, {}, { ...words, ...removed });
    press('Delete: Does not drink coffee');
    fireEvent.click(await screen.findByLabelText(/^Delete the memory only/u));
    press('Delete');
    await dialogGone();
    expect(made('DELETE /memories/:id')[0]?.query).toEqual({ words: '0' });
  });

  it('does not touch messages it could not show', async () => {
    const answers = { 'GET /memories/:id/words': refuse('offline'), ...removed };
    const { made } = renderOnDesk(<MemoryScreen />, {}, answers);
    press('Delete: Does not drink coffee');
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not be loaded/u);
    press('Delete');
    await dialogGone();
    expect(made('DELETE /memories/:id')[0]?.query).toEqual({ words: '0' });
  });

  it('asks nothing about messages when none belong to it', () => {
    const { calls } = renderOnDesk(<MemoryScreen />, {}, removed);
    press('Delete: Minsu, a friend from university');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('deletes everything only after the words were typed', async () => {
    const { calls } = renderOnDesk(
      <MemoryScreen />,
      {},
      { 'DELETE /memories': () => ({ removed: 5 }) },
    );
    press('Delete all');
    const dialog = within(screen.getByRole('dialog'));
    const confirm = dialog.getByRole<HTMLButtonElement>('button', { name: 'Delete all' });
    expect(confirm.disabled).toBe(true);
    write('To delete them', 'Delete all');
    fireEvent.click(confirm);
    await dialogGone();
    expect(calls).toEqual([{ route: 'DELETE /memories', body: { confirm: true } }]);
  });
});

describe('memories beside the conversation', () => {
  it('shows the latest and leads to all of them', () => {
    const { memories } = sampleDesk('en').desk;
    const latest = { ...friend!, id: 'm9', at: new Date(NOW + 1_000).toISOString() };
    renderOnDesk(<MemoryPanel />, { memories: [...memories, latest] });
    expect(sentences()).toHaveLength(5);
    expect(sentences()[0]).toBe('Minsu, a friend from university');
    expect(screen.getByRole('link', { name: 'Show all' }).getAttribute('href')).toBe('/app/memory');
  });
});
