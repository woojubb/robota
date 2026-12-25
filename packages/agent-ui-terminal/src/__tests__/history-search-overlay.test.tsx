/**
 * The reverse prompt-history search overlay inside the input area.
 *
 * The source is an async iterable the test releases block by block, so "the first block renders
 * before the second is yielded" and "cancel aborts the loader" are observed, not assumed.
 */
import React from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { IME_SUBMIT_DEFER_MS } from '../flows/defer-submit.js';
import InputArea from '../InputArea.js';
import { ScreenReaderProvider } from '../screen-reader-context.js';
import { TuiCliAdapterProvider } from '../tui-cli-adapter-context.js';
import { driveClock, mount, passTime, press, settle } from './helpers/ink-input.js';

import type { IInputAreaHistorySearch } from '../hooks/useInputAreaHistorySearch.js';
import type { ITuiCliAdapter } from '../tui-cli-adapter.js';
import type {
  IPromptHistoryBlock,
  IPromptHistoryEntry,
  IPromptHistorySource,
} from '@robota-sdk/agent-interface/session';

const CTRL_R = '\x12';
const CTRL_S = '\x13';
const CTRL_E = '\x05';
const ESCAPE = '\x1b';
const ENTER = '\r';
const ARROW_DOWN = '\x1b[B';

beforeEach(driveClock);

function entry(text: string, sessionId = 'other', project = '/elsewhere'): IPromptHistoryEntry {
  return { at: '2026-01-01T00:00:00.000Z', sessionId, project, text };
}

/** A source whose blocks are released by the test, recording opens and abort signals. */
function gatedSource(blocks: readonly IPromptHistoryBlock[]): {
  readonly source: IPromptHistorySource;
  /** Yields the next block, and resolves once the overlay rendered it. */
  readonly release: () => Promise<void>;
  readonly reads: number;
  readonly aborted: () => boolean;
  readonly opens: () => number;
} {
  let opens = 0;
  let resolveNext: (() => void) | undefined;
  let signal: AbortSignal | undefined;
  const source: IPromptHistorySource = {
    async *read(options) {
      opens += 1;
      signal = options.signal;
      for (const block of blocks) {
        await new Promise<void>((resolve) => {
          resolveNext = resolve;
        });
        if (options.signal.aborted) return;
        yield block;
      }
    },
  };
  return {
    source,
    release: () => settle(() => resolveNext?.()),
    reads: blocks.length,
    aborted: () => signal?.aborted === true,
    opens: () => opens,
  };
}

async function renderWith(
  source: IPromptHistorySource,
  options: {
    readonly screenReader?: boolean;
    readonly onOpenChange?: (open: boolean) => void;
    /** The terminal holds the keys to unlock (secure mode): `/unlock` exists. */
    readonly keyCustody?: boolean;
  } = {},
): Promise<Awaited<ReturnType<typeof mount>> & { readonly onSubmit: ReturnType<typeof vi.fn> }> {
  const onSubmit = vi.fn();
  const historySearch: IInputAreaHistorySearch = {
    source,
    sessionId: 's-current',
    project: '/here',
    onOpenChange: options.onOpenChange,
  };
  const tree = (
    <ScreenReaderProvider enabled={options.screenReader === true}>
      <InputArea onSubmit={onSubmit} isDisabled={false} historySearch={historySearch} />
    </ScreenReaderProvider>
  );
  const adapter = {
    keyCustody: { ensureReadable: async () => 'readable' },
  } as unknown as ITuiCliAdapter;
  const rendered = await mount(
    options.keyCustody === true ? (
      <TuiCliAdapterProvider value={adapter}>{tree}</TuiCliAdapterProvider>
    ) : (
      tree
    ),
  );
  return { ...rendered, onSubmit };
}

