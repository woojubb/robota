import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { buildRuntimeSession } from '@robota-sdk/agent-framework';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createPersonalAgent } from '../base/sessions/agent.js';
import { createProviderFromProfile } from '../settings/provider.js';
import { PERSONAL_CONTRIBUTIONS } from '../compose.js';

const MODEL = 'gpt-5';
let stateDir: string;
const sessions: ReturnType<typeof buildRuntimeSession>[] = [];

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'personal-composer-'));
});

afterEach(async () => {
  try {
    await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
  } finally {
    rmSync(stateDir, { recursive: true, force: true });
  }
});

function openChat(agent: ReturnType<typeof createPersonalAgent>) {
  const chat = buildRuntimeSession(agent.chatRecipe());
  sessions.push(chat);
  return chat;
}

describe('Personal Agent composer commands', () => {
  it('applies only user-selected safe modes and verified effort levels, to the selected chat', async () => {
    const scripted = createScriptedProvider([{ text: 'first' }, { text: 'second' }]);
    const agent = createPersonalAgent({
      contributions: PERSONAL_CONTRIBUTIONS,
      stateDir,
      model: MODEL,
      provider: {
        ...scripted.provider,
        effortTable: () => ({
          verifiedAt: 'test',
          sourceUrl: 'https://example.test',
          models: {
            [MODEL]: {
              defaultEffort: 'low',
              supportedEfforts: ['low', 'high'],
              nativeControlId: 'test-effort',
            },
          },
        }),
      },
    });
    const main = openChat(agent);
    const side = openChat(agent);
    await Promise.all([main.whenInitialized(), side.whenInitialized()]);
    const catalog = main.listCommands();
    const mode = catalog.find((command) => command.name === 'mode');
    const effort = catalog.find((command) => command.name === 'effort');
    expect(mode?.modelInvocable).toBe(false);
    expect(effort?.modelInvocable).toBe(false);
    expect(mode?.subcommands?.map((item) => item.name)).toEqual(['plan', 'default', 'acceptEdits']);
    expect(effort?.subcommands?.map((item) => item.name)).toEqual([
      'auto',
      'none',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);

    expect(main.getStatusSnapshot()).toMatchObject({
      permissionMode: 'acceptEdits',
      effort: 'auto',
    });
    for (const rejected of ['bypassPermissions', 'auto']) {
      expect(await main.executeCommand('mode', rejected)).toMatchObject({ success: false });
    }
    expect(await main.executeCommand('effort', 'max')).toMatchObject({ success: false });
    expect(await main.executeCommand('mode', 'plan', 'model')).toMatchObject({ success: false });
    expect(await main.executeCommand('effort', 'high', 'model')).toMatchObject({ success: false });
    expect(main.getStatusSnapshot()).toMatchObject({
      permissionMode: 'acceptEdits',
      effort: 'auto',
    });

    expect(await main.executeCommand('mode', 'plan')).toMatchObject({ success: true });
    expect(await main.executeCommand('effort', 'high')).toMatchObject({ success: true });
    expect(main.getStatusSnapshot()).toMatchObject({ permissionMode: 'plan', effort: 'high' });
    expect(side.getStatusSnapshot()).toMatchObject({
      permissionMode: 'acceptEdits',
      effort: 'auto',
    });
    expect((await (await main.submit('Main chat')).completed).response).toBe('first');
    expect((await (await side.submit('Side chat')).completed).response).toBe('second');
    expect(scripted.chatOptions[0]).toMatchObject({ model: MODEL, effort: 'high' });
    expect(scripted.chatOptions[1]?.effort ?? 'auto').toBe('auto');

    expect(await main.executeCommand('effort', 'auto')).toMatchObject({
      success: true,
      data: { effort: { selection: 'auto', effective: 'low', disposition: 'model-default' } },
    });
    expect(await main.executeCommand('mode', 'default')).toMatchObject({ success: true });
    expect(main.getStatusSnapshot()).toMatchObject({ permissionMode: 'default', effort: 'auto' });

    const goal = agent.openSession({
      sessionName: 'Scheduled work',
      permissionMode: 'plan',
      instructions: '',
    });
    sessions.push(goal);
    expect(goal.listCommands().map((command) => command.name)).not.toContain('mode');
    expect(goal.listCommands().map((command) => command.name)).not.toContain('effort');
  });

  it('reports the default and refuses effort changes for an OpenAI-compatible gateway', async () => {
    const provider = createProviderFromProfile(
      { type: 'openai', model: MODEL, baseURL: 'https://example.test/v1', apiKeyEnv: 'MODEL_KEY' },
      { MODEL_KEY: 'fixture-key' },
    );
    const chat = openChat(
      createPersonalAgent({
        contributions: PERSONAL_CONTRIBUTIONS,
        stateDir,
        model: MODEL,
        provider,
      }),
    );
    const effort = chat.listCommands().find((command) => command.name === 'effort');
    expect(effort).toBeDefined();
    expect(await chat.executeCommand('effort', '')).toMatchObject({
      success: true,
      message: 'This model has no effort levels, so it uses its default.',
    });
    expect(await chat.executeCommand('effort', 'high')).toMatchObject({ success: false });
    expect(chat.getStatusSnapshot().effort).toBe('auto');
  });
});
