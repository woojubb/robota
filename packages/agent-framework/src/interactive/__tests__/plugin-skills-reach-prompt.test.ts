/**
 * The plugin skills a session loaded reach the prompt through session start-up, so the model is
 * told about the same plugin skills the router runs.
 */

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createInteractiveSession } from '../interactive-session-init.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

const testHost = createTestFrameworkHost();

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-plugin-skill-prompt-')));
  vi.stubEnv('HOME', root);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('plugin skills at session start', () => {
  it('are named in the prompt the session builds', async () => {
    const { session } = await createInteractiveSession({
      model: 'test-model',
      host: testHost,
      cwd: root,
      provider: createScriptedProvider([]).provider,
      onTextDelta: () => {},
      onToolExecution: () => {},
      commandDescriptors: [
        {
          name: 'skills',
          kind: 'builtin-command',
          description: 'Run a skill',
          userInvocable: true,
          modelInvocable: true,
        },
      ],
      commandSemanticRoles: { skillActivation: 'skills' },
      pluginSkills: [
        {
          name: 'tidy-plugin-skill',
          description: '(helper) Tidy the workspace',
          source: 'plugin',
          skillContent: 'Tidy.',
        },
      ],
    });

    expect(session.getSystemMessage()).toContain('tidy-plugin-skill');
  });
});
