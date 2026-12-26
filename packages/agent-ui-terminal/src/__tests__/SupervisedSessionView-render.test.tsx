import { render } from 'ink';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderSupervisedSessionView } from '../SupervisedSessionView.js';

vi.mock('ink', async (importOriginal) => ({
  ...await importOriginal<typeof import('ink')>(),
  render: vi.fn(() => ({ waitUntilExit: async () => undefined, unmount: () => undefined })),
}));

/** The props of the view: it stands in the screen-reader provider, and that in the error boundary. */
function mountedView<TProps>(): TProps {
  const boundary = vi.mocked(render).mock.calls[0]?.[0] as React.ReactElement<{
    children: React.ReactElement<{ children: React.ReactElement<TProps> }>;
  }>;
  return boundary.props.children.props.children.props;
}

describe('production supervised view renderer', () => {
  it('forwards the PR open action and filter state into the live view', async () => {
    const onOpenPr = vi.fn(async () => undefined);
    await renderSupervisedSessionView({
      loadRows: async () => [], onOpenPr, filteredByPr: true, screenReader: false,
    });
    const view = mountedView<{ onOpenPr?: typeof onOpenPr; filteredByPr?: boolean }>();
    expect(view.onOpenPr).toBe(onOpenPr);
    expect(view.filteredByPr).toBe(true);
  });

  it('reads keys in raw mode from the start, so none is typed into a line Windows drops', async () => {
    const order: string[] = [];
    const { stdin } = process;
    const original = {
      isTTY: Object.getOwnPropertyDescriptor(stdin, 'isTTY'),
      setRawMode: Object.getOwnPropertyDescriptor(stdin, 'setRawMode'),
    };
    const resume = vi.spyOn(stdin, 'resume').mockImplementation(() => { order.push('resume'); return stdin; });
    Object.defineProperty(stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(stdin, 'setRawMode', {
      value: (raw: boolean) => { order.push(`raw ${raw}`); return stdin; }, configurable: true,
    });
    vi.mocked(render).mockImplementationOnce(() => {
      order.push('render');
      return { waitUntilExit: async () => undefined, unmount: () => undefined } as never;
    });
    try {
      await renderSupervisedSessionView({ loadRows: async () => [], screenReader: false });
      expect(order).toEqual(['raw true', 'resume', 'render']);
    } finally {
      resume.mockRestore();
      for (const key of ['isTTY', 'setRawMode'] as const) {
        const descriptor = original[key];
        if (descriptor === undefined) Reflect.deleteProperty(stdin, key);
        else Object.defineProperty(stdin, key, descriptor);
      }
    }
  });

  it('returns the attach the user confirmed so the host can run it and come back', async () => {
    vi.mocked(render).mockClear();
    let exitView: () => void = () => undefined;
    vi.mocked(render).mockImplementationOnce(() => ({
      waitUntilExit: () => new Promise<void>((resolve) => { exitView = resolve; }),
      unmount: () => undefined,
    }) as never);
    const ended = renderSupervisedSessionView({ loadRows: async () => [], screenReader: false });
    mountedView<{ onAttach?: (request: unknown) => void }>().onAttach?.({ id: 'x', generation: 'g', mode: 'observe', groupByDirectory: true });
    exitView();
    expect(await ended).toEqual({ kind: 'attach', id: 'x', generation: 'g', mode: 'observe', groupByDirectory: true });
  });

  it('returns a deferred start after unmounting the terminal view', async () => {
    vi.mocked(render).mockClear();
    let exitView: () => void = () => undefined;
    const unmount = vi.fn();
    vi.mocked(render).mockImplementationOnce(() => ({
      waitUntilExit: () => new Promise<void>((resolve) => { exitView = resolve; }), unmount,
    }) as never);
    const ended = renderSupervisedSessionView({ loadRows: async () => [], screenReader: false, deferStart: true, onStart: async () => 'id' });
    mountedView<{ onDeferredStart?: (choice?: 'restricted') => void }>().onDeferredStart?.('restricted');
    exitView();
    expect(await ended).toEqual({ kind: 'start', choice: 'restricted' });
    expect(unmount).toHaveBeenCalledOnce();
  });

  it('returns a deferred PR lookup after unmounting the terminal view', async () => {
    vi.mocked(render).mockClear();
    let exitView: () => void = () => undefined;
    const unmount = vi.fn();
    vi.mocked(render).mockImplementationOnce(() => ({
      waitUntilExit: () => new Promise<void>((resolve) => { exitView = resolve; }), unmount,
    }) as never);
    const ended = renderSupervisedSessionView({ loadRows: async () => [], screenReader: false, deferPr: true, onOpenPr: async () => {} });
    mountedView<{ onDeferredPr?: (id: string, generation: string) => void }>().onDeferredPr?.('id', 'generation');
    exitView();
    expect(await ended).toEqual({ kind: 'open-pr', id: 'id', generation: 'generation' });
    expect(unmount).toHaveBeenCalledOnce();
  });

  it('prints the screen-reader line only when asked to announce', async () => {
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      await renderSupervisedSessionView({ loadRows: async () => [], screenReader: true, screenReaderChannel: 'flag', announce: false });
      expect(out.mock.calls.map(([text]) => String(text)).join('')).not.toContain('Screen reader mode');
      await renderSupervisedSessionView({ loadRows: async () => [], screenReader: true, screenReaderChannel: 'flag' });
      expect(out.mock.calls.map(([text]) => String(text)).join('')).toContain('Screen reader mode: on via flag');
    } finally {
      out.mockRestore();
    }
  });
});