describe('the history-search overlay', () => {
  it('opens on ctrl+r, starts one loader, and renders the first block before the second lands', async () => {
    const gate = gatedSource([
      { entries: [entry('deploy the canary to eu-west', 's-current', '/here')], skippedLines: 1 },
      { entries: [entry('rotate the staging secrets')], skippedLines: 0 },
    ]);
    const opened: boolean[] = [];
    const { stdin, lastFrame, unmount } = await renderWith(gate.source, {
      onOpenChange: (open) => opened.push(open),
    });
    await press(stdin, 'dra');
    await press(stdin, CTRL_R);
    expect(gate.opens()).toBe(1);
    expect(opened).toEqual([true]);
    expect(lastFrame()).toContain('(reverse-i-search)');
    expect(lastFrame()).toContain('scope: all');
    expect(lastFrame()).toContain('loading…');

    await gate.release();
    expect(lastFrame()).toContain('deploy the canary to eu-west');
    expect(lastFrame()).not.toContain('rotate the staging secrets');
    expect(lastFrame()).toContain('1 unreadable line skipped');

    await gate.release();
    expect(lastFrame()).toContain('rotate the staging secrets');
    expect(lastFrame()).not.toContain('loading…');
    expect(gate.opens()).toBe(1);
    unmount();
  });

  it('a source with a synchronous body still renders the first block before the second lands', async () => {
    // `NodePromptHistoryFile.read` is an async generator whose body is `readSync` all the way down:
    // between two blocks there is only a microtask. Without a macrotask yield in the loader, Ink's
    // throttled write never runs between publishes and the user sees the whole file at once.
    //
    // Whether React gets its turn between the blocks is the subject, so this key is written outside
    // `press`, whose `act` would take the turns itself. React measures its 5 ms slice on
    // `performance`; that clock stands still, so a slow machine cannot end the slice early.
    const reactClock = vi.spyOn(performance, 'now').mockReturnValue(0);
    onTestFinished(() => reactClock.mockRestore());
    const source: IPromptHistorySource = {
      async *read() {
        yield { entries: [entry('newest block prompt')], skippedLines: 0 };
        yield { entries: [entry('older block prompt')], skippedLines: 0 };
      },
    };
    const { stdin, stdout, frames, unmount } = await renderWith(source);
    const olderBlockShown = new Promise<void>((resolve) => {
      const write = stdout.write;
      stdout.write = (frame) => {
        write(frame);
        if (frame.includes('older block prompt')) resolve();
      };
    });
    stdin.write(CTRL_R);
    await olderBlockShown;
    const firstBlockFrame = frames.find(
      (frame) => frame.includes('newest block prompt') && !frame.includes('older block prompt'),
    );
    expect(firstBlockFrame).toBeDefined();
    unmount();
  });

  it('narrows as the query is typed with the match marked, and enter inserts without submitting', async () => {
    const gate = gatedSource([
      {
        entries: [
          entry('deploy the canary to eu-west'),
          entry('tidy the changelog headings'),
          entry('redeploy after the deploy hook fails'),
        ],
        skippedLines: 0,
      },
    ]);
    const { stdin, lastFrame, onSubmit, unmount } = await renderWith(gate.source);
    await press(stdin, CTRL_R);
    await gate.release();
    expect(lastFrame()).toContain('tidy the changelog headings');
    await press(stdin, 'deploy');
    const frame = lastFrame() ?? '';
    expect(frame).toContain('query: deploy');
    expect(frame).toContain('[deploy]');
    expect(frame).not.toContain('tidy the changelog headings');
    expect(frame).toContain('2 matches');

    await press(stdin, ARROW_DOWN);
    await press(stdin, ENTER);
    expect(lastFrame()).not.toContain('(reverse-i-search)');
    expect(lastFrame()).toContain('redeploy after the deploy hook fails');
    // The composer submits after its delay, so only then is it known that this Enter did not.
    await passTime(IME_SUBMIT_DEFER_MS);
    expect(onSubmit).not.toHaveBeenCalled();
    unmount();
  });

  it('ctrl+e submits the highlighted match through the normal submit path', async () => {
    const gate = gatedSource([{ entries: [entry('rotate the staging secrets')], skippedLines: 0 }]);
    const { stdin, lastFrame, onSubmit, unmount } = await renderWith(gate.source);
    await press(stdin, CTRL_R);
    await gate.release();
    expect(lastFrame()).toContain('rotate the staging secrets');
    await press(stdin, 'rotate');
    expect(lastFrame()).toContain('query: rotate');
    await press(stdin, CTRL_E);
    await passTime(IME_SUBMIT_DEFER_MS);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith('rotate the staging secrets');
    expect(lastFrame()).not.toContain('(reverse-i-search)');
    unmount();
  });

  it('escape mid-load aborts the loader and leaves the draft byte-identical', async () => {
    const gate = gatedSource([
      { entries: [entry('a')], skippedLines: 0 },
      { entries: [entry('b')], skippedLines: 0 },
    ]);
    const opened: boolean[] = [];
    const { stdin, lastFrame, onSubmit, unmount } = await renderWith(gate.source, {
      onOpenChange: (open) => opened.push(open),
    });
    const draft = 'third draft: keep me byte-identical  ';
    await press(stdin, draft);
    await press(stdin, CTRL_R);
    await gate.release();
    expect(lastFrame()).toContain('(reverse-i-search)');
    await press(stdin, 'zzz');
    expect(lastFrame()).toContain('query: zzz');
    expect(lastFrame()).toContain('loading…');
    await press(stdin, ESCAPE);
    expect(gate.aborted()).toBe(true);
    expect(opened).toEqual([true, false]);
    expect(lastFrame()).not.toContain('(reverse-i-search)');
    expect(lastFrame()).toContain(draft.trimEnd());
    await passTime(IME_SUBMIT_DEFER_MS);
    expect(onSubmit).not.toHaveBeenCalled();
    // The draft is submitted unchanged: what the composer holds is what it held before ctrl+r.
    await press(stdin, ENTER);
    await passTime(IME_SUBMIT_DEFER_MS);
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith(draft.trim());
    unmount();
  });

  it('ctrl+s cycles the scope and the session scope is the live prompt list', async () => {
    const gate = gatedSource([
      {
        entries: [entry('stored elsewhere'), entry('stored here', 'other', '/here')],
        skippedLines: 0,
      },
    ]);
    const { stdin, lastFrame, onSubmit, unmount } = await renderWith(gate.source);
    const prompts = ['typed this session', 'another prompt', 'typed this session'];
    for (const [index, prompt] of prompts.entries()) {
      await press(stdin, prompt);
      expect(lastFrame()).toContain(prompt);
      await press(stdin, ENTER);
      // The deferred submit has fired and cleared the composer before the next prompt is typed.
      await passTime(IME_SUBMIT_DEFER_MS);
      expect(onSubmit).toHaveBeenCalledTimes(index + 1);
      expect(lastFrame()).not.toContain(prompt);
    }
    await press(stdin, CTRL_R);
    await gate.release();
    expect(lastFrame()).toContain('stored elsewhere');
    await press(stdin, CTRL_S);
    expect(lastFrame()).toContain('scope: session');
    expect(lastFrame()).toContain('typed this session');
    // Collapsed to the newest occurrence in the session scope too.
    expect((lastFrame() ?? '').split('typed this session').length - 1).toBe(1);
    expect(lastFrame()).not.toContain('stored elsewhere');
    await press(stdin, CTRL_S);
    expect(lastFrame()).toContain('scope: project');
    expect(lastFrame()).toContain('stored here');
    expect(lastFrame()).not.toContain('stored elsewhere');
    await press(stdin, CTRL_S);
    expect(lastFrame()).toContain('scope: all');
    unmount();
  });

  it('keeps a multi-line prompt on one row with a visible newline glyph, ranges aligned', async () => {
    const source: IPromptHistorySource = {
      async *read() {
        yield {
          entries: [entry('first line\nsecond line'), entry('crlf line\r\nthen deploy')],
          skippedLines: 0,
        };
      },
    };
    const { stdin, lastFrame, unmount } = await renderWith(source);
    await press(stdin, CTRL_R);
    expect(lastFrame()).toContain('first line↵second line');
    expect(lastFrame()).toContain('crlf line ↵then deploy');
    await press(stdin, 'deploy');
    // The two-unit CRLF became two units, so the match range still lands on the word.
    expect(lastFrame()).toContain('crlf line ↵then [deploy]');
    unmount();
  });

  it('renders a read error instead of an empty list', async () => {
    const source: IPromptHistorySource = {
      // eslint-disable-next-line require-yield -- the failure is the whole behaviour under test.
      async *read() {
        throw new Error('EACCES: permission denied');
      },
    };
    const { stdin, lastFrame, unmount } = await renderWith(source);
    await press(stdin, CTRL_R);
    expect(lastFrame()).toContain('History could not be read: EACCES: permission denied');
    unmount();
  });

  it('in screen-reader mode the rows are numbered and blocks are published only at load end', async () => {
    const gate = gatedSource([
      { entries: [entry('first block prompt')], skippedLines: 0 },
      { entries: [entry('second block prompt')], skippedLines: 0 },
    ]);
    const { stdin, lastFrame, unmount } = await renderWith(gate.source, { screenReader: true });
    await press(stdin, CTRL_R);
    await gate.release();
    expect(lastFrame()).toContain('(reverse-i-search)');
    expect(lastFrame()).not.toContain('first block prompt');
    await gate.release();
    expect(lastFrame()).toContain('2. second block prompt');
    expect(lastFrame()).toContain('1. first block prompt');
    // Digits are query text, not a selection.
    await press(stdin, '2');
    expect(lastFrame()).toContain('query: 2');
    expect(lastFrame()).toContain('no match');
    unmount();
  });
});

