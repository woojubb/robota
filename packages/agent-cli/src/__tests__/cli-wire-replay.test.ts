import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';
import { z } from 'zod';

import { createBuiltInBinaryEnvironment } from './helpers/product-runtime.js';
import { respondAnthropic } from './helpers/provider-wire-fixture.js';
import { TestTerminal } from './helpers/terminal.js';

const launcher = fileURLToPath(new URL('../../../../scripts/dev/agent', import.meta.url));
const MODEL = 'claude-sonnet-4-6';
const PROMPT = 'Exercise the streaming usage replay.';
const ANSWER = 'WIRE_REPLAY_OK';
const FINAL_USAGE = {
  input_tokens: 400,
  cache_read_input_tokens: 9_000,
  cache_creation_input_tokens: 600,
  output_tokens: 200,
  // The endpoint's bill for this response, independent of the SDK's price calculation.
  cost: 0.00915,
};
const promptRequest = z.object({ stream: z.literal(true), model: z.literal(MODEL) });
const sessionRecord = z.object({
  record: z.object({ history: z.array(z.object({ type: z.string(), data: z.unknown() })) }),
});

it.skipIf(process.platform === 'win32')(
  'replays final-delta cache usage through the source CLI and /cost',
  async () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'robota-cli-wire-')));
    const home = join(scratch, 'home');
    const state = join(scratch, 'state');
    const workspace = join(scratch, 'workspace');
    const credential = randomUUID();
    let requestCount = 0;
    let fixtureFailure: unknown;
    let cacheMarkersSent = false;
    let terminal: TestTerminal | undefined;
    const server = createServer(async (request, response) => {
      ++requestCount;
      try {
        expect([request.method, request.url]).toEqual(['POST', '/v1/messages']);
        expect(request.headers['x-api-key'] === credential).toBe(true);
        let body = '';
        for await (const chunk of request) body += String(chunk);
        promptRequest.parse(JSON.parse(body));
        expect(body).toContain(PROMPT);
        cacheMarkersSent = /"cache_control"\s*:\s*\{\s*"type"\s*:\s*"ephemeral"/u.test(body);
        respondAnthropic(response, {
          round: requestCount,
          model: MODEL,
          finalContent: ANSWER,
          startUsage: { output_tokens: 0 },
          finalUsage: FINAL_USAGE,
        });
      } catch (error) {
        fixtureFailure = error;
        response.writeHead(400).end();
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
        }),
      );

      terminal = new TestTerminal(
        launcher,
        [
          '--workspace-sdk',
          '--restricted-workspace',
          '--disable-update-check',
          '--name',
          'Wire replay',
        ],
        createBuiltInBinaryEnvironment(home, {
          PRODUCT_USER_STATE_DIR: state,
          PRODUCT_TELEMETRY_ENABLED: '0',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + address.port,
          REPLAY_CREDENTIAL: credential,
          TERM: 'xterm-256color',
          NO_COLOR: '1',
        }),
        workspace,
      );
      await terminal.waitFor(/Type a message or \/help/u);
      await terminal.type(PROMPT);
      await terminal.waitFor(/WIRE_REPLAY_OK[\s\S]*Type a message or \/help/u);
      await terminal.type('/cost');
      const cost = await terminal.waitFor(/Tokens:[\s\S]*Type a message or \/help/u);
      expect(fixtureFailure).toBeUndefined();
      expect(requestCount).toBe(1);
      expect(cacheMarkersSent, 'The streamed request should mark the cacheable prompt prefix').toBe(
        true,
      );
      expect(cost).toMatch(/Tokens:\s*10,000 input\s*\/\s*200 output/u);
      expect(cost).toMatch(/Cost:\s*\$0\.0092\b/u);
      await terminal.type('/exit');
      await terminal.waitFor(/Exit the session\?/u);
      terminal.pty.write('\r');
      await terminal.exit();
      expect(terminal.exited?.exitCode).toBe(0);

      const sessions = join(state, 'sessions');
      const records = readdirSync(sessions).filter((name) => name.endsWith('.json'));
      expect(records).toHaveLength(1);
      const [record] = records;
      if (record === undefined) throw new Error('The CLI did not write a session record.');
      const {
        record: { history },
      } = sessionRecord.parse(JSON.parse(readFileSync(join(sessions, record), 'utf8')));
      expect(history.find((entry) => entry.type === 'usage-observation')?.data).toMatchObject({
        usage: { costUsd: expect.closeTo(FINAL_USAGE.cost, 12) },
      });
      expect(history.find((entry) => entry.type === 'provider-call-trace')?.data).toMatchObject({
        promptTokens: 10_000,
        completionTokens: 200,
        cacheReadTokens: 9_000,
        cacheWriteTokens: 600,
      });
      expect(terminal.all().includes(credential)).toBe(false);
      for (const entry of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        expect(
          readFileSync(join(entry.parentPath, entry.name)).includes(credential),
          entry.name,
        ).toBe(false);
      }
    } finally {
      if (terminal && terminal.exited === undefined) terminal.pty.kill();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(scratch, { recursive: true, force: true });
    }
  },
  150_000,
);
