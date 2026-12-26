/**
 * What this process prints of an error, before the terminal interface opens and after it has closed,
 * holds no control sequence of outside text the error quotes.
 */
import { join } from 'node:path';

import { createLogger, setGlobalLoggerSink } from '@robota-sdk/agent-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from './helpers/product-runtime.js';
import {
  muteStdout,
  OUTSIDE,
  OUTSIDE_SHOWN,
  renderFailingInterface,
} from './helpers/failing-interface.js';

const start = vi.hoisted(() => vi.fn());
vi.mock('../cli.js', () => ({ startCli: start }));
vi.mock('../cli-crash-policy.js', () => ({ installCliCrashPolicy: () => () => {} }));

import { installCliDiagnostics } from '../bootstrap-diagnostics.js';
import { startCliEntry } from '../cli-entry.js';
import { PrintTerminal } from '../print-terminal.js';
import { installTuiProcessGuards } from '../process-guards.js';
import { runDaemonAttachCommand } from '../session-inventory/daemon-attach-command.js';
import { closeRunProvider } from '../startup/managed-run-composition.js';
import { printMemoryEnableNoticeOnce } from '../startup/memory-enablement.js';
import { createRunScope } from '../startup/run-scope.js';
import { forTerminal, nameForTerminal } from '../terminal-output/for-person.js';

let written: string[];
const keep = (chunk: unknown): boolean => {
  written.push(String(chunk));
  return true;
};
beforeEach(() => {
  written = [];
  muteStdout();
  vi.spyOn(process.stderr, 'write').mockImplementation(keep);
  vi.spyOn(console, 'error').mockImplementation(keep);
});
afterEach(() => {
  setGlobalLoggerSink(undefined);
  vi.restoreAllMocks();
});

