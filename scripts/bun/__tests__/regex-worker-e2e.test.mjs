import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertHostileRun,
  parseProcessTable,
  regexWorkflow,
  runRegexWorkerE2e,
  workerProcesses,
} from '../../../packages/agent-cli/scripts/e2e-regex-worker.mjs';

// The compiled-binary case needs Bun to run for real (CI's Build Bun jobs). Its verdicts do not: they are checked
// on built run records, and the runs themselves against stand-in executables that behave as the packaged CLI does.

const shellQuote = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

/**
 * A stand-in for the packaged CLI, in the way `mode` says the regex worker behaves on the hostile run. It keeps
 * its worker until a file named by `release` and that worker's id exists. The shell line starts Node, whose path a
 * shebang could not carry with a space.
 */
function fakeCli(mode, { release, pidLog }) {
  return `#!/bin/sh
':' //; exec ${shellQuote(process.execPath)} "$0" "$@"
const { spawn } = require('node:child_process');
const { appendFileSync, existsSync, readFileSync } = require('node:fs');
const mode = ${JSON.stringify(mode)};
const release = ${JSON.stringify(release)};
const pidLog = ${JSON.stringify(pidLog)};
const args = process.argv.slice(2);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const finish = (subtype, result, code) =>
  process.stdout.write(JSON.stringify({ type: 'result', result, subtype }) + '\\n', () => process.exit(code));

if (args[0] === '-e') {
  // The regex worker: the real one is this executable started again with a bootstrap that names boundedRegexReplace.
  setTimeout(() => {}, 120000);
} else if (args[0] === 'trust') {
  if (args[1] === 'status') process.stdout.write('Workspace trust: trusted\\n');
} else if (args[0] === '--configure-provider') {
  process.stdout.write('saved\\n');
} else if (args[0] === '-p') {
  (async () => {
    const file = args[1].replace('/workflows run ', '');
    const timeoutMs = JSON.parse(readFileSync(file, 'utf8')).nodes[1].timeoutMs;
    if (timeoutMs >= 30000) {
      if (mode === 'orphan') {
        const worker = spawn(process.argv[1], ['-e', 'const boundedRegexReplace = 1;'], { detached: true, stdio: 'ignore' });
        worker.unref();
        appendFileSync(pidLog, worker.pid + '\\n');
      }
      return finish('success', 'Workflow completed in 5ms.\\nOutputs: {\\n  "regex.text": "robota # workers #"\\n}', 0);
    }
    const refusal = 'Workflow failed (' + (timeoutMs + 20) + 'ms): regex: Task execution timed out after ' + timeoutMs + 'ms';
    const worker = spawn(process.argv[1], ['-e', 'const boundedRegexReplace = 1;'], { stdio: 'ignore', detached: mode === 'leak' });
    if (mode === 'hang') return;
    while (!existsSync(release + worker.pid)) await sleep(20);
    if (mode === 'leak') {
      worker.unref();
    } else {
      const gone = new Promise((resolve) => worker.once('exit', resolve));
      worker.kill('SIGKILL');
      await gone;
    }
    return finish('error', refusal, 1);
  })();
}
`;
}

