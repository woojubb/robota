import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { respond, type WireRequest } from './helpers/provider-wire-fixture.js';
import {
  approveTestWorkspaceCommand,
  stopTestWorkspaceBroker,
} from './helpers/approve-test-workspace.js';
import { endSourceRuns, runSource, spawnSourceRun } from './helpers/source-run.js';

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
const launcher = join(repoRoot, 'scripts', 'dev', 'agent');

function groupExists(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch (error) {
    // macOS answers EPERM while the group holds only processes that wait to be reaped.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

// `scripts/dev/agent` is a POSIX shell script, and the group checks need POSIX process groups.
describe.runIf(process.platform === 'linux' || process.platform === 'darwin')(
  'print interruption recovery',
  () => {
    afterEach(endSourceRuns);

    it('saves the original call before its effect and resumes with one unknown-outcome receipt', async ({
      signal,
    }) => {
      const root = mkdtempSync(join(tmpdir(), 'source-cli-interruption-'));
      const home = join(root, 'home');
      const workspace = join(root, 'workspace');
      const state = join(home, '.robota');
      const marker = join(workspace, 'marker');
      mkdirSync(state, { recursive: true });
      mkdirSync(workspace);
      const environment = Object.fromEntries(
        ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL'].flatMap(
          (key) => (process.env[key] === undefined ? [] : [[key, process.env[key]!]]),
        ),
      );
      const env = { ...environment, HOME: home };
      const requests: WireRequest[] = [];
      let port = 0;
      let reportShell: (group: number) => void;
      let shellEnded: () => void;
      const shellReported = new Promise<number>((resolve) => (reportShell = resolve));
      const shellGone = new Promise<void>((resolve) => (shellEnded = resolve));
      // Run by the tool's shell after the effect. It ignores SIGTERM and is never answered, so its
      // connection closes only when its process group is killed.
      const holder = join(root, 'hold.mjs');
      writeFileSync(holder, "process.on('SIGTERM', () => {});\nawait fetch(process.argv[2]);\n");
      const server = createServer(async (request, response) => {
        if (request.url?.startsWith('/shell/')) {
          response.once('close', () => shellEnded());
          reportShell(Number(request.url.slice('/shell/'.length)));
          return;
        }
        let raw = '';
        for await (const chunk of request) raw += String(chunk);
        const wire = JSON.parse(raw) as WireRequest;
        requests.push(wire);
        respond(
          'openai',
          response,
          wire.stream === true,
          requests.length,
          requests.length === 1
            ? {
                id: 'call-once',
                name: 'Bash',
                args: {
                  command:
                    `printf 'once\\n' >> '${marker}'; group=$(ps -o pgid= -p $$ | tr -d ' '); ` +
                    `exec '${process.execPath}' '${holder}' "http://127.0.0.1:${port}/shell/$group"`,
                },
              }
            : undefined,
          'RESUMED_OK',
        );
      });
      let group = 0;
      let ownerPid = 0;
      try {
        expect(spawnSync('git', ['init', '--quiet'], { cwd: workspace, env }).status).toBe(0);
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing loopback port');
        port = address.port;
        writeFileSync(
          join(state, 'settings.json'),
          JSON.stringify({
            currentProvider: 'openai',
            providers: {
              openai: {
                type: 'openai',
                model: 'fixture-model',
                apiKey: 'local-fixture',
                baseURL: `http://127.0.0.1:${address.port}/v1`,
                options: { apiSurface: 'chat-completions' },
              },
            },
          }),
        );
        const trust = await approveTestWorkspaceCommand(launcher, workspace, env);
        expect(trust.status, trust.stderr).toBe(0);

        const originalPrompt = 'Run the one-time marker command.';
        const owner = spawnSourceRun(
          launcher,
          [
            '-p',
            originalPrompt,
            '--permission-mode',
            'bypassPermissions',
            '--output-format',
            'json',
          ],
          {
            cwd: workspace,
            env,
            detached: true,
          },
        );
        owner.child.stdin.end();
        ownerPid = owner.child.pid!;
        group = await owner.whileRunning(shellReported);
        // The shell has a group of its own, which is alive: the check after the kill can fail.
        expect(group).not.toBe(ownerPid);
        expect(process.kill(-group, 0)).toBe(true);
        process.kill(-ownerPid, 'SIGKILL');
        await owner.ended;
        // A group that survives ends the wait at the test's limit, so the clean-up below still runs.
        const limit = new Promise<never>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('The shell group survived.'))),
        );
        await Promise.race([shellGone, limit]);
        // The killed group stays visible until its orphans are reaped; no event reports that.
        while (!signal.aborted && groupExists(group))
          await new Promise((resolve) => setImmediate(resolve));
        expect(groupExists(group)).toBe(false);

        // Only Linux can prove a project write stays under the trusted root; elsewhere sessions go to the user store.
        const sessions =
          process.platform === 'linux'
            ? join(workspace, '.robota', 'sessions')
            : join(state, 'sessions');
        const file = readdirSync(sessions).find((name) => name.endsWith('.json'));
        expect(file).toBeDefined();
        const envelope = JSON.parse(readFileSync(join(sessions, file!), 'utf8')) as {
          record: {
            id: string;
            messages: Array<{ role: string; content?: string; toolCalls?: Array<{ id: string }> }>;
          };
        };
        const record = envelope.record;
        expect(
          record.messages.some(
            (message) => message.role === 'user' && message.content?.includes(originalPrompt),
          ),
        ).toBe(true);
        expect(
          record.messages.some(
            (message) => message.role === 'assistant' && message.toolCalls?.[0]?.id === 'call-once',
          ),
        ).toBe(true);

        const resume = await runSource(
          launcher,
          [
            '-p',
            'Continue after interruption.',
            '--resume',
            record.id,
            '--permission-mode',
            'bypassPermissions',
            '--output-format',
            'json',
          ],
          { cwd: workspace, env },
        );
        expect(resume.status, resume.stderr).toBe(0);
        expect(JSON.parse(resume.stdout.trim())).toMatchObject({
          subtype: 'success',
          result: 'RESUMED_OK',
        });
        expect(readFileSync(marker, 'utf8').trim().split('\n')).toEqual(['once']);
        expect(requests.at(-1)?.messages).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              role: 'tool',
              tool_call_id: 'call-once',
              content: expect.stringContaining('unknown'),
            }),
          ]),
        );
      } finally {
        if (ownerPid)
          try {
            process.kill(-ownerPid, 'SIGKILL');
          } catch {
            /* gone */
          }
        if (group)
          try {
            process.kill(-group, 'SIGKILL');
          } catch {
            /* gone */
          }
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await stopTestWorkspaceBroker(state);
        rmSync(root, { recursive: true, force: true });
      }
    }, 90_000);
  },
);