describe('text for the terminal', () => {
  it('loses its control sequences and keeps its lines, their indentation and other scripts', () => {
    expect(forTerminal(`Failed: ${OUTSIDE}\r\n  - \u001b[31mred\u001b[0m\n\t- naïve ✓\n`)).toBe(
      `Failed: ${OUTSIDE_SHOWN}\n  - red\n\t- naïve ✓\n`,
    );
  });

  it('keeps the space after a question, and makes a space of a tab between words', () => {
    expect(forTerminal('Resume\t\u001b[1mthis\u001b[0m? [y/N] ')).toBe('Resume this? [y/N] ');
    expect(forTerminal(' \t \n\n')).toBe(' \t \n\n');
  });

  it('keeps the wide spaces of other scripts at both ends of a line', () => {
    expect(forTerminal('\u3000\ud55c\u00a0\n\u3000')).toBe('\u3000\ud55c\u00a0\n\u3000');
  });

  it('loses the rest of a line in which a sequence is opened and not closed, and keeps the next', () => {
    expect(forTerminal('Failed \u001b]0;title and why\nnext')).toBe('Failed\nnext');
  });

  it('keeps the characters that change the direction of text', () => {
    expect(forTerminal('a\u202eb\u2066c')).toBe('a\u202eb\u2066c');
  });

  it('has in a name every character that a terminal obeys or does not show written out', () => {
    expect(nameForTerminal('/w/safe\u009d\t\u202eb\u200b\u{e0041}\n - \ud55c')).toBe(
      '/w/safe<U+009D><U+0009><U+202E>b<U+200B><U+E0041><U+000A> - \ud55c',
    );
  });

  it.each([
    ['that shows as nothing', '\u3164\u115f\uffa0\u034f\ufe0f\u2800'],
    ['that ends a line', '\u2028\u2029\u0085'],
    ['that is only a format character', '\u0600'],
    ['that changes the direction of text', '\u202e\u2066\u2069\u200e\u061c'],
    ['that is half of a surrogate pair', '\ud800'],
  ])('has in a name every character %s written out', (_what, characters) => {
    const spelled = [...characters].map(
      (one) => `<U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
    expect(nameForTerminal(`/w/a b${characters}c`)).toBe(`/w/a b${spelled.join('')}c`);
  });

  it.each([
    ['ASCII, with spaces', 'My notes (2026) [final] & more_v1.2'],
    ['accented Latin, one character each', 'r\u00e9sum\u00e9 \u00dcbung \u0141\u00f3d\u017a'],
    ['accented Latin, the accent apart', 're\u0301sume\u0301 U\u0308bung'],
    ['Hangul syllables', '\ud55c\uae00 \ud3f4\ub354'],
    ['Hangul, its letters apart', '\u1112\u1161\u11ab\u1100\u1173\u11af'],
    ['kana', '\u3072\u3089\u304c\u306a\u30fb\u30ab\u30bf\u30ab\u30ca\u30fc'],
    ['kana, the voiced mark apart', '\u304b\u3099 \u30cf\u309a'],
    ['kanji', '\u66f8\u985e\u3005'],
    ['Chinese', '\u6587\u4ef6\u5939 \u8cc7\u6599\u593e'],
    ['Arabic, with its vowel marks', '\u0645\u0650\u0644\u064e\u0641\u0651\u0627\u062a'],
    ['Hebrew, with its points', '\u05ea\u05b4\u05d9\u05e7\u05d9\u05d9\u05d4 \u05e9\u05c1'],
    ['Thai', '\u0e42\u0e1f\u0e25\u0e40\u0e14\u0e2d\u0e23\u0e4c\u0e17\u0e35\u0e48'],
    ['Devanagari', '\u0939\u093f\u0928\u094d\u0926\u0940'],
    ['Chinese, with the wide space', '\u6587\u4ef6\u3000\u5939'],
    ['a screenshot, with the narrow space before AM', 'Screenshot 10.00.00\u202fAM'],
    ['other spaces that have a width', 'a\u00a0b\u2009c'],
    ['Persian, with a non-joiner', '\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645'],
    ['Persian, with a mark before the non-joiner', '\u0645\u06cc\u0651\u200c\u062e'],
    ['Hindi, with a joiner', '\u0915\u094d\u200d\u0937'],
    ['Hindi, with a non-joiner', '\u0915\u094d\u200c\u0937'],
    ['Sinhala, with a joiner', '\u0dc1\u0dca\u200d\u0dbb\u0dd3'],
    ['Malayalam, with a joiner at its end', '\u0d05\u0d35\u0d28\u0d4d\u200d'],
    ['Bengali, with a joiner before the virama', '\u09b0\u200d\u09cd\u09af\u09be\u09ac'],
    ['Kannada, with a joiner before the virama', '\u0cb0\u200d\u0ccd\u0caf'],
    ['an emoji, with its selector', '\u2764\ufe0f notes'],
    ['a sign asked for as text', '\u26a0\ufe0e'],
    ['a keycap', '1\ufe0f\u20e3'],
    ['a family of emoji', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}'],
    ['the rainbow flag', '\u{1f3f3}\ufe0f\u200d\u{1f308}'],
    ['an emoji with a skin tone', '\u{1f469}\u{1f3fd}\u200d\u{1f4bb}'],
    ['the flag of a country', '\u{1f1f0}\u{1f1f7}'],
  ])('leaves a name in %s as it is, also through what writes it', (_script, name) => {
    expect(nameForTerminal(name)).toBe(name);
    expect(forTerminal(nameForTerminal(name))).toBe(name);
  });

  // The two `|` of a name mark what is to be written out; they are no part of the name.
  it.each([
    ['a joiner between Latin letters', 'sa|\u200d|fe'],
    ['a non-joiner between Latin letters', 'sa|\u200c|fe'],
    ['a non-joiner between Hangul syllables', '\ud55c|\u200c|\uae00'],
    ['a joiner between Arabic letters', '\u0645\u06cc|\u200d|\u062e'],
    ['a second non-joiner', '\u0645\u06cc|\u200c\u200c|\u062e'],
    ['a non-joiner at the end', '\u0645\u06cc|\u200c|'],
    ['a mark that shows as nothing before a non-joiner', '\u0645|\u034f\u200c|\u062e'],
    ['selectors before a non-joiner', '\u0645\u0651|\ufe0f\u{e0101}\u{e0148}\u200c|\u062e'],
    ['a second joiner after a virama', '\u0915\u094d\u200d|\u200d|\u0937'],
    ['a selector after a letter', 'a|\ufe0f|b'],
    ['a selector after a digit that is no keycap', 'v1|\ufe0f|'],
    ['a second selector', '\u2764\ufe0f|\ufe0f|'],
    ['a joiner from an emoji to a letter', '\u{1f600}|\u200d|a'],
    ['a joiner after an emoji at the end', '\u{1f600}|\u200d|'],
    ['a hidden tag after an emoji', '\u{1f600}|\u{e0041}|'],
  ])('writes out %s, where it shapes nothing', (_what, marked) => {
    const [before, hidden, after] = marked.split('|') as [string, string, string];
    const spelled = [...hidden].map(
      (one) => `<U+${one.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`,
    );
    expect(nameForTerminal(before + hidden + after)).toBe(before + spelled.join('') + after);
  });

  it('has nothing in a name that reads as a written-out character and is not one', () => {
    expect(nameForTerminal('/w/<U+009D>\u009d')).toBe('/w/<U+003C>U+009D><U+009D>');
    expect(nameForTerminal('<<U+<U+')).toBe('<<U+003C>U+<U+003C>U+');
    expect(nameForTerminal('a < b <u+009D> U+ <U')).toBe('a < b <u+009D> U+ <U');
  });

  it('holds no sequence that starts in one line and ends in the next', () => {
    const across = forTerminal('a\u001b]8;;https://evil.example\nrest\u0007b\u009b2\nJc');
    // eslint-disable-next-line no-control-regex -- control characters are what is looked for
    expect(across).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u);
  });
});

describe('an error that quotes outside text is printed without its control sequences', () => {
  it('when the interface failed while rendering and ended the CLI, which exits with 1', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    start.mockImplementation(() => renderFailingInterface(new Error(`Cannot draw ${OUTSIDE}`)));
    await startCliEntry({ productRuntime: createTestProductRuntime('cedar'), commandModules: [] });
    expect(written.join('')).toBe(`Cannot draw ${OUTSIDE_SHOWN}\n`);
    expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('when a resource of the run does not close', async () => {
    const scope = createRunScope();
    scope.add('MCP server', () => Promise.reject(new Error(OUTSIDE)));
    await scope.close();
    expect(written).toEqual([`MCP server did not close cleanly: ${OUTSIDE_SHOWN}\n`]);
  });

  it('when the provider of the run does not close', async () => {
    const provider = { name: 'remote', close: () => Promise.reject(new Error(OUTSIDE)) };
    await closeRunProvider(provider as unknown as Parameters<typeof closeRunProvider>[0]);
    expect(written).toEqual([`Provider "remote" did not close cleanly: ${OUTSIDE_SHOWN}\n`]);
  });

  it('when what does not close is a provider with such a name', async () => {
    const provider = { name: OUTSIDE, close: () => Promise.reject(new Error('Busy.')) };
    await closeRunProvider(provider as unknown as Parameters<typeof closeRunProvider>[0]);
    expect(written).toEqual([`Provider "${OUTSIDE_SHOWN}" did not close cleanly: Busy.\n`]);
  });

  it('when the process guards have no session to show it in', () => {
    const remove = installTuiProcessGuards('cedar');
    try {
      process.listeners('unhandledRejection').at(-1)!(new Error(OUTSIDE), Promise.resolve());
    } finally {
      remove();
    }
    expect(written).toEqual([`\n[cedar] unhandled rejection: ${OUTSIDE_SHOWN}\n`]);
  });

  it('when a command or the startup reports it on the terminal', () => {
    new PrintTerminal().writeError(`Skipped theme: ${OUTSIDE}`);
    expect(written).toEqual([`Skipped theme: ${OUTSIDE_SHOWN}\n`]);
  });

  it('when a command or the startup says it in a line on stdout', () => {
    vi.mocked(process.stdout.write).mockImplementation(keep);
    new PrintTerminal().writeLine(`  settings: ${OUTSIDE}`);
    expect(written).toEqual([`  settings: ${OUTSIDE_SHOWN}\n`]);
  });

  it('when the memory notice of a start names its folder', () => {
    printMemoryEnableNoticeOnce(`/w/${OUTSIDE}`, createTestProductRuntime('cedar'));
    expect(written.join('')).toContain(join('/w', OUTSIDE_SHOWN));
    expect(written.join('')).not.toContain('evil.example');
  });

  it('when `--attach` refuses an argument', async () => {
    const productRuntime = createTestProductRuntime('cedar');
    const options = { productRuntime, cwd: '/w' };
    expect(await runDaemonAttachCommand(['--attach', OUTSIDE], options)).toBe(1);
    expect(written.join('')).toContain(`--attach does not take ${OUTSIDE_SHOWN}: `);
  });

  it('when a library reports it as a diagnostic', () => {
    installCliDiagnostics('cedar');
    createLogger('probe').warn('request failed', { reason: OUTSIDE } as never);
    expect(written.join('')).toContain(`reason=${OUTSIDE_SHOWN}`);
  });
});
