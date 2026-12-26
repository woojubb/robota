import { execFile, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';

import { stopTestWorkspaceBroker } from './helpers/approve-test-workspace.js';
import { createBuiltInBinaryEnvironment, createBuiltInBinaryRuntime } from './helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from './helpers/test-home.js';
import { endChild } from './helpers/real-runtime.js';
import { respondAnthropic, wireReceipts } from './helpers/provider-wire-fixture.js';
import { WORKSPACE_SDK_CLI } from './helpers/source-run.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';
import { TestTerminal } from './helpers/terminal.js';

// The launcher is a POSIX shell script; on Windows the CLI is started with the command it runs.
const [launcher, launcherArgs] =
  process.platform === 'win32'
    ? [process.execPath, WORKSPACE_SDK_CLI]
    : [
        fileURLToPath(new URL('../../../../scripts/dev/agent', import.meta.url)),
        ['--workspace-sdk'],
      ];
const launchArgs = [...launcherArgs, '--restricted-workspace', '--disable-update-check'];
const MODEL = 'claude-sonnet-4-6';
const READY = /Type a message or \/help/u;
const promptRequest = z.object({
  stream: z.boolean().optional(),
  model: z.literal(MODEL),
  messages: z.array(z.object({ role: z.string(), content: z.unknown() })),
});
const sessionRecord = z.object({
  record: z.object({
    messages: z.array(z.unknown()),
    history: z.array(z.object({ type: z.string(), data: z.unknown() })),
  }),
});
type Request = z.infer<typeof promptRequest>;

async function withReplay(
  respond: (request: Request, response: ServerResponse, round: number, raw: string) => void,
  run: (fixture: {
    workspace: string;
    terminal: () => TestTerminal;
    print: (prompt: string) => Promise<string>;
    saved: () => z.infer<typeof sessionRecord>['record'];
  }) => Promise<void>,
  ask?: readonly string[],
): Promise<void> {
  const scratch = makeCanonicalTempDir('robota-cli-wire-');
  const home = join(scratch, 'home');
  const state = join(scratch, 'state');
  const workspace = join(scratch, 'workspace');
  const runtime = createBuiltInBinaryRuntime(home, { PRODUCT_USER_STATE_DIR: state });
  onTestFinished(() => removeTestHome(scratch, runtime));
  const credential = randomUUID();
  const redact = (text: string): string => text.replaceAll(credential, '[redacted]');
  const cleanFailure = (error: unknown): Error =>
    new Error(redact(error instanceof Error ? error.message : String(error)));
  const terminals: TestTerminal[] = [];
  const prints: { child: ChildProcess; closed: Promise<void> }[] = [];
  let printed = '';
  let round = 0;
  let fixtureFailure: Error | undefined;
  let breakFixture: (error: Error) => void = () => undefined;
  // A request the replay refuses ends the run at once: nothing it waits for will come.
  const fixtureBroke = new Promise<never>((_, reject) => {
    breakFixture = reject;
  });
  fixtureBroke.catch(() => undefined);
  let failure: Error | undefined;
  let cleanupFailure: Error | undefined;
  const server = createServer(async (request, response) => {
    try {
      expect([request.method, request.url]).toEqual(['POST', '/v1/messages']);
      expect(request.headers['x-api-key'] === credential).toBe(true);
      let body = '';
      for await (const chunk of request) body += String(chunk);
      if (body.includes(credential))
        throw new Error('Replay credential appeared in the request body.');
      respond(promptRequest.parse(JSON.parse(body)), response, ++round, body);
    } catch (error) {
      fixtureFailure = cleanFailure(error);
      response.writeHead(400).end();
      breakFixture(fixtureFailure);
    }
  });

  try {
    for (const directory of [home, state, workspace]) mkdirSync(directory, { mode: 0o700 });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('Missing replay port.');
    writeFileSync(join(state, 'onboarded'), '1\n');
    writeFileSync(
      join(state, 'settings.json'),
      JSON.stringify({
        currentProvider: 'replay',
        providers: {
          replay: { type: 'anthropic', model: MODEL, apiKey: '$ENV:REPLAY_CREDENTIAL' },
        },
        ...(ask && { permissions: { ask } }),
      }),
    );
    await startTestHomeBroker(home, runtime);
    const env = createBuiltInBinaryEnvironment(home, {
      PRODUCT_USER_STATE_DIR: state,
      PRODUCT_TELEMETRY_ENABLED: '0',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port,
      REPLAY_CREDENTIAL: credential,
      TERM: 'xterm-256color',
      NO_COLOR: '1',
    });
    const running = run({
      workspace,
      terminal: () => {
        const terminal = new TestTerminal(
          launcher,
          [...launchArgs, '--name', 'Wire replay'],
          env,
          workspace,
          redact,
        );
        terminals.push(terminal);
        onTestFinished(async () => {
          terminal.kill();
          await terminal.exit();
        });
        return terminal;
      },
      print: (prompt) =>
        new Promise<string>((resolve, reject) => {
          const child = execFile(
            launcher,
            [...launchArgs, '--continue', '-p', prompt, '--output-format', 'json'],
            { cwd: workspace, env },
            (error, stdout, stderr) => {
              printed += stdout + stderr;
              if (error) reject(cleanFailure(error));
              else resolve(redact(stdout));
            },
          );
          prints.push({
            child,
            closed: new Promise((closed) => child.once('close', () => closed())),
          });
          onTestFinished(() => endChild(child));
        }),
      saved: () => {
        const sessions = join(state, 'sessions');
        const records = readdirSync(sessions).filter((name) => name.endsWith('.json'));
        expect(records).toHaveLength(1);
        const [record] = records;
        if (record === undefined) throw new Error('The CLI did not write a session record.');
        return sessionRecord.parse(JSON.parse(readFileSync(join(sessions, record), 'utf8'))).record;
      },
    });
    await Promise.race([running, fixtureBroke]);
    if (fixtureFailure !== undefined) throw fixtureFailure;
  } catch (error) {
    failure = fixtureFailure ?? cleanFailure(error);
  } finally {
    try {
      for (const terminal of terminals) terminal.kill();
      // A run ended early can leave a print run going, which still reads and writes the scratch.
      for (const { child } of prints) child.kill('SIGKILL');
      await Promise.all(prints.map(({ closed }) => closed));
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await Promise.all(terminals.map((terminal) => terminal.exit()));
      await stopTestWorkspaceBroker(state);
      const leaked = new Set<string>();
      if (terminals.some((terminal) => terminal.captured(credential)))
        leaked.add('terminal output');
      if (printed.includes(credential)) leaked.add('print output');
      for (const entry of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
        if (entry.name.includes(credential)) leaked.add('disposable output paths');
        if (
          entry.isFile() &&
          readFileSync(join(entry.parentPath, entry.name)).includes(credential)
        ) {
          leaked.add('disposable output files');
        }
      }
      if (leaked.size)
        cleanupFailure = new Error('Replay credential appeared in ' + [...leaked].join(', ') + '.');
    } catch (error) {
      cleanupFailure = cleanFailure(error);
    }
  }
  if (cleanupFailure) {
    throw failure
      ? new Error([failure.message, cleanupFailure.message].join('\n'))
      : cleanupFailure;
  }
  if (failure) throw failure;
}

async function exit(terminal: TestTerminal): Promise<void> {
  await terminal.type('/exit');
  await terminal.waitFor(/Exit the session\?/u);
  terminal.pty.write('\r');
  await terminal.exit();
  expect(terminal.exited?.exitCode, terminal.diagnosticTail(800)).toBe(0);
}

it('replays final-delta cache usage through the source CLI and /cost', async () => {
  const prompt = 'Exercise the streaming usage replay.';
  const finalUsage = {
    input_tokens: 400,
    cache_read_input_tokens: 9_000,
    cache_creation_input_tokens: 600,
    output_tokens: 200,
    // A charge the endpoint states for this response; nothing behind a redirected base URL trusts it.
    cost: 0.00915,
  };
  let cacheMarkersSent = false;
  await withReplay(
    (request, response, round, body) => {
      expect(round).toBe(1);
      expect(request.stream).toBe(true);
      expect(body).toContain(prompt);
      cacheMarkersSent = /"cache_control"\s*:\s*\{\s*"type"\s*:\s*"ephemeral"/u.test(body);
      respondAnthropic(response, {
        round,
        model: MODEL,
        finalContent: 'WIRE_REPLAY_OK',
        startUsage: { output_tokens: 0 },
        finalUsage,
      });
    },
    async ({ terminal, print, saved }) => {
      const tui = terminal();
      await tui.waitFor(READY);
      await tui.type(prompt);
      await tui.waitFor(/WIRE_REPLAY_OK[\s\S]*Type a message or \/help/u);
      await tui.type('/cost');
      const cost = await tui.waitFor(/Tokens:[\s\S]*Type a message or \/help/u);
      // The replay endpoint is reached through an environment-redirected base URL, which is not
      // Anthropic's own endpoint, so the request carries no cache markers there.
      expect(
        cacheMarkersSent,
        "A request to an endpoint other than Anthropic's own should carry no cache markers",
      ).toBe(false);
      expect(cost).toMatch(/Tokens:\s*10,000 input\s*\/\s*200 output/u);
      expect(cost).not.toMatch(/Cost:/u);
      // The product keeps no monthly figure, so `/cost` accepts no argument.
      await tui.type('/cost budget');
      const budget = await tui.waitFor(/Usage: \/cost[\s\S]*Type a message or \/help/u);
      expect(budget).not.toMatch(/budget persistence|No budget set/iu);
      await exit(tui);

      const { messages, history: entries } = saved();
      // The adapter states the tokens it saw but, behind an environment-redirected base URL,
      // cannot state a cost: the cost is unknown, counted as one unpriced call, not a figure and
      // not the endpoint's own bill.
      const unpricedCall = { status: 'unknown', unpriced: 1 };
      const observation = entries.find((entry) => entry.type === 'usage-observation')?.data;
      expect(observation).toMatchObject({
        usage: { promptTokens: 10_000, completionTokens: 200, cost: unpricedCall },
      });
      expect(entries.find((entry) => entry.type === 'provider-call-trace')?.data).toMatchObject({
        usage: {
          provenance: 'complete',
          promptTokens: 10_000,
          completionTokens: 200,
          totalTokens: 10_200,
          cacheReadTokens: 9_000,
          cacheWriteTokens: 600,
        },
        cost: unpricedCall,
      });

      // Another process resumes the conversation: it reports the saved messages, not its own turns.
      expect(messages.length).toBeGreaterThan(0);
      expect(JSON.parse(await print('/cost'))).toMatchObject({
        subtype: 'success',
        result: expect.stringMatching(new RegExp(`^Messages: ${messages.length}$`, 'mu')),
      });
    },
  );
});

it('approves a tool, cancels a stream, and follows up in terminal and print mode', async () => {
  const note = 'APPROVED_NOTE_CANARY';
  const prompts = {
    approval: 'Read the workspace note.',
    cancel: 'Start the answer I will cancel.',
    followup: 'Follow up in this terminal.',
    print: 'Continue in print mode.',
  };
  let disconnect: () => void = () => undefined;
  const disconnected = new Promise<void>((resolve) => {
    disconnect = resolve;
  });
  await withReplay(
    (request, response, round, body) => {
      const respond = (finalContent: string) =>
        respondAnthropic(response, {
          round,
          model: MODEL,
          finalContent,
          delivery: request.stream ? 'stream' : 'json',
        });
      switch (round) {
        case 1:
          expect(body).toContain(prompts.approval);
          expect(request.stream).toBe(true);
          respondAnthropic(response, {
            round,
            model: MODEL,
            steps: [{ id: 'note-read', name: 'Read', args: { filePath: 'note.txt' } }],
          });
          break;
        case 2:
          expect(wireReceipts('anthropic', request)).toEqual([
            expect.objectContaining({ id: 'note-read', failed: false }),
          ]);
          expect(body).toContain(note);
          respond('TOOL_APPROVED_OK');
          break;
        case 3:
          expect(body).toContain(prompts.cancel);
          expect(request.stream).toBe(true);
          response.once('close', disconnect);
          respondAnthropic(response, {
            round,
            model: MODEL,
            finalContent: 'CANCELLABLE_REPLY',
            delivery: 'hold',
          });
          break;
        case 4:
          expect(body).toContain(prompts.followup);
          expect(body).toContain('TOOL_APPROVED_OK');
          respond('FOLLOWUP_TERMINAL_OK');
          break;
        case 5:
          expect(body).toContain(prompts.print);
          expect(body).toContain('FOLLOWUP_TERMINAL_OK');
          respond('FOLLOWUP_PRINT_OK');
          break;
        default:
          throw new Error('Unexpected request after print continuation.');
      }
    },
    async ({ workspace, terminal, print, saved }) => {
      writeFileSync(join(workspace, 'note.txt'), note);
      const tui = terminal();
      await tui.waitFor(READY);
      await tui.type(prompts.approval);
      await tui.waitFor(/> Allow \[y\]/u);
      tui.pty.write('y');
      await tui.waitFor(/TOOL_APPROVED_OK[\s\S]*Type a message or \/help/u);

      await tui.type(prompts.cancel);
      await tui.waitFor(/CANCELLABLE_REPLY/u);
      tui.pty.write('\x1b');
      await tui.during(disconnected, 'the provider stream closed');
      await tui.waitFor(/^ *Idle +\|/mu);
      await tui.type(prompts.followup);
      await tui.waitFor(/FOLLOWUP_TERMINAL_OK[\s\S]*Type a message or \/help/u);
      // Windows has no signal that asks a program to end, so there the person leaves.
      if (process.platform === 'win32') await exit(tui);
      else tui.pty.kill('SIGTERM');
      await tui.exit();
      expect(saved().history).toContainEqual(
        expect.objectContaining({
          type: 'system',
          data: expect.objectContaining({ content: 'Interrupted by user.' }),
        }),
      );

      expect(JSON.parse(await print(prompts.print))).toMatchObject({
        type: 'result',
        subtype: 'success',
        result: 'FOLLOWUP_PRINT_OK',
      });
    },
    ['Read'],
  );
});
