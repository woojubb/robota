/** The window `main` tells the settings is the one a conversation on the active model is planned against. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ensureStateDir } from '../base/host/node/state-dir.js';
import { main } from '../main.js';
import { saveConfig } from '../settings/config.js';
import { followAgentOutput } from '../testing/agent-output.js';

import type { createPersonalCapabilities } from '../compose.js';
import type { IAgentOutput } from '../testing/agent-output.js';

type TCapabilityOptions = Parameters<typeof createPersonalCapabilities>[0];

const composed = vi.hoisted(() => ({ with: undefined as unknown }));

vi.mock('../compose.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../compose.js')>();
  return {
    ...actual,
    createPersonalCapabilities: (options: TCapabilityOptions) => {
      composed.with = options;
      return actual.createPersonalCapabilities(options);
    },
  };
});

let home: string;
let printed: { mockRestore(): void };
let output: IAgentOutput;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'main-window-'));
  // The start prints a bearer for the person; the test has no use for it in its output.
  output = followAgentOutput();
  printed = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    output.write(String(chunk));
    return true;
  });
});

afterEach(() => {
  printed.mockRestore();
  rmSync(home, { recursive: true, force: true });
});

it.each([
  [
    'a model that accepts less input than its window',
    { contextWindow: 400_000, maxInput: 272_000 },
  ],
  ['a model of which only the most input is stated', { maxInput: 272_000 }],
])('tells the settings the most input accepted, for %s', async (_name, stated) => {
  const stateDir = join(home, 'state');
  ensureStateDir(stateDir);
  saveConfig(stateDir, {
    version: 1,
    provider: {
      type: 'openai',
      model: 'scripted-model',
      baseURL: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'SCRIPTED_KEY',
      options: { models: { 'scripted-model': stated } },
    },
  });
  const exited = main(['start', '--no-gui', '--state-dir', stateDir], {
    HOME: home,
    SCRIPTED_KEY: 'scripted-key',
    PATH: process.env['PATH'] ?? '',
  });
  await output.serving(exited);
  process.emit('SIGINT');
  expect(await exited).toBe(0);
  expect((composed.with as TCapabilityOptions).providerAuthority?.contextWindow).toBe(272_000);
});
