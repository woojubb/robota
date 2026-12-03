// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { render } from '../../testing/product-provider.js';
import { Composer } from '../Composer.js';

import type { TSessionStatus } from '../../hooks/session-client-types.js';

const props = {
  browserTextAttachments: true,
  onCommand: vi.fn(),
  catalog: null,
  running: false,
  onStop: vi.fn(),
  queued: null,
  onCancelQueue: vi.fn(),
};

function status(sessionId: string): TSessionStatus {
  return {
    sessionId,
    permissionMode: 'default',
    model: 'fixture-model',
    effort: 'auto',
    context: { usedPercentage: 0, usedTokens: 0, maxTokens: 100, remainingPercentage: 100 },
    goal: null,
  } as TSessionStatus;
}

function fileWithBytes(name: string, bytes: Uint8Array | string): File {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : Uint8Array.from(bytes);
  const file = new File([data], name);
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: () => Promise.resolve(data.buffer),
  });
  return file;
}

function pick(container: HTMLElement, ...files: File[]): void {
  const input = container.querySelector('input[type=file]');
  if (input === null) throw new Error('Missing file input');
  fireEvent.change(input, { target: { files } });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

it('sends only selected files on explicit send and never asks the browser for a device path', async () => {
  const onSubmit = vi.fn();
  const getPathForFile = vi.fn();
  const { container } = render(
    <Composer
      {...props}
      status={status('one')}
      onSubmit={onSubmit}
      getPathForFile={getPathForFile}
    />,
  );
  pick(
    container,
    fileWithBytes('notes file.txt', 'selected file'),
    fileWithBytes('removed.txt', 'keep local'),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Remove removed.txt' }));
  fireEvent.change(screen.getByLabelText('message'), {
    target: { value: 'What do the notes say?' },
  });

  expect(onSubmit).not.toHaveBeenCalled();
  expect(getPathForFile).not.toHaveBeenCalled();
  const draft = window.localStorage.getItem('test-product.draft.one');
  expect(draft).toContain('What do the notes say?');
  expect(draft).not.toContain('notes file.txt');

  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith('What do the notes say?', [
      { name: 'notes file.txt', text: 'selected file' },
    ]),
  );
  expect(screen.queryByText('notes file.txt')).toBeNull();
});

it('keeps independent chat files in this page without reading or saving them before send', async () => {
  const onSubmit = vi.fn();
  const first = fileWithBytes('first.txt', 'private first contents');
  const second = fileWithBytes('second.txt', 'private second contents');
  const read = vi.spyOn(first, 'arrayBuffer');
  const composer = (sessionId: string) => (
    <Composer {...props} status={status(sessionId)} onSubmit={onSubmit} />
  );
  const view = render(composer('one'));
  pick(view.container, first);
  fireEvent.change(screen.getByLabelText('message'), { target: { value: 'First chat draft' } });
  view.rerender(composer('two'));
  expect(screen.queryByText('first.txt')).toBeNull();
  pick(view.container, second);
  fireEvent.change(screen.getByLabelText('message'), { target: { value: 'Second chat draft' } });
  expect(Object.values(window.localStorage).join()).not.toMatch(/first\.txt|second\.txt|contents/u);

  view.rerender(composer('one'));
  expect(screen.getByText('first.txt')).toBeTruthy();
  expect(screen.queryByText('second.txt')).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith('First chat draft', [
      { name: 'first.txt', text: 'private first contents' },
    ]),
  );
  expect(screen.queryByText('first.txt')).toBeNull();

  view.rerender(composer('two'));
  expect(screen.getByText('second.txt')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove second.txt' }));
  view.rerender(composer('one'));
  view.rerender(composer('two'));
  expect(screen.queryByText('second.txt')).toBeNull();
  pick(view.container, second);
  view.unmount();
  render(composer('two'));
  expect(screen.queryByText('second.txt')).toBeNull();
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('abandons a read on chat navigation and retains the selection for an explicit retry', async () => {
  const onSubmit = vi.fn();
  const file = new File(['ignored'], 'late.txt');
  const pending: Array<(value: ArrayBuffer) => void> = [];
  const read = vi.fn(() => new Promise<ArrayBuffer>((resolve) => pending.push(resolve)));
  Object.defineProperty(file, 'arrayBuffer', { value: read });
  const composer = (sessionId: string, openingChat = false) => (
    <Composer {...props} status={status(sessionId)} onSubmit={onSubmit} openingChat={openingChat} />
  );
  const view = render(composer('one'));
  pick(view.container, file);
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  view.rerender(composer('one', true));
  expect(screen.getByText('late.txt')).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'message' }).readOnly).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Remove late.txt' }).disabled).toBe(true);
  view.rerender(composer('two'));
  expect(screen.queryByText('late.txt')).toBeNull();
  view.rerender(composer('one'));
  expect(screen.getByText('late.txt')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => {
    pending[0]?.(new TextEncoder().encode('obsolete read').buffer);
  });
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'message' }).readOnly).toBe(true);
  await act(async () => {
    pending[1]?.(new TextEncoder().encode('explicit retry').buffer);
  });
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith('', [{ name: 'late.txt', text: 'explicit retry' }]);
  expect(screen.queryByText('late.txt')).toBeNull();
});

