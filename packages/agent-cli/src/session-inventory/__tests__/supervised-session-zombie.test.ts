import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { expect, it, onTestFinished } from 'vitest';

import { openSupervisedTestRoot } from '../../__tests__/helpers/real-runtime.js';
import { listSupervisedSessions } from '../supervised-session-control.js';

const ID = '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';

// A process that exits remains a zombie until its parent reaps it. Perl's explicit waitpid lets
// this exercise the actual Linux state even under a container whose PID 1 normally reaps orphans,
// and its SIGCHLD says when that state is reached.
it.runIf(process.platform === 'linux' && existsSync('/usr/bin/perl'))(
  'confirms a stopped registered process even when its parent has not yet reaped it',
  async ({ signal }) => {
    const { scratch, root } = openSupervisedTestRoot(signal);
    const moduleUrl = new URL('../supervised-session-control.ts', import.meta.url).href;
    const loader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const worker = `import { startSupervisedControl } from ${JSON.stringify(moduleUrl)};
      const control = await startSupervisedControl({
        id: process.env.ZOMBIE_TEST_ID, root: process.env.ZOMBIE_TEST_ROOT,
        onStop: () => { void control.close().then(() => {
          process.stdout.write('CLOSED\\n');
          process.stdin.once('data', () => process.exit(0));
        }); },
      });
      process.stdout.write('READY\\n');`;
    const parent = spawn(
      '/usr/bin/perl',
      [
        '-e',
        '$|=1; $SIG{CHLD}=sub { print "EXITED\\n" }; my $pid=fork(); die "fork" unless defined $pid; if (!$pid) { exec @ARGV or die "exec"; } print "PID:$pid\\n"; $SIG{TERM}=sub { kill 9,$pid; waitpid($pid,0); exit 0; }; while (1) { sleep 1; }',
        process.execPath,
        '--import',
        loader,
        '--conditions=product-source',
        '--input-type=module',
        '-e',
        worker,
      ],
      {
        env: { PATH: process.env.PATH, HOME: scratch, ZOMBIE_TEST_ROOT: root, ZOMBIE_TEST_ID: ID },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const exited = once(parent, 'exit');
    // Its handler ends the worker and reaps it, so the parent is asked to end rather than killed.
    onTestFinished(async () => {
      parent.kill('SIGTERM');
      await exited;
    });
    let stdout = '';
    let stderr = '';
    parent.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    parent.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    /** Settles once the worker or its parent has printed the line; one that left before says no more. */
    const said = (line: RegExp): Promise<RegExpExecArray> =>
      new Promise((resolve, reject) => {
        const look = (): void => {
          const match = line.exec(stdout);
          if (match) resolve(match);
          else if (stdout.includes('EXITED'))
            reject(new Error(`The worker left before ${line}: ${stderr}`));
        };
        const parentLeft = (): void =>
          reject(new Error(`The worker's parent left before ${line}: ${stderr}`));
        exited.then(parentLeft, parentLeft);
        parent.stdout.on('data', look);
        look();
      });
    const pid = Number((await said(/PID:(\d+)\n/u))[1]);
    await said(/READY\n/u);
    const deadline = new AbortController().signal;
    expect(await listSupervisedSessions(root, undefined, { deadline })).toEqual([
      expect.objectContaining({ id: ID, liveness: 'alive', control: 'available' }),
    ]);
    let pauses = 0;
    await stopSupervisedSession(ID, root, undefined, {
      deadline,
      clock: {
        now: () => 0,
        pause: async () => {
          pauses += 1;
          if (pauses === 1) {
            await said(/CLOSED\n/u);
          } else if (pauses === 2) {
            // The registration was gone at this look, and the wait went on for the live process.
            parent.stdin.write('exit\n');
            await said(/EXITED\n/u);
          } else {
            throw new Error('The wait went on although the registered process has exited.');
          }
        },
      },
    });
    expect(pauses).toBe(2);
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    expect(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0]).toBe('Z');
    expect(await listSupervisedSessions(root)).toEqual([]);
  },
);
