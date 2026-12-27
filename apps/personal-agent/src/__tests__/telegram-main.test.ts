import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { main } from '../main.js';
import { openTelegramBroker } from '../channels/node/telegram-broker.js';
import { followAgentOutput } from '../testing/agent-output.js';
import { startScriptedModel } from '../testing/scripted-model.js';
import { createFixtureWebRoot } from '../testing/harness.js';
import { saveConfig } from '../settings/config.js';
import * as page from '../base/server/page.js';

let home: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'personal-direct-'));
  env = { HOME: home, PRODUCT_USER_STATE_DIR: home, SCRIPTED_KEY: 'model-fixture' };
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});
const options = ['--telegram-owner', '4000000001', '--telegram-token-file', 'bot.txt'];

it('requires explicit, complete, self-hosted setup with a usable approval screen', async () => {
  for (const args of [
    ['--telegram-owner', '123'],
    ['--telegram-token-file', 'bot.txt'],
    ['--telegram-notifications'],
    ['--no-gui', ...options],
    ['--telegram-owner=-11', ...options.slice(2)],
    ...['0', '@example', '1.0', '1e12', '9007199254740993'].map((value) => [
      '--telegram-owner',
      value,
      ...options.slice(2),
    ]),
  ]) {
    await expect(main(['start', ...args], env)).rejects.toThrow('Telegram');
  }
  for (const managed of [
    { PERSONAL_AGENT_PROVIDER: 'openai', PERSONAL_AGENT_MODEL: 'test' },
    { PERSONAL_AGENT_MAINTENANCE_KEY: 'fixture' },
  ]) {
    await expect(main(['start', ...options], { ...env, ...managed })).rejects.toThrow(
      'self-hosted',
    );
  }
});

it('starts the private broker after attachment and shuts it down after one model turn', async () => {
  const model = await startScriptedModel();
  const webRoot = createFixtureWebRoot();
  const output = followAgentOutput();
  vi.spyOn(page, 'resolveGuiRoot').mockReturnValue(webRoot);
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output.write(String(chunk));
    return true;
  });
  const token = '54321:synthetic_fixture';
  const file = join(home, 'bot.txt');
  const stateDir = join(home, 'state');
  writeFileSync(file, token, { mode: 0o600 });
  saveConfig(stateDir, {
    version: 1,
    provider: {
      type: 'openai',
      model: 'scripted-model',
      baseURL: model.baseURL,
      apiKeyEnv: 'SCRIPTED_KEY',
    },
  });
  model.script({ text: 'A private reply.' });
  const confirmed = Promise.withResolvers<void>();
  const sent: string[] = [];
  let closed = false;
  const running = main(['start', '--state-dir', stateDir, ...options.slice(0, 3), file], env, {
    openBot: (settings) => {
      const child = openTelegramBroker(
        settings,
        new URL('../testing/bot-broker.mjs', import.meta.url),
      );
      return {
        async request(request) {
          if (request.action === 'poll' && request.offset === 13) confirmed.resolve();
          const response = await child.request(request);
          if (request.action === 'send' && response.kind === 'sent') sent.push(request.text);
          return response;
        },
        async close() {
          await child.close();
          closed = true;
        },
      };
    },
  });
  let serving = false;
  try {
    await output.serving(running);
    serving = true;
    await confirmed.promise;
    expect(sent).toEqual(['A private reply.']);
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.authorization).toBe('Bearer model-fixture');
    expect(JSON.stringify(model.requests)).toContain('hello');
    expect(JSON.stringify(model.requests)).not.toContain(token);
    expect(output.text()).not.toContain(token);
  } finally {
    if (serving) process.emit('SIGINT');
    await running.catch(() => undefined);
    await model.close();
    rmSync(webRoot, { recursive: true, force: true });
  }
  expect(await running).toBe(0);
  expect(closed).toBe(true);
});