/** A stand-in in a directory of its own, and the options that leave no verdict to the machine's speed. */
function standIn(mode) {
  const directory = mkdtempSync(join(tmpdir(), 'regex-worker-fake-'));
  const fake = join(directory, 'fake-agent');
  const release = join(directory, 'release-');
  const pidLog = join(directory, 'workers');
  writeFileSync(fake, fakeCli(mode, { release, pidLog }));
  chmodSync(fake, 0o755);
  let expireLeftover;
  return {
    fake,
    options: {
      hostileTimeoutsMs: [600],
      hostileInput: 'x',
      // The stand-in ends only after a sample has seen its worker, and a worker it leaves meets the limit once seen.
      async listWorkers(binary) {
        const workers = await workerProcesses(binary);
        for (const { pid } of workers) writeFileSync(`${release}${pid}`, '');
        if (workers.length > 0) expireLeftover?.();
        return workers;
      },
      schedule(expire, _ms, step) {
        expireLeftover = step === 'leftover' ? expire : undefined;
        return () => {};
      },
    },
    remove() {
      if (existsSync(pidLog)) {
        for (const pid of readFileSync(pidLog, 'utf8').split('\n').map(Number).filter(Boolean)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* Already gone. */
          }
        }
      }
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/** The record of a hostile run that ended in the timeout refusal, with `changes` applied. */
function hostileRun({ envelope = {}, ...changes } = {}) {
  return {
    status: 1,
    signal: null,
    stdout: `${JSON.stringify({
      type: 'result',
      subtype: 'error',
      result: 'Workflow failed (620ms): regex: Task execution timed out after 600ms',
      ...envelope,
    })}\n`,
    stderr: '',
    overran: false,
    ...changes,
  };
}

const refusalAfter = (limit) => ({
  result: `Workflow failed (620ms): regex: Task execution timed out after ${limit}ms`,
});
const judge = (run) => () => assertHostileRun(run, 600);

describe('regex worker e2e verdicts', () => {
  it.each([
    ['the configured timeout', hostileRun()],
    ['the remaining node deadline', hostileRun({ envelope: refusalAfter(599) })],
  ])('accepts a refusal that reports %s', (_case, run) => {
    expect(judge(run)).not.toThrow();
  });

  it.each([
    ['a timeout beyond the node deadline', { envelope: refusalAfter(601) }, /against a 600ms/u],
    ['a timeout of zero', { envelope: refusalAfter(0) }, /against a 600ms/u],
    ['a hang', { overran: true }, /The hostile run hung/u],
    [
      'a crash',
      { envelope: { result: 'Workflow failed (5ms): regex: Isolated regex execution failed' } },
      /did not end as the node's timeout refusal/u,
    ],
    [
      'a silent pass',
      { status: 0, envelope: { subtype: 'success', result: 'Workflow completed in 20ms.' } },
      /did not end as the node's timeout refusal/u,
    ],
  ])('refuses %s', (_case, changes, verdict) => {
    expect(judge(hostileRun(changes))).toThrow(verdict);
  });

  it('reads the rows of a process table whose command lines hold line breaks', () => {
    const table = [
      '  101     1 /usr/bin/agent',
      '  202   101 /usr/bin/agent -e',
      'const boundedRegexReplace = 1;',
      '  303     1 /usr/bin/other',
    ].join('\n');
    expect(parseProcessTable(table)).toEqual([
      { pid: 101, ppid: 1, command: '/usr/bin/agent' },
      { pid: 202, ppid: 101, command: '/usr/bin/agent -e\nconst boundedRegexReplace = 1;' },
      { pid: 303, ppid: 1, command: '/usr/bin/other' },
    ]);
  });

  it('writes the node timeout into the regex node the run is bounded by', () => {
    const workflow = regexWorkflow({ text: 't', search: 's', replacement: 'r', timeoutMs: 1234 });
    expect(workflow.nodes.find((node) => node.nodeType === 'text-replace')?.timeoutMs).toBe(1234);
  });

  describe.skipIf(process.platform === 'win32')('against real processes', () => {
    it('finds a process that carries the worker bootstrap', async () => {
      const held = spawn(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000); // boundedRegexReplace'],
        { stdio: 'ignore' },
      );
      const gone = once(held, 'exit');
      try {
        await once(held, 'spawn');
        expect(await workerProcesses(process.execPath)).toContainEqual({
          pid: held.pid,
          ppid: process.pid,
        });
      } finally {
        held.kill('SIGKILL');
        await gone;
      }
    });

    it('passes a stand-in that ends the hostile run through a worker it kills', async () => {
      const { fake, options, remove } = standIn('ok');
      try {
        await expect(runRegexWorkerE2e(fake, options)).resolves.toMatch(
          /^regex-worker=passed; .*leaked=0; recovery=passed$/u,
        );
      } finally {
        remove();
      }
    });

    it('ends the limit of a run with the run, while the process table is still being read', async () => {
      const { fake, options, remove } = standIn('ok');
      let limitOff;
      let slow = true;
      try {
        await expect(
          runRegexWorkerE2e(fake, {
            ...options,
            schedule(expire, ms, step) {
              const cancel = options.schedule(expire, ms, step);
              if (step !== 'run') return cancel;
              let off;
              limitOff = new Promise((resolve) => (off = resolve));
              return () => {
                cancel();
                off();
              };
            },
            // The first look of the first run returns only once that run's limit is off.
            async listWorkers(binary) {
              if (slow) {
                slow = false;
                await limitOff;
              }
              return options.listWorkers(binary);
            },
          }),
        ).resolves.toMatch(/^regex-worker=passed/u);
      } finally {
        remove();
      }
    });

    it('repeats a run that no look at the process table fell into, with a longer timeout', async () => {
      const { fake, options, remove } = standIn('ok');
      const seen = [];
      const unseen = async (binary) => {
        const workers = await options.listWorkers(binary);
        seen.push(...workers.map(({ pid }) => pid));
        return new Set(seen).size > 1 ? workers : [];
      };
      try {
        await expect(
          runRegexWorkerE2e(fake, { ...options, hostileTimeoutsMs: [600, 700], listWorkers: unseen }),
        ).resolves.toMatch(/^regex-worker=passed/u);
        expect(new Set(seen).size).toBe(2);
        await expect(
          runRegexWorkerE2e(fake, {
            ...options,
            hostileTimeoutsMs: [600, 700],
            listWorkers: async (binary) => (await options.listWorkers(binary), []),
          }),
        ).rejects.toThrow(/No hostile run had a regex worker child process/u);
      } finally {
        remove();
      }
    });

    it('detects a worker orphaned as soon as its CLI exits', async () => {
      const { fake, options, remove } = standIn('orphan');
      try {
        await expect(runRegexWorkerE2e(fake, options)).rejects.toThrow(
          /Ordinary run:.*outlived the run/u,
        );
      } finally {
        remove();
      }
    });

    it('leaves an unrelated matching worker running', async () => {
      const { fake, options, remove } = standIn('ok');
      const unrelated = spawn(fake, ['-e', 'const boundedRegexReplace = 1;'], { stdio: 'ignore' });
      try {
        await once(unrelated, 'spawn');
        await expect(runRegexWorkerE2e(fake, options)).resolves.toMatch(/^regex-worker=passed/u);
        expect(unrelated.exitCode).toBeNull();
        expect(unrelated.signalCode).toBeNull();
        expect(() => process.kill(unrelated.pid, 0)).not.toThrow();
      } finally {
        unrelated.kill('SIGKILL');
        remove();
      }
    });

    it('kills and refuses a run that reaches its limit', async () => {
      const { fake, options, remove } = standIn('hang');
      let expire;
      try {
        await expect(
          runRegexWorkerE2e(fake, {
            ...options,
            schedule(limit) {
              expire = limit;
              return () => {};
            },
            // The limit of the run that has a worker expires once that worker is seen.
            async listWorkers(binary) {
              const workers = await workerProcesses(binary);
              if (workers.length > 0) expire();
              return workers;
            },
          }),
        ).rejects.toThrow(/The hostile run hung/u);
      } finally {
        remove();
      }
    });

    it('refuses a run that ends while its worker is still running', async () => {
      const { fake, options, remove } = standIn('leak');
      try {
        await expect(runRegexWorkerE2e(fake, options)).rejects.toThrow(
          /Hostile run:.*outlived the run/u,
        );
      } finally {
        remove();
      }
    });
  });
});
