import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  workspaceRootBrokerEndpoint,
  writeProductConversationMode,
} from '@robota-sdk/agent-local-host';
import { expect, it, onTestFinished, vi } from 'vitest';

import { saveDesktopPersonalSkill } from '../desktop-host.js';
import { approveTestWorkspace, stopTestWorkspaceBroker } from './helpers/approve-test-workspace.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { askTestBroker, startTestRuntimeBroker } from './helpers/test-workspace-root-broker.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';

it('stores only a reviewed native draft in the active trusted plain workspace', async () => {
  const root = makeCanonicalTempDir('test-product-desktop-skill-');
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  execFileSync('git', ['init', '--quiet'], { cwd });
  const runtime = createTestProductRuntime('cedar', {
    HOME: root,
    PRODUCT_USER_STATE_DIR: join(root, 'private'),
  });
  onTestFinished(async () => {
    await stopTestWorkspaceBroker(runtime);
    rmSync(root, { recursive: true, force: true });
  });
  const skill = {
    name: 'triage',
    description: 'Prioritize fixes',
    steps: '1. Inspect changes.\n2. Sort by impact.',
  };
  const file = join(runtime.layout.userRoot, 'skills', skill.name, 'SKILL.md');
  const confirm = vi.fn(async (draft: typeof skill) => Object.isFrozen(draft));
  const request = {
    config: runtime.config,
    environment: runtime.environment,
    cwd,
    ...skill,
    confirm,
    isCurrent: () => true,
  };
  expect((await saveDesktopPersonalSkill(request)).success).toBe(false);
  const endpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
  await expect(askTestBroker(endpoint, { op: 'ping' })).rejects.toThrow();
  const broker = await startTestRuntimeBroker(runtime);
  onTestFinished(() => broker.close());
  expect((await saveDesktopPersonalSkill(request)).success).toBe(false);
  expect(await approveTestWorkspace(cwd, runtime)).toBe(0);
  expect((await saveDesktopPersonalSkill({ ...request, steps: 'Use $ARGUMENTS' })).success).toBe(
    false,
  );
  expect((await saveDesktopPersonalSkill({ ...request, name: 'help' })).success).toBe(false);
  expect(confirm).not.toHaveBeenCalled();
  const stale = {
    ...request,
    isCurrent: () => true,
    confirm: async () => {
      stale.isCurrent = () => false;
      return true;
    },
  };
  expect((await saveDesktopPersonalSkill(stale)).success).toBe(false);
  expect((await saveDesktopPersonalSkill({ ...request, confirm: async () => false })).success).toBe(
    false,
  );
  expect(existsSync(file)).toBe(false);
  const changed = await saveDesktopPersonalSkill({
    ...request,
    confirm: async () => {
      writeProductConversationMode(runtime.layout.userRoot, 'plain', 'preparing');
      return true;
    },
  });
  expect(changed.success).toBe(false);
  expect(existsSync(file)).toBe(false);
  writeProductConversationMode(runtime.layout.userRoot, 'preparing', 'plain');
  const saved = await saveDesktopPersonalSkill({
    ...request,
    description: '  Prioritize fixes ',
    steps: '  1. Inspect changes.\r\n2. Sort by impact. ',
  });
  expect(saved.success, saved.message).toBe(true);
  expect(confirm).toHaveBeenCalledExactlyOnceWith(skill);
  expect(readFileSync(file, 'utf8')).toContain(skill.steps);
  expect((await saveDesktopPersonalSkill(request)).success).toBe(false);
  expect(confirm).toHaveBeenCalledOnce();
});
