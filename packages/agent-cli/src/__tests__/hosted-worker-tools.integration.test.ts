import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostedWorkerCliFixture } from './helpers/hosted-worker-cli.js';
import { scriptedHostedBroker } from './helpers/hosted-scripted-broker.js';

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;

// A hosted runtime proves its files from the POSIX owner and mode; Windows has neither.
describe.skipIf(process.platform === 'win32')('hosted stock CLI task-owned tools', () => {
  it('executes managed background, command hooks and file search/edit inside the worker', async () => {
    const fixture = await hostedWorkerCliFixture();
    const { f, worker, state } = fixture;
    try {
      const hookOutput = join(worker, 'hook.json');
      const backgroundOutput = join(worker, 'background.json');
      const target = join(worker, 'editable.txt');
      const probe = join(worker, 'capture.mjs');
      writeFileSync(
        probe,
        // Renamed into place, so a record that exists is a whole record.
        `import { renameSync, writeFileSync } from 'node:fs'; const partial = process.argv[2] + '.' + process.pid; writeFileSync(partial, JSON.stringify({cwd: process.cwd(), env: process.env})); renameSync(partial, process.argv[2]);`,
      );
      writeFileSync(target, 'before-worker-edit');
      const capture = (path: string): string =>
        `${quote(process.execPath)} ${quote(probe)} ${quote(path)}`;
      const settings = JSON.parse(readFileSync(join(state, 'settings.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      writeFileSync(
        join(state, 'settings.json'),
        JSON.stringify({
          ...settings,
          hooks: {
            PreToolUse: [
              { matcher: '', hooks: [{ type: 'command', command: capture(hookOutput) }] },
            ],
          },
        }),
      );
      const calls: Array<[string, Record<string, unknown>]> = [
        ['BackgroundProcess', { command: capture(backgroundOutput) }],
        // Returns once the background process has done its work, however long it takes to start.
        ['Bash', { command: `until test -f ${quote(backgroundOutput)}; do sleep 0.1; done` }],
        ['Read', { filePath: target }],
        [
          'Edit',
          { filePath: target, oldString: 'before-worker-edit', newString: 'after-worker-edit' },
        ],
        ['Glob', { pattern: '*.txt', path: worker }],
        ['Grep', { pattern: 'after-worker-edit', path: target, outputMode: 'content' }],
      ];
      const broker = scriptedHostedBroker(f, (_body, index) => {
        const next = calls[index];
        return next
          ? { tool: { name: next[0], arguments: JSON.stringify(next[1]) } }
          : { content: 'WORKER_TOOLS_COMPLETE' };
      });
      const result = await fixture.run([
        '-p',
        'Exercise task tools',
        '--permission-mode',
        'bypassPermissions',
        '--no-session-persistence',
        '--max-turns',
        '10',
      ]);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout, result.stderr).toContain('WORKER_TOOLS_COMPLETE');
      expect(readFileSync(target, 'utf8')).toBe('after-worker-edit');
      for (const path of [hookOutput, backgroundOutput]) {
        const observation = JSON.parse(readFileSync(path, 'utf8')) as {
          cwd: string;
          env: Record<string, string>;
        };
        expect(observation.cwd).toBe(worker);
        // The broker token authenticates the worker's provider, never its commands.
        expect(observation.env.OPENAI_API_KEY).toBeUndefined();
        expect(JSON.stringify(observation)).not.toContain('runtime-management-canary');
        expect(JSON.stringify(observation)).not.toContain('runtime-upstream-canary');
      }
      const results = broker.flatMap((call) =>
        ((call.body.input ?? call.body.messages) as Array<Record<string, unknown>>).filter(
          (message) => message.type === 'function_call_output' || message.role === 'tool',
        ),
      );
      const resultFor = (
        name: string,
      ): { success: boolean; output: string; error?: string; exitCode?: number } => {
        const index = calls.findIndex(([tool]) => tool === name);
        const result = results.find(
          (message) => (message.call_id ?? message.tool_call_id) === `call-${index + 1}`,
        );
        expect(result, `missing ${name} result`).toBeDefined();
        const parsed = JSON.parse(String(result!.output ?? result!.content)) as {
          success: boolean;
          output: string;
          error?: string;
          exitCode?: number;
        };
        expect(parsed.success, `${name}: ${parsed.error ?? parsed.output}`).toBe(true);
        return parsed;
      };
      resultFor('BackgroundProcess');
      // A shell that ran and failed is still a successful call: its exit code tells them apart.
      expect(resultFor('Bash').exitCode).toBe(0);
      expect(resultFor('Read').output).toBe(`[File: ${target} (1 lines)]\n1\tbefore-worker-edit`);
      expect(resultFor('Glob').output).toBe('editable.txt');
      expect(resultFor('Grep').output).toBe(`${target}:1:after-worker-edit`);
    } finally {
      await fixture.close();
    }
  });
  it('a runtime SIGTERM requests provider deletion while an actual worker shell is active', async () => {
    const fixture = await hostedWorkerCliFixture();
    const abort = new AbortController();
    const program = join(fixture.worker, 'active-shell.mjs');
    // The shell reports over a connection that keeps it alive for as long as the test holds it.
    const shell = createServer();
    const reported = new Promise<{ pid: number; cwd: string }>((resolve) => {
      shell.once('connection', (socket) => {
        let record = '';
        socket.on('data', (data) => {
          record += String(data);
          if (record.endsWith('\n')) resolve(JSON.parse(record) as { pid: number; cwd: string });
        });
        // The provider's deletion kills the shell, which may reset the connection.
        socket.on('error', () => undefined);
      });
    });
    await new Promise<void>((resolve) => shell.listen(0, '127.0.0.1', resolve));
    let pid: number | undefined;
    const receipts = (): Array<{ kind?: string; sandboxId?: string }> =>
      readFileSync(fixture.receipts, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as { kind?: string; sandboxId?: string });
    const deletions = () => receipts().filter((receipt) => receipt.kind === 'delete');
    try {
      writeFileSync(
        program,
        `import { connect } from 'node:net'; const socket = connect(${(shell.address() as AddressInfo).port}, '127.0.0.1', () => socket.write(JSON.stringify({pid: process.pid, cwd: process.cwd()}) + '\\n'));`,
      );
      scriptedHostedBroker(fixture.f, (_body, index) =>
        index === 0
          ? {
              tool: {
                name: 'Bash',
                arguments: JSON.stringify({
                  command: `${quote(process.execPath)} ${quote(program)}`,
                }),
              },
            }
          : { content: 'unexpected normal completion' },
      );
      const running = fixture.run(
        [
          '-p',
          'Run the active shell',
          '--permission-mode',
          'bypassPermissions',
          '--no-session-persistence',
          '--max-turns',
          '3',
        ],
        abort.signal,
      );
      const observed = await Promise.race([
        reported,
        running.then(({ status, stderr }) => {
          throw new Error(`run ended with ${status} before its shell started: ${stderr}`);
        }),
      ]);
      pid = observed.pid;
      expect(observed.cwd).toBe(fixture.worker);
      // No deletion while the shell is active, one once the stop has ended the run.
      expect(deletions()).toEqual([]);
      abort.abort();
      const result = await running;
      expect(result.status, result.stderr).not.toBe(0);
      expect(result.stderr).toContain('process signal stopped the hosted runtime');
      expect(deletions()).toEqual([
        expect.objectContaining({ sandboxId: fixture.f.config.worker.resource }),
      ]);
      // The mock only reports provider deletion; physical descendant termination remains cloud validation.
    } finally {
      if (pid !== undefined) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // The controlled shell may already have exited after provider deletion.
        }
      }
      await fixture.close();
      shell.close();
    }
  });
});
