import { spawn, type ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { promptInput } from '../cli-input.js';
import { PrintTerminal } from '../print-terminal.js';

/** Children still running, so that a test ended by its timeout leaves none behind. */
const children = new Set<ChildProcess>();

afterEach(() => {
  for (const child of children) child.kill('SIGKILL');
  children.clear();
  vi.restoreAllMocks();
});

/** Run `source` in an isolated process and collect its output once it has closed. */
function runIsolated(
  source: string,
  input: string,
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source]);
    children.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (status) => {
      children.delete(child);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(input);
  });
}

/** Exact stream boundary fixture, not a PTY or a replacement prompt implementation.
 * PassThrough resumes once explicitly and once when its data listener enables flowing mode.
 */
function replaceStdin(options: { isTTY: boolean; wasRaw: boolean }) {
  const rawCalls: boolean[] = [];
  const counts = { resumed: 0, pauseCalls: 0 };
  const input = Object.assign(new PassThrough(), {
    isTTY: options.isTTY,
    isRaw: options.wasRaw,
    setRawMode(raw: boolean) {
      rawCalls.push(raw);
      input.isRaw = raw;
    },
  });
  const resume = input.resume.bind(input);
  const pause = input.pause.bind(input);
  input.resume = () => {
    counts.resumed++;
    return resume();
  };
  input.pause = () => {
    counts.pauseCalls++;
    return pause();
  };
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
  const written: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
    written.push(String(text));
    return true;
  });
  return { input, rawCalls, counts, written };
}

describe('terminal I/O before the ownership move', () => {
  it('reads a real readline answer from piped stdin and removes its data listener', async () => {
    const moduleUrl = new URL('../print-terminal.ts', import.meta.url).href;
    const child = await runIsolated(
      `import { PrintTerminal } from ${JSON.stringify(moduleUrl)};
       const before = process.stdin.listenerCount('data');
       const answer = await new PrintTerminal().prompt('Answer: ');
       console.error(JSON.stringify({ answer, listeners: process.stdin.listenerCount('data'), before }));`,
      '  actual answer  \n',
    );
    expect(child.status).toBe(0);
    expect(child.stdout).toBe('Answer: ');
    expect(JSON.parse(child.stderr)).toEqual({
      answer: '  actual answer  ',
      listeners: 0,
      before: 0,
    });
  });

  it.each([
    {
      masked: true,
      wasRaw: false,
      chunks: [' ab', '\x7f', 'c\rignored'],
      answer: 'ac',
      echo: 'Key: ***\b \b*\n',
    },
    {
      masked: false,
      wasRaw: true,
      chunks: ['xy', '\b', 'z\nignored'],
      answer: 'xz',
      echo: 'Key: xy\b \bz\n',
    },
    { masked: true, wasRaw: true, chunks: ['\b\x7f', 'ok', '\n'], answer: 'ok', echo: 'Key: **\n' },
  ])(
    'restores raw state and cleans up successful masked=$masked priorRaw=$wasRaw input',
    async ({ masked, wasRaw, chunks, answer, echo }) => {
      const { input, rawCalls, counts, written } = replaceStdin({ isTTY: true, wasRaw });
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => undefined as never);
      const pending = promptInput('Key: ', masked);
      for (const chunk of chunks) input.write(chunk);
      expect(await pending).toBe(answer);
      expect(written.join('')).toBe(echo);
      expect({
        rawCalls,
        isRaw: input.isRaw,
        dataListeners: input.listenerCount('data'),
        paused: input.isPaused(),
        ...counts,
      }).toEqual({
        rawCalls: [true, wasRaw],
        isRaw: wasRaw,
        dataListeners: 0,
        paused: true,
        resumed: 2,
        pauseCalls: 1,
      });
      expect(exit).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    'Ctrl-C exits only the isolated child and restores prior raw=%s',
    async (wasRaw) => {
      const child = await runPromptStreamFixture({
        masked: true,
        wasRaw,
        chunks: ['x', '\x03ignored'],
      });
      expect(child.status).toBe(0);
      expect(child.stdout).toBe('Key: *\n');
      expect(JSON.parse(child.stderr)).toEqual({
        answer: null,
        rawCalls: [true, wasRaw],
        isRaw: wasRaw,
        dataListeners: 0,
        paused: true,
        resumed: 2,
        pauseCalls: 1,
        exitCode: 0,
      });
    },
  );
  it('keeps stdout formatting distinct from newline-terminated errors', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const terminal = new PrintTerminal();
    terminal.write('raw');
    terminal.writeLine('line');
    terminal.writeMarkdown('**markdown**');
    terminal.writeError('failure');
    expect(stdout.mock.calls.map(([text]) => text)).toEqual(['raw', 'line\n', '**markdown**']);
    expect(stderr.mock.calls.map(([text]) => text)).toEqual(['failure\n']);
  });

  it.each([
    ['', 1],
    [' 1 ', 0],
    ['2', 1],
    ['0', 1],
    ['3', 1],
    ['invalid', 1],
  ])('preserves selection default and one-based parsing for %j', async (answer, expected) => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const terminal = new PrintTerminal();
    const prompt = vi.spyOn(terminal, 'prompt').mockResolvedValue(answer);
    expect(await terminal.select(['first', 'second'], 1)).toBe(expected);
    expect(stdout.mock.calls.map(([text]) => text)).toEqual(['    1) first\n', '  > 2) second\n']);
    expect(prompt).toHaveBeenCalledExactlyOnceWith('  Choose [1-2] (default: second): ');
  });

  it('rejects non-TTY prompt intake without waiting for input', async () => {
    const { input, written } = replaceStdin({ isTTY: false, wasRaw: false });
    // Nothing is ever typed or ended here, so a prompt that waited for input would never settle.
    const refused: Error = await promptInput('Key: ', true).then(
      () => {
        throw new Error('the prompt was answered');
      },
      (error: Error) => error,
    );
    expect(written.join('')).toBe('Key: ');
    expect(refused.message).toContain('Cannot prompt for input: stdin is not a TTY.');
    expect(refused.message).toContain('Set your API key via environment variable instead:');
    expect(input.listenerCount('data')).toBe(0);
  });
});

/** The stream boundary of `replaceStdin`, in a child whose real exit is under test. */
function runPromptStreamFixture(options: { masked: boolean; wasRaw: boolean; chunks: string[] }) {
  const moduleUrl = new URL('../cli-input.ts', import.meta.url).href;
  return runIsolated(
    `import { PassThrough } from 'node:stream';
     import { promptInput } from ${JSON.stringify(moduleUrl)};
     const options = ${JSON.stringify(options)};
     const input = new PassThrough();
     const rawCalls = [];
     let resumed = 0, pauseCalls = 0, answer = null;
     input.isTTY = true;
     input.isRaw = options.wasRaw;
     input.setRawMode = (raw) => { rawCalls.push(raw); input.isRaw = raw; };
     const resume = input.resume.bind(input), pause = input.pause.bind(input);
     input.resume = () => { resumed++; return resume(); };
     input.pause = () => { pauseCalls++; return pause(); };
     Object.defineProperty(process, 'stdin', { value: input });
     process.once('exit', (exitCode) => {
       process.stderr.write(JSON.stringify({ answer, rawCalls, isRaw: input.isRaw, dataListeners: input.listenerCount('data'), paused: input.isPaused(), resumed, pauseCalls, exitCode }));
     });
     const pending = promptInput('Key: ', options.masked);
     for (const chunk of options.chunks) input.write(chunk);
     answer = await pending;`,
    '',
  );
}
