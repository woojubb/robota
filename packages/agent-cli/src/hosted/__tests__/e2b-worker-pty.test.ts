import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from '@homebridge/node-pty-prebuilt-multiarch';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { Sandbox } from 'e2b/dist/index.mjs';
import { startE2BWorkerProcess } from '../e2b-worker-process.js';

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
const PROMPT = 'fixture> ';

/** A real terminal line discipline/readline, rather than a mock that accepts arbitrary raw bytes. */
function interactiveBash(home: string) {
  const terminal = spawn('/bin/bash', ['--noprofile', '--norc', '-i'], {
    cwd: home,
    cols: 80,
    rows: 24,
    env: { ...process.env, HOME: home, PS1: PROMPT },
  });
  let output = '';
  let prompted!: () => void;
  const prompt = new Promise<void>((resolve) => {
    prompted = resolve;
  });
  terminal.onData((data) => {
    output += data;
    if (output.includes(PROMPT)) prompted();
  });
  let running = true;
  const exited = new Promise<{ exitCode: number }>((resolve) => {
    terminal.onExit(({ exitCode }) => {
      running = false;
      resolve({ exitCode });
    });
  });
  /** Settles at the first prompt; a shell that ends without one fails with what it printed. */
  const ready = Promise.race([
    prompt,
    exited.then(({ exitCode }) => {
      throw new Error(`bash exited ${exitCode} before its prompt: ${output}`);
    }),
  ]);
  return {
    ready,
    exited,
    output: () => output,
    write: (data: string) => terminal.write(data),
    kill: () => {
      if (running) terminal.kill('SIGKILL');
    },
  };
}

// The shell here stands for the one inside an E2B sandbox, which is always a Linux machine's.
describe.skipIf(process.platform === 'win32')('E2B bootstrap through an actual Bash PTY', () => {
  it.each([
    'prefix\u0015printf PTY_ARGUMENT_INJECTION\n#',
    'prefix\u0003suffix',
    'first\nsecond\rthird\tend\u001b',
  ])('preserves terminal control bytes as argv: %j', async (argument) => {
    const directory = mkdtempSync(join(tmpdir(), 'worker-pty-'));
    onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
    const capture = join(directory, 'argv.json');
    const shell = interactiveBash(directory);
    onTestFinished(async () => {
      shell.kill();
      await shell.exited;
    });
    const handle = {
      pid: 123,
      wait: () => shell.exited,
      disconnect: async () => undefined,
    };
    const sandbox = {
      pty: {
        create: async () => {
          await shell.ready;
          return handle;
        },
        sendInput: async (_pid: number, bytes: Uint8Array) => {
          shell.write(Buffer.from(bytes).toString('utf8'));
        },
      },
    } as unknown as Sandbox;
    const program =
      'require("node:fs").writeFileSync(process.argv[1],JSON.stringify(process.argv.slice(2)))';
    const processHandle = await startE2BWorkerProcess(
      sandbox,
      {
        command: `exec ${quote(process.execPath)} -e ${quote(program)} ${quote(capture)} ${quote(argument)}`,
        cwd: directory,
        environment: {},
        timeoutMs: 5000,
        pty: { cols: 80, rows: 24 },
        onStdout: () => undefined,
        onStderr: () => undefined,
      },
      () => undefined,
    );
    expect(await processHandle.wait(), shell.output()).toBe(0);
    expect(JSON.parse(readFileSync(capture, 'utf8'))).toEqual([argument]);
    await processHandle.disconnect();
  });
});