describe('sealed prompts the overlay cannot open', () => {
  it('says how many are locked as blocks land, newest first, and that an unlock searches them', async () => {
    const gate = gatedSource([
      {
        entries: [entry('newest readable prompt')],
        skippedLines: 0,
        unreadable: { locked: 2, noKeys: 0 },
      },
      { entries: [entry('older readable prompt')], skippedLines: 1 },
      { entries: [], skippedLines: 0, unreadable: { locked: 1, noKeys: 0 } },
    ]);
    const { stdin, lastFrame, unmount } = await renderWith(gate.source);
    await press(stdin, CTRL_R);
    await gate.release();
    expect(lastFrame()).toContain('newest readable prompt');
    expect(lastFrame()).toContain('2 prompts are sealed and locked; unlock to search them.');
    expect(lastFrame()).not.toContain('older readable prompt');

    await gate.release();
    expect(lastFrame()).toContain('older readable prompt');
    expect(lastFrame()).toContain('1 unreadable line skipped');
    await gate.release();
    expect(lastFrame()).not.toContain('loading…');
    expect(lastFrame()).toContain('3 prompts are sealed and locked; unlock to search them.');
    unmount();
  });

  it('names /unlock for locked prompts where this terminal holds the keys to unlock', async () => {
    const source: IPromptHistorySource = {
      async *read() {
        yield {
          entries: [entry('a readable prompt')],
          skippedLines: 0,
          unreadable: { locked: 2, noKeys: 0 },
        };
      },
    };
    const { stdin, lastFrame, unmount } = await renderWith(source, { keyCustody: true });
    await press(stdin, CTRL_R);
    expect(lastFrame()).toContain('2 prompts are sealed and locked; run `/unlock` to search them.');
    unmount();
  });

  it('never says unlock for prompts no key in this process opens', async () => {
    const source: IPromptHistorySource = {
      async *read() {
        yield {
          entries: [entry('a readable prompt')],
          skippedLines: 0,
          unreadable: { locked: 0, noKeys: 1 },
        };
        yield { entries: [], skippedLines: 0, unreadable: { locked: 1, noKeys: 3 } };
      },
    };
    const { stdin, lastFrame, unmount } = await renderWith(source);
    await press(stdin, CTRL_R);
    expect(lastFrame()).toContain('4 prompts are sealed; this process has no keys to open them.');
    expect(lastFrame()).toContain('1 prompt is sealed and locked; unlock to search it.');
    unmount();

    const single: IPromptHistorySource = {
      async *read() {
        yield { entries: [], skippedLines: 0, unreadable: { locked: 0, noKeys: 1 } };
      },
    };
    const second = await renderWith(single);
    await press(second.stdin, CTRL_R);
    expect(second.lastFrame()).toContain(
      '1 prompt is sealed; this process has no keys to open it.',
    );
    expect(second.lastFrame()).not.toMatch(/unlock/i);
    second.unmount();
  });

  it('starts every open from nothing, so counts never carry over from a cancelled read', async () => {
    let opens = 0;
    const source: IPromptHistorySource = {
      async *read() {
        opens += 1;
        yield {
          entries: [entry(`prompt from open ${opens}`)],
          skippedLines: 0,
          unreadable: { locked: 5, noKeys: 0 },
        };
      },
    };
    const { stdin, lastFrame, unmount } = await renderWith(source);
    await press(stdin, CTRL_R);
    expect(lastFrame()).toContain('prompt from open 1');
    await press(stdin, ESCAPE);
    expect(lastFrame()).not.toContain('(reverse-i-search)');
    await press(stdin, CTRL_R);
    expect(lastFrame()).toContain('prompt from open 2');
    expect(lastFrame()).toContain('5 prompts are sealed and locked');
    expect(lastFrame()).not.toContain('prompt from open 1');
    unmount();
  });
});
