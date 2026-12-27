import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import electronPath from 'electron';
import { _electron as electron } from 'playwright';

import { workspaceRootBrokerEndpoint } from '@robota-sdk/agent-local-host';
import { resolveProductConfig } from '@robota-sdk/product-config';
import { createCliRuntimeContext } from '../../../packages/agent-cli/src/product/runtime-context.ts';
import {
  askTestBroker,
  startTestRuntimeBroker,
} from '../../../packages/agent-cli/src/__tests__/helpers/test-workspace-root-broker.ts';
import { buildProductTestEnvironment } from './product-fixture.mjs';

const root = mkdtempSync(
  join(process.platform === 'win32' ? tmpdir() : realpathSync('/tmp'), 'rss-'),
);
const workspace = join(root, 'workspace');
const { environment } = buildProductTestEnvironment(join(root, 'product'));
const runtime = createCliRuntimeContext(resolveProductConfig({ environment }), environment);
const endpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
const file = join(runtime.layout.userRoot, 'skills', 'inspect-report', 'SKILL.md');
const home = join(root, 'home');
mkdirSync(home);
const env = Object.fromEntries(
  [
    'PATH',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XAUTHORITY',
    'XDG_RUNTIME_DIR',
    'DBUS_SESSION_BUS_ADDRESS',
    'SystemRoot',
    'APPDATA',
    'TMPDIR',
    'TEMP',
    'LANG',
  ]
    .filter((key) => typeof process.env[key] === 'string')
    .map((key) => [key, process.env[key]]),
);
let application;
let broker;
try {
  execFileSync('git', ['init', '--quiet', workspace]);
  broker = await startTestRuntimeBroker(runtime);
  const prepared = await askTestBroker(endpoint, { op: 'prepare', root: workspace });
  assert.equal(prepared.status, 'prepared');
  const access = await askTestBroker(endpoint, {
    op: 'approve',
    root: workspace,
    candidate: prepared.candidate,
  });
  assert.equal(access.status, 'trusted');
  const launch = () =>
    electron.launch({
      executablePath: electronPath,
      args: [
        ...(process.platform === 'linux' ? ['--no-sandbox'] : []),
        join(import.meta.dirname, 'fixtures', 'skill-window-main.mjs'),
      ],
      env: { ...env, ...environment, HOME: home, USERPROFILE: home, TEST_WORKSPACE: workspace },
      timeout: 30_000,
    });
  application = await launch();
  let chat = await application.firstWindow();
  const results = () => application.evaluate(() => globalThis.skillWindowFixture.results);
  const select = async (target) => {
    await target.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await target.click({ button: 'right' });
  };
  const open = async () => {
    const next = application.waitForEvent('window', { timeout: 10_000 });
    await select(chat.locator('#answer'));
    const editor = await next;
    await editor.waitForFunction(
      () => document.querySelector('#steps')?.value === 'Inspect the report.',
    );
    return editor;
  };
  const edit = async (editor) => {
    await editor.locator('#name').fill('inspect-report');
    await editor.locator('#description').fill('Inspect changes');
    await editor.locator('#steps').fill('Check the draft.\nList follow-up work.');
  };
  const submit = async (editor) => {
    await Promise.all([editor.waitForEvent('close'), editor.locator('#review').click()]);
  };
  const done = () => application.evaluate(() => globalThis.skillWindowFixture.done());
  const save = async (editor) => {
    await application.evaluate(() => globalThis.skillWindowFixture.armSave());
    await submit(editor);
    return done();
  };
  await application.evaluate(() => globalThis.skillWindowFixture.armSelection());
  await select(chat.frameLocator('iframe').locator('#foreign'));
  await done();
  assert.equal((await results()).menus, 0);
  const cancelled = await open();
  await edit(cancelled);
  await cancelled.locator('#steps').fill('x'.repeat(1201));
  assert.equal(await cancelled.locator('#review').isDisabled(), true);
  await Promise.all([cancelled.waitForEvent('close'), cancelled.keyboard.down('Escape')]);
  await chat.keyboard.up('Escape');
  assert.deepEqual((await results()).saves, []);
  const switched = await open();
  await Promise.all([
    switched.waitForEvent('close'),
    chat.evaluate(() => window.agentGui.invalidateSelection()),
  ]);
  assert.deepEqual((await results()).saves, []);
  const draft = await open();
  assert.equal(await chat.evaluate(() => typeof window.skillEditor), 'undefined');
  assert.equal(await draft.evaluate(() => typeof window.require), 'undefined');
  await edit(draft);
  assert.equal((await save(draft)).success, false);
  const declined = await results();
  assert.equal(declined.reviews[0]?.defaultId, 0, JSON.stringify(declined));
  assert.equal(declined.reviews[0].cancelId, 0);
  assert.equal(
    declined.reviews[0].detail,
    'inspect-report\n\nInspect changes\n\nCheck the draft.\nList follow-up work.',
  );
  assert.equal(existsSync(file), false);
  // Only the daemon dies. The frame, folder, successful start result and trust broker all survive.
  await application.evaluate(() => globalThis.skillWindowFixture.stopDuringReview());
  const stopped = await open();
  await edit(stopped);
  assert.equal(
    (await save(stopped)).success,
    false,
    'must refuse if the daemon stopped during approval',
  );
  assert.equal(existsSync(file), false);
  await application.evaluate(() => globalThis.skillWindowFixture.approve());
  const approved = await open();
  await edit(approved);
  const accepted = await save(approved);
  assert.equal(accepted.success, true, accepted.message);
  const stored = readFileSync(file, 'utf8');
  assert.match(stored, /Check the draft\.\nList follow-up work\./u);
  assert.doesNotMatch(stored, /Inspect the report/u);
  const stale = await open();
  await edit(stale);
  await application.evaluate(() => globalThis.skillWindowFixture.switchFolder());
  await submit(stale);
  await chat.reload();
  const navigated = await open();
  await Promise.all([navigated.waitForEvent('close'), chat.reload()]);
  assert.equal((await results()).reviews.length, 3);
  assert.equal((await results()).saves.length, 3);
  await application.close();
  application = await launch();
  chat = await application.firstWindow();
  const collision = await open();
  await edit(collision);
  await collision.locator('#steps').fill('Replace the first skill.');
  const duplicate = await save(collision);
  assert.equal(duplicate.success, false);
  assert.match(duplicate.message, /already in use/u);
  assert.deepEqual((await results()).reviews, []);
  assert.equal(readFileSync(file, 'utf8'), stored);
  console.log(
    'Desktop skill selection, frame isolation, review, cancellation, session switch, daemon stop, stale folder, reload and restart passed.',
  );
} finally {
  if (application) await application.close();
  if (broker) await broker.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
