import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openChildBeacon } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createShellTool } from '../shell-tool';

import type { IShellToolOptions } from '../shell-tool';
import type { IChildBeacon } from '@robota-sdk/agent-core/testing';

const TIMEOUT_MS = 1000;

let cwd: string;
let beacon: IChildBeacon;

beforeEach(async () => {
  cwd = mkdtempSync(join(tmpdir(), 'shell-stopped-'));
  beacon = await openChildBeacon();
  // The call's timeout and the kill grace run on this clock, which only the test moves.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  await beacon.close();
  rmSync(cwd, { recursive: true, force: true });
});

interface IRunning {
  readonly result: Promise<Record<string, unknown>>;
  readonly pid: number;
  abort(): void;
}

function start(command: string, options: Partial<IShellToolOptions> = {}): Omit<IRunning, 'pid'> {
  const controller = new AbortController();
  const parameters = { command, timeout: TIMEOUT_MS };
  const result = createShellTool({ cwd, ...options }).execute(parameters, {
    toolName: 'Shell',
    parameters,
    signal: controller.signal,
  });
  return {
    result: result.then(({ data }) => JSON.parse(String(data)) as Record<string, unknown>),
    abort: () => controller.abort(),
  };
}

/**
 * Once the kill has begun: its grace stays on the clock that has stopped, so it never ends a command,
 * and the look at what is left of the group goes on.
 */
const resumeTime = (): void => void vi.useRealTimers();

/** A command of a shell and the program it runs, once that program runs. */
async function startProgram(
  options: Partial<IShellToolOptions> = {},
  before = '',
): Promise<IRunning> {
  const program = join(cwd, 'program.cjs');
  writeFileSync(program, `${before}${beacon.program}`);
  const running = start(`echo started; '${process.execPath}' '${program}'; echo ended`, options);
  return { ...running, pid: (await beacon.next()).pid };
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Windows has no process group to find empty and no SIGTERM to ignore: there the whole tree is ended
// at once.
describe.skipIf(process.platform === 'win32')('a shell command the tool stops', () => {
  it('has ended, with everything it started, when an aborted call settles', async () => {
    const { result, pid, abort } = await startProgram();
    abort();
    resumeTime();
    expect(await result).toEqual({ success: false, output: 'started\n', error: 'Aborted' });
    expect(exists(pid)).toBe(false);
  });

  it('has ended when a call settles as timed out', async () => {
    const { result, pid } = await startProgram();
    vi.advanceTimersByTime(TIMEOUT_MS);
    resumeTime();
    expect(await result).toEqual({
      success: false,
      output: 'started\n',
      error: `Command timed out after ${TIMEOUT_MS}ms`,
    });
    expect(exists(pid)).toBe(false);
  });

  it('is killed after the grace when it ignores the signal, and only then reported', async () => {
    const { result, pid, abort } = await startProgram(
      {},
      `process.on('SIGTERM', () => undefined);`,
    );
    abort();
    vi.advanceTimersToNextTimer(); // the grace
    resumeTime();
    expect(await result).toMatchObject({ success: false, error: 'Aborted' });
    expect(exists(pid)).toBe(false);
  });

  it('is cleaned up after by its sandbox before the call settles', async () => {
    const outputs: string[] = [];
    const { result, abort } = await startProgram({
      sandboxClient: {
        run: () => Promise.reject(new Error('unused')),
        readFile: () => Promise.reject(new Error('unused')),
        writeFile: () => Promise.reject(new Error('unused')),
        wrapCommand: (invocation) => ({
          ...invocation,
          afterExit: (output) => {
            outputs.push(output);
            return undefined;
          },
        }),
      },
    });
    abort();
    resumeTime();
    await result;
    expect(outputs).toEqual([expect.stringContaining('started')]);
  });

  it('is killed although its owner dies during the grace', async () => {
    const program = join(cwd, 'program.cjs');
    writeFileSync(program, `process.on('SIGTERM', () => undefined);${beacon.program}`);
    const tool = new URL('../shell-tool.ts', import.meta.url).href;
    const parameters = { command: `echo started; '${process.execPath}' '${program}'; echo ended` };
    const owner = spawn(
      process.execPath,
      [
        '--conditions=source',
        '--import',
        'tsx',
        '--input-type=module',
        '-e',
        `import { createShellTool } from ${JSON.stringify(tool)};
        const controller = new AbortController();
        const parameters = ${JSON.stringify(parameters)};
        void createShellTool({ cwd: ${JSON.stringify(cwd)} }).execute(parameters, {
          toolName: 'Shell', parameters, signal: controller.signal,
        });
        process.stdin.once('data', () => {
          controller.abort();
          process.kill(process.pid, 'SIGKILL');
        });`,
      ],
      {
        cwd: fileURLToPath(new URL('../../../', import.meta.url)),
        stdio: ['pipe', 'inherit', 'inherit'],
      },
    );
    const { gone } = await beacon.next();
    owner.stdin.write('stop\n');
    await gone;
  });

  it('is over when it signals its own group, as a command that ended by that signal', async () => {
    const { result } = start('echo started; kill -TERM 0');
    // Some shells also say on standard error that the command was terminated.
    expect(await result).toEqual({
      success: true,
      output: expect.stringContaining('started'),
      exitCode: 143,
    });
  });
});
