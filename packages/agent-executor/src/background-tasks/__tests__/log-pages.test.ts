import { describe, expect, it } from 'vitest';
import { MAX_LINE_PIECE_LENGTH } from '../line-cutter.js';
import {
  appendPrefixedLogLines,
  createBackgroundTaskLogPage,
  createLimitedOutputCapture,
  createLogLineAssembler,
  createStreamingTaskLogPage,
} from '../log-pages.js';
import koreanText from './__fixtures__/korean-text.json';

describe('background task log helpers', () => {
  it('captures output until the byte limit and appends a truncation marker once', () => {
    const capture = createLimitedOutputCapture({ limitBytes: 5 });

    capture.appendOutput('hello');
    capture.appendOutput(' world');
    capture.appendOutput(' ignored');

    expect(capture.getOutput()).toBe('hello\n[output truncated]\n');
  });

  it('does not split a multibyte character while applying a byte limit', () => {
    const capture = createLimitedOutputCapture({ limitBytes: 4 });

    capture.appendOutput(koreanText.hangulSyllableThenLatinA);

    expect(capture.getOutput()).toBe(koreanText.hangulSyllableThenLatinA);
  });

  it('prefixes non-empty stdout and stderr lines', () => {
    const lines: string[] = [];

    appendPrefixedLogLines(lines, 'stdout', 'one\n\n');
    appendPrefixedLogLines(lines, 'stderr', 'two\r\nthree');

    expect(lines).toEqual(['[stdout] one', '[stderr] two', '[stderr] three']);
  });

  it('returns cursor-based log pages', () => {
    const lines = ['a', 'b', 'c'];

    const firstPage = createBackgroundTaskLogPage('task_1', lines, { offset: 0 }, 2);
    const secondPage = createBackgroundTaskLogPage('task_1', lines, firstPage.nextCursor, 2);

    expect(firstPage).toEqual({
      taskId: 'task_1',
      cursor: { offset: 0 },
      nextCursor: { offset: 2 },
      lines: ['a', 'b'],
    });
    expect(secondPage).toEqual({
      taskId: 'task_1',
      cursor: { offset: 2 },
      lines: ['c'],
    });
  });
});

describe('log lines of an output stream', () => {
  it('logs a line that arrives in two chunks as one entry', () => {
    const lines: string[] = [];
    const stdout = createLogLineAssembler(lines, 'stdout');

    stdout.push(Buffer.from('one\ntw'));
    expect(lines).toEqual(['[stdout] one']);
    stdout.push(Buffer.from('o\nthree\n'));

    expect(lines).toEqual(['[stdout] one', '[stdout] two', '[stdout] three']);
  });

  it('keeps a character that arrives in two chunks whole, in the log and in the text', () => {
    const line = `${koreanText.hangulSyllableThenLatinA}\n`;
    const bytes = Buffer.from(line);
    const lines: string[] = [];
    const stdout = createLogLineAssembler(lines, 'stdout');

    const text = stdout.push(bytes.subarray(0, 1)) + stdout.push(bytes.subarray(1));

    expect(text).toBe(line);
    expect(lines).toEqual([`[stdout] ${koreanText.hangulSyllableThenLatinA}`]);
  });

  it('ends a line at a CRLF that arrives in two chunks', () => {
    const lines: string[] = [];
    const stdout = createLogLineAssembler(lines, 'stdout');

    stdout.push(Buffer.from('one\r'));
    stdout.push(Buffer.from('\ntwo\r\n'));

    expect(lines).toEqual(['[stdout] one', '[stdout] two']);
  });

  it('logs what the stream ended on once, a character cut by the end included', () => {
    const lines: string[] = [];
    const stdout = createLogLineAssembler(lines, 'stdout');
    stdout.push(Buffer.from('last '));
    stdout.push(Buffer.from(koreanText.hangulSyllableThenLatinA).subarray(0, 1));

    expect(stdout.flush()).toBe('\uFFFD');
    expect(stdout.flush()).toBe('');

    expect(lines).toEqual(['[stdout] last \uFFFD']);
    expect(stdout.unfinishedLine()).toBeUndefined();
  });

  it('cuts a line longer than an entry may be at the same places however it arrives', () => {
    const pair = '\u{1F600}';
    const max = MAX_LINE_PIECE_LENGTH;
    const bytes = Buffer.from(
      [
        `${'a'.repeat(max - 1)}${pair}${'b'.repeat(max)}`,
        `${'c'.repeat(max)}\r`,
        `${'d'.repeat(max - 1)}\r`,
        `${'e'.repeat(max)}f`,
      ].join('\n'),
    );

    for (const chunkSize of [bytes.length, 4096, 1]) {
      const lines: string[] = [];
      const stdout = createLogLineAssembler(lines, '');
      for (let at = 0; at < bytes.length; at += chunkSize) {
        stdout.push(bytes.subarray(at, at + chunkSize));
      }
      expect(stdout.unfinishedLine()).toBe('[] f');
      stdout.flush();

      expect(lines).toEqual(
        [
          'a'.repeat(max - 1),
          `${pair}${'b'.repeat(max - 2)}`,
          'bb',
          'c'.repeat(max),
          'd'.repeat(max - 1),
          'e'.repeat(max),
          'f',
        ].map((text) => `[] ${text}`),
      );
    }
  });

  it('shows an unfinished line at the end of the log and gives it whole to a reader who reads on', () => {
    const lines: string[] = [];
    const stdout = createLogLineAssembler(lines, 'stdout');
    const stderr = createLogLineAssembler(lines, 'stderr');
    const read = (cursor?: { offset: number }) =>
      createStreamingTaskLogPage('task_1', lines, [stdout, stderr], cursor);
    for (let index = 0; index < 200; index += 1) stdout.push(Buffer.from(`line-${index}\n`));
    stdout.push(Buffer.from('Name'));

    const atPrompt = read();
    expect(atPrompt.lines).toHaveLength(201);
    expect(atPrompt.lines.at(-1)).toBe('[stdout] Name');
    expect(atPrompt.nextCursor).toBeUndefined();

    stderr.push(Buffer.from('warned\n'));
    const first = read();
    expect(first.lines).toHaveLength(200);
    expect(first.lines).not.toContain('[stdout] Name');
    const second = read(first.nextCursor);
    expect(second.lines).toEqual(['[stderr] warned', '[stdout] Name']);
    expect(second.nextCursor).toBeUndefined();

    stdout.push(Buffer.from(': given\n'));
    expect(read(first.nextCursor).lines).toEqual(['[stderr] warned', '[stdout] Name: given']);
  });
});