it('retains the selected file and text until an explicit send after reconnection', async () => {
  const onSubmit = vi.fn();
  const chat = status('one');
  const view = render(<Composer {...props} status={chat} onSubmit={onSubmit} />);
  pick(view.container, fileWithBytes('notes.txt', 'attachment text'));
  fireEvent.change(screen.getByLabelText('message'), { target: { value: 'Draft question' } });
  view.rerender(<Composer {...props} status={chat} connected={false} onSubmit={onSubmit} />);

  pick(view.container, fileWithBytes('ignored.txt', 'file picked while offline'));
  expect(screen.queryByText('notes.txt')).not.toBeNull();
  expect(screen.queryByText('ignored.txt')).toBeNull();
  expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<Composer {...props} status={chat} connected onSubmit={onSubmit} />);
  expect(onSubmit).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(onSubmit).toHaveBeenCalledWith('Draft question', [
      { name: 'notes.txt', text: 'attachment text' },
    ]),
  );
});

it('drops the old send attempt while retaining its draft when the authenticated connection changes', async () => {
  const onSubmit = vi.fn();
  let finish: (value: ArrayBuffer) => void = () => {};
  const file = new File(['fixture'], 'late.txt');
  Object.defineProperty(file, 'arrayBuffer', {
    value: () =>
      new Promise<ArrayBuffer>((resolve) => {
        finish = resolve;
      }),
  });
  const chat = status('one');
  const view = render(
    <Composer {...props} status={chat} connectionEpoch={1} onSubmit={onSubmit} />,
  );
  pick(view.container, file);
  fireEvent.change(screen.getByLabelText('message'), { target: { value: 'Waiting draft' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  view.rerender(<Composer {...props} status={chat} connectionEpoch={2} onSubmit={onSubmit} />);
  const contents = new TextEncoder().encode('fixture').buffer;
  await act(async () => finish(contents));
  expect(onSubmit).not.toHaveBeenCalled();
  expect(screen.queryByText('late.txt')).not.toBeNull();
  expect((screen.getByLabelText('message') as HTMLTextAreaElement).value).toBe('Waiting draft');
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await act(async () => finish(contents));
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith('Waiting draft', [
    { name: 'late.txt', text: 'fixture' },
  ]);
});

it('rejects known binary formats at selection and invalid UTF-8 before sending', async () => {
  const onSubmit = vi.fn();
  const { container } = render(<Composer {...props} status={status('one')} onSubmit={onSubmit} />);
  pick(container, fileWithBytes('report.pdf', 'not an accepted extension'));
  expect(screen.queryByText(/PDFs and other binary files/)).not.toBeNull();
  pick(container, fileWithBytes('looks-like-text.txt', new Uint8Array([0xc3, 0x28])));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await screen.findByText(/Could not read looks-like-text.txt as UTF-8 text/);
  expect(onSubmit).not.toHaveBeenCalled();
});

it('keeps cancel available without editing away an attached file from a queued turn', () => {
  const onCancelQueue = vi.fn();
  const onSubmit = vi.fn();
  const view = render(
    <Composer
      {...props}
      status={status('one')}
      onSubmit={onSubmit}
      onCancelQueue={onCancelQueue}
      queued={{ text: 'The file details', count: 1, hasAttachments: true }}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(screen.queryByText('(with files)')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(onCancelQueue).toHaveBeenCalledTimes(1);
  view.rerender(
    <Composer
      {...props}
      status={status('one')}
      onSubmit={onSubmit}
      queued={{ text: 'Ordinary question', count: 1 }}
    />,
  );
  expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeNull();
});
