import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import korean from '../../__tests__/__fixtures__/korean-text.json';

import { filterFocusSequences, FocusReportingStdin } from '../focus-input-filter.js';
import { createFocusReportingWriter } from '../../terminal-focus-reporting.js';

class FakeStdin extends EventEmitter {
  isTTY = true;
  setRawMode = vi.fn();
  ref = vi.fn();
  unref = vi.fn();
}

function collect(stream: FocusReportingStdin): Buffer[] {
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  return chunks;
}

describe('focus input filter', () => {
  it('strips CSI I / CSI O only while negotiated and forwards everything else byte-identical', () => {
    const negotiated = filterFocusSequences(Buffer.from('a\x1b[Ob\x1b[Ic'), true);
    expect(negotiated.forwarded.toString()).toBe('abc');
    expect(negotiated).toMatchObject({ focusIn: 1, focusOut: 1 });

    const passthrough = filterFocusSequences(Buffer.from('a\x1b[Ob'), false);
    expect(passthrough.forwarded.toString()).toBe('a\x1b[Ob');
    expect(passthrough).toMatchObject({ focusIn: 0, focusOut: 0 });

    // A split escape sequence and a bracketed paste are Ink's to parse — untouched.
    expect(filterFocusSequences(Buffer.from('\x1b['), true).forwarded.toString()).toBe('\x1b[');
    expect(filterFocusSequences(Buffer.from('A'), true).forwarded.toString()).toBe('A');
    const paste = '\x1b[200~pasted \x1b[I text\x1b[201~';
    expect(filterFocusSequences(Buffer.from(paste), false).forwarded.toString()).toBe(paste);
    const utf8 = Buffer.from(`${korean.hangulWord}\x1b[O😀`);
    expect(filterFocusSequences(utf8, true).forwarded.toString()).toBe(`${korean.hangulWord}😀`);
  });

  it('proxies stdin: reports focus and keystrokes, forwards isTTY/setRawMode/ref/unref', async () => {
    const source = new FakeStdin();
    const hooks = {
      negotiated: () => true,
      onFocusIn: vi.fn(),
      onFocusOut: vi.fn(),
      onKeystroke: vi.fn(),
    };
    const proxy = new FocusReportingStdin(source, hooks);
    const chunks = collect(proxy);
    source.emit('data', Buffer.from('\x1b[O'));
    source.emit('data', Buffer.from('x\x1b[I'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(hooks.onFocusOut).toHaveBeenCalledTimes(1);
    expect(hooks.onFocusIn).toHaveBeenCalledTimes(1);
    expect(hooks.onKeystroke).toHaveBeenCalledTimes(1);
    expect(Buffer.concat(chunks).toString()).toBe('x');

    expect(proxy.isTTY).toBe(true);
    proxy.setRawMode(true);
    proxy.ref();
    proxy.unref();
    expect(source.setRawMode).toHaveBeenCalledWith(true);
    expect(source.ref).toHaveBeenCalledTimes(1);
    expect(source.unref).toHaveBeenCalledTimes(1);

    proxy.detach();
    source.emit('data', Buffer.from('y'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(Buffer.concat(chunks).toString()).toBe('x');
  });

  describe('input deferral', () => {
    // The proxy hands over on `setImmediate`, paces with `setTimeout` and measures on `performance`:
    // all three run on the clock of the test, so its steps can be taken and counted.
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'Date'],
      });
      vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    });
    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    function deferred() {
      const source = new FakeStdin();
      const hooks = {
        negotiated: () => true,
        onFocusIn: vi.fn(),
        onFocusOut: vi.fn(),
        onKeystroke: vi.fn(),
      };
      const proxy = new FocusReportingStdin(source, hooks);
      const release = proxy.deferInput();
      return { source, hooks, proxy, release, chunks: collect(proxy) };
    }
    /** Takes every step the proxy has scheduled, until none is left: nothing is on its way. */
    const settle = () => vi.runAllTimersAsync();
    const text = (chunks: Buffer[]) => chunks.map((chunk) => chunk.toString());
    const arrives = async (chunks: Buffer[], expected: string[]) => {
      await settle();
      expect(text(chunks)).toEqual(expected);
    };

    it('keeps what is typed, in order, until the wait is released, then forwards directly', async () => {
      const { source, release, chunks } = deferred();
      source.emit('data', Buffer.from('/'));
      source.emit('data', Buffer.from('ex'));
      await settle();
      expect(chunks).toEqual([]);

      release();
      source.emit('data', Buffer.from('it'));
      // Each keystroke stays its own chunk, so Ink reads typing and Enter as typing and Enter.
      await arrives(chunks, ['/', 'ex', 'it']);
    });

    it('preserves a held Enter and Esc pause when the start hands keys to Ink', async () => {
      const source = new FakeStdin();
      const proxy = new FocusReportingStdin(source, {
        negotiated: () => false,
        onFocusIn: vi.fn(),
        onFocusOut: vi.fn(),
        onKeystroke: vi.fn(),
      });
      const release = proxy.deferInput({ preservePauses: true });
      const received: { key: string; at: number }[] = [];
      const submitted: string[] = [];
      const escapeKeys: string[] = [];
      let draft = '';
      let escapePending = false;
      proxy.on('data', (chunk: Buffer) => {
        const key = chunk.toString();
        received.push({ key, at: Date.now() });
        if (key === '\r') {
          setTimeout(() => {
            submitted.push(draft);
            draft = '';
          }, 50);
        } else if (key === '\x1b') {
          escapePending = true;
          setTimeout(() => {
            if (escapePending) escapeKeys.push('escape');
            escapePending = false;
          }, 20);
        } else if (key === 'x') {
          escapeKeys.push(escapePending ? 'alt+x' : 'x');
        } else {
          draft += key;
        }
      });

      source.emit('data', Buffer.from('fix the bug'));
      source.emit('data', Buffer.from('\r'));
      await vi.advanceTimersByTimeAsync(65);
      source.emit('data', Buffer.from('and test'));
      source.emit('data', Buffer.from('\x1b'));
      await vi.advanceTimersByTimeAsync(30);
      source.emit('data', Buffer.from('x'));
      release();

      await settle();
      expect(received.map((entry) => entry.key)).toEqual([
        'fix the bug',
        '\r',
        'and test',
        '\x1b',
        'x',
      ]);
      expect(received[2]!.at - received[1]!.at).toBe(65);
      expect(received[4]!.at - received[3]!.at).toBe(30);
      expect(submitted).toEqual(['fix the bug']);
      expect(draft).toBe('and test');
      expect(escapeKeys).toEqual(['escape', 'x']);
      proxy.detach();
    });

    it('still reports focus and keystrokes while input is deferred, and never forwards the focus sequences', async () => {
      const { source, hooks, release, chunks } = deferred();
      source.emit('data', Buffer.from('\x1b[Ia\x1b[O'));
      await settle();
      expect(hooks.onFocusIn).toHaveBeenCalledTimes(1);
      expect(hooks.onFocusOut).toHaveBeenCalledTimes(1);
      expect(hooks.onKeystroke).toHaveBeenCalledTimes(1);

      release();
      await arrives(chunks, ['a']);
    });

    it('forwards only when every caller has released', async () => {
      const { source, proxy, release, chunks } = deferred();
      const second = proxy.deferInput();
      source.emit('data', Buffer.from('a'));
      release();
      await settle();
      expect(chunks).toEqual([]);

      second();
      await arrives(chunks, ['a']);
    });

    it('lets nothing through between a release and a wait taken in the same turn', async () => {
      const { source, proxy, release, chunks } = deferred();
      source.emit('data', Buffer.from('a'));
      release();
      const next = proxy.deferInput();
      await settle();
      expect(chunks).toEqual([]);

      next();
      await arrives(chunks, ['a']);
    });

    it('stops handing over when a caller waits again, and resumes in order', async () => {
      const { source, proxy, release, chunks } = deferred();
      for (const key of ['a', 'b', 'c']) source.emit('data', Buffer.from(key));
      release();
      await vi.advanceTimersToNextTimerAsync();
      const again = proxy.deferInput();
      source.emit('data', Buffer.from('d'));
      await settle();
      // The first hand-over step ran before the new wait; every later step sees it.
      expect(text(chunks)).toEqual(['a']);

      again();
      await arrives(chunks, ['a', 'b', 'c', 'd']);
    });

    it('ends every wait on Ctrl+C, so what the keys wait for need never come', async () => {
      const { source, proxy, chunks } = deferred();
      proxy.deferInput();
      source.emit('data', Buffer.from('ab'));
      source.emit('data', Buffer.from('\x03'));
      source.emit('data', Buffer.from('\x03'));
      await arrives(chunks, ['ab', '\x03', '\x03']);
    });

    it('holds again for a caller that waits after Ctrl+C ended the earlier waits', async () => {
      const { source, proxy, release, chunks } = deferred();
      source.emit('data', Buffer.from('\x03'));
      await arrives(chunks, ['\x03']);
      const later = proxy.deferInput();
      release();
      source.emit('data', Buffer.from('a'));
      await settle();
      expect(text(chunks)).toEqual(['\x03']);

      later();
      await arrives(chunks, ['\x03', 'a']);
    });

    it('hands nothing over while the terminal is handed over, and resumes when it is back', async () => {
      const { source, proxy, release, chunks } = deferred();
      source.emit('data', Buffer.from('a'));
      proxy.hold();
      release();
      await settle();
      expect(chunks).toEqual([]);

      proxy.release();
      await arrives(chunks, ['a']);
    });

    it('keeps a paste and a split escape sequence as the bytes they were', async () => {
      const { source, release, chunks } = deferred();
      source.emit('data', Buffer.from('\x1b[200~two\rlines'));
      source.emit('data', Buffer.from(' more\x1b[201~'));
      await settle();
      expect(chunks).toEqual([]);

      release();
      await arrives(chunks, ['\x1b[200~two\rlines', ' more\x1b[201~']);
    });

    it('drops what is typed while the terminal is handed over, deferred or not', async () => {
      const { source, proxy, release, chunks } = deferred();
      source.emit('data', Buffer.from('a'));
      proxy.hold();
      source.emit('data', Buffer.from('b'));
      proxy.release();
      release();
      source.emit('data', Buffer.from('c'));
      await arrives(chunks, ['a', 'c']);
    });

    it('releases once and forwards nothing twice', async () => {
      const { source, release, chunks } = deferred();
      source.emit('data', Buffer.from('a'));
      release();
      release();
      source.emit('data', Buffer.from('b'));
      await arrives(chunks, ['a', 'b']);
    });
  });

  it('writes DECSET 1004 only when the gate allows, and DECRST once on disable', () => {
    const written: string[] = [];
    let supported = false;
    const writer = createFocusReportingWriter({
      supported: () => supported,
      write: (text) => written.push(text),
    });
    writer.enable();
    expect(writer.negotiated).toBe(false);
    expect(written).toEqual([]);
    supported = true;
    writer.enable();
    writer.enable();
    expect(writer.negotiated).toBe(true);
    expect(written).toEqual(['\x1b[?1004h']);
    writer.disable();
    writer.disable();
    expect(writer.negotiated).toBe(false);
    expect(written).toEqual(['\x1b[?1004h', '\x1b[?1004l']);
  });
});
