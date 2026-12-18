/**
 * What an API caller gets when something is refused, fails, is not there, or is asked for in a way no
 * route knows: the status and the message of every kind of refusal, an ordinary failure inside a store, the
 * errors the approval routes turn into one status (a refusal and an error that is not one), the paths that
 * do not exist (including the ones that carry extra trailing segments), the provisioning key rules, and what
 * the shared server answers before the personal API is reached. A call whose answer is only setup is checked
 * where it is made, so a failed setup cannot be recorded as if it were the thing being recorded.
 *
 * The agent's own browser is pinned (unavailable, or available where a task needs one), so the recordings
 * read the same on a machine with a Chromium and on one without. Ids the agent mints are masked in the
 * messages that repeat them.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { formatSupportedProviderTypes } from '@robota-sdk/agent-core';
import { ConnectorRefusedError } from '../../connectors/book.js';
import { GoalRefusedError } from '../../goals/book.js';
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPersonalCapabilities } from '../../compose.js';
import { loadConfig, saveConfig } from '../../settings/config.js';

import { sha256 } from '../../base/host/node/state-files.js';
import { digestWith } from '../../tasks/launch/digest.js';
import { createFileLaunchStore } from '../../tasks/launch/file-store.js';
import { createStateFiles } from '../../base/host/node/state-files.js';
import { describeReply, expectGolden, startProbe, stateNames } from '../../testing/api-probe.js';
import { createFixtureWebRoot, startHarness } from '../../testing/harness.js';
import { PAGE, QUESTION, keyOf, launchIntent } from '../../testing/launch-world.js';

import type { IApiReply, IHarness } from '../../testing/harness.js';

const digestOf = digestWith(sha256);

let harness: IHarness | undefined;
const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await harness?.close();
  harness = undefined;
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function start(options: Parameters<typeof startHarness>[0] = {}) {
  // No registry address: the connector catalog is answered from what the product holds, with no network.
  // No Chromium is assumed: a recording must not depend on the machine it was made on.
  harness = await startHarness({
    gui: true,
    webRoot: createFixtureWebRoot(),
    connectorRegistryUrl: null,
    browserAvailable: () => false,
    ...options,
  });
  // Ids the agent mints are named in some messages; a test adds each one it makes so the recording masks it.
  const ids: string[] = [];
  return { started: harness, probe: await startProbe(harness, { mask: ids }), ids };
}

type TProbe = Awaited<ReturnType<typeof start>>['probe'];

function bodyOf(reply: IApiReply): Record<string, any> {
  return reply.body as Record<string, any>;
}

/** A call that only sets the scene up: it has to work, or the scene is not the one the test names. */
async function setUp(
  probe: TProbe,
  label: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Record<string, any>> {
  const reply = await probe.call(label, method, path, body);
  expect(reply.status, `${label}: ${JSON.stringify(reply.body)}`).toBe(200);
  return bodyOf(reply);
}

/** An approval nothing waits on, posted straight to the feed, so that a call can answer it. */
async function pendingApproval(started: IHarness, ids: string[], detail: string) {
  const item = await started.capabilities.goals.post({
    kind: 'approval',
    title: 'Send a note',
    body: 'Nothing is waiting on this one.',
    approval: { tool: 'BrowserSubmit', detail, state: 'pending' },
  });
  ids.push(item.id);
  return item;
}

/** The login the browser does, with the request itself left to the test: headers and body exactly as given. */
async function rawClient(started: IHarness) {
  const gui = started.local.gui!;
  const login = await fetch(new URL('/__monitor_login', gui.url), {
    method: 'POST',
    body: new URLSearchParams({ code: gui.accessCode }),
    redirect: 'manual',
  });
  const base = new URL(`${login.headers.get('location')!}api/`, gui.url);
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  return {
    cookie,
    async send(
      path: string,
      init: { method: string; headers?: Record<string, string>; body?: string },
    ): Promise<IApiReply> {
      const response = await fetch(new URL(path, base), init);
      const text = await response.text();
      let body: unknown = null;
      try {
        body = JSON.parse(text);
      } catch {
        // A plain-text answer of the server has no body to describe.
      }
      return { status: response.status, body };
    },
  };
}

/** What the HTTP client reports when the server closes the connection on a request it will not read. */
const SOCKET_FAILURE_CODES: readonly string[] = ['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'];

function isSocketFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error.cause as { code?: unknown } | undefined)?.code;
  return (
    error.message === 'fetch failed' ||
    (typeof code === 'string' && SOCKET_FAILURE_CODES.includes(code))
  );
}

/** A body of exactly `length` characters that is one JSON object, so a size limit is hit to the character. */
function objectOfLength(length: number): string {
  const frame = JSON.stringify({ pad: '' }).length;
  const text = JSON.stringify({ pad: 'x'.repeat(length - frame) });
  expect(text.length).toBe(length);
  return text;
}

/**
 * Replaces the list of provider types the product names in a refusal, so that adding a provider does not
 * change a recording that is about the refusal. The list is computed the way the product computes it.
 */
function maskProviderList(probe: TProbe, label: string): void {
  const list = formatSupportedProviderTypes(createDefaultProviderDefinitions());
  const recorded = probe.results[label]!;
  expect(recorded.error).toContain(list);
  probe.results[label] = { ...recorded, error: recorded.error!.split(list).join('<providers>') };
}

const SECRET = 'password: hunter2-very-secret';

describe('what a refused request becomes', () => {
  it('turns each kind of domain refusal into its own status and message', async () => {
    const { started, probe, ids } = await start();
    await setUp(probe, 'setup wiki page', 'POST', 'wiki/pages', {
      title: 'Mina',
      kind: 'person',
      text: 'Mina drinks green tea',
    });
    const goalId = (
      await setUp(probe, 'setup goal', 'POST', 'goals', {
        title: 'Watch the weather',
        instructions: 'Look at the forecast.',
      })
    )['goal'].id as string;
    const report = await started.capabilities.goals.post({
      kind: 'report',
      title: 'A finished run',
      body: 'Nothing to decide.',
    });
    ids.push(goalId, report.id);

    await probe.call('request not an object', 'POST', 'wiki/pages', ['a list']);
    await probe.call('request field missing', 'POST', 'wiki/pages', { kind: 'person' });
    await probe.call('request field of the wrong type', 'POST', 'goals', {
      title: 'T',
      instructions: 'I',
      everyMinutes: 'often',
    });
    await probe.call('request names an unknown kind', 'POST', 'wiki/pages', {
      title: 'X',
      kind: 'planet',
      text: 'y',
    });
    await probe.call('sensitive content in the library', 'POST', 'wiki/pages', {
      title: 'Bank',
      kind: 'matter',
      text: SECRET,
    });
    await probe.call('replaced claim that is not current', 'POST', 'wiki/pages/mina/claims', {
      text: 'Mina lives in Busan',
      supersedes: 'claim-nobody',
    });
    await probe.call('both forget targets', 'POST', 'wiki/forget', { claimId: 'a', pageId: 'b' });
    await probe.call('goal with a bad interval', 'POST', 'goals', {
      title: 'T',
      instructions: 'I',
      everyMinutes: 0,
    });
    await probe.call('goal with a secret', 'POST', 'goals', {
      title: 'T',
      instructions: SECRET,
    });
    await probe.call(
      'answer to a feed item that asks nothing',
      'POST',
      `feed/${report.id}/answer`,
      {
        choice: 'yes',
      },
    );
    await probe.call(
      'answer that is neither choice nor reply',
      'POST',
      `feed/${report.id}/answer`,
      {
        choice: 7,
      },
    );
    await probe.call('idea with a secret', 'POST', 'ideas', { text: SECRET });
    await probe.call('idea with a bad tag', 'POST', 'ideas', {
      text: 'Visit Jeju',
      tags: ['no no'],
    });
    await probe.call('idea tags that are not words', 'POST', 'ideas', { text: 'x', tags: [1] });
    await probe.call('space with a secret', 'POST', 'spaces', {
      name: 'Vault',
      instructions: SECRET,
    });
    await probe.call('side chat with a bad id', 'POST', 'side-chats', { id: '../x', title: 't' });
    await probe.call('layout with something that is not a tab', 'POST', 'layout', { tabs: [3] });
    await probe.call('layout that is not a list', 'POST', 'layout', { tabs: 'chat' });
    await probe.call('delivery setting that does not exist', 'PUT', 'delivery', { nonsense: true });
    await probe.call('delivery setting of the wrong type', 'PUT', 'delivery', {
      quietHours: { enabled: 'yes' },
    });
    await probe.call('notification address that is not an address', 'PUT', 'delivery/webhook', {
      url: 'not an address',
    });
    await probe.call('push status without a body', 'POST', 'push/status');
    await probe.call('push status for a list', 'POST', 'push/status', []);
    await probe.call('push stop without a body', 'DELETE', 'push/subscribe');
    await probe.call('push subscription that is not one', 'POST', 'push/subscribe', {
      endpoint: 7,
    });
    await probe.call(
      'notifications after something that is not a count',
      'GET',
      'notifications?after=x',
    );
    await probe.call('connector with an address that is not one', 'POST', 'connectors', {
      title: 'Mail',
      kind: 'mail',
      endpoint: 'not an address',
    });
    await probe.call(
      'connector change for one that is not there',
      'POST',
      'connectors/ghost/token',
      {
        token: 'abc',
      },
    );
    await probe.call('connector sync for one that is not there', 'POST', 'connectors/ghost/sync', {
      everyMinutes: 5,
    });
    await probe.call('provider type that is unknown', 'PUT', 'settings/provider', {
      type: 'nothing',
      model: 'm',
    });
    maskProviderList(probe, 'provider type that is unknown');
    await probe.call('provider address that is not one', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'm',
      baseURL: 'nope',
    });
    await probe.call('provider key name that is not a name', 'PUT', 'settings/provider', {
      type: 'openai',
      model: 'm',
      apiKeyEnv: 'not a name',
    });
    await probe.call(
      'case binding for a case that is not there',
      'POST',
      'cases/case-x/connector',
      {
        revision: 'r',
        connectorId: null,
      },
    );
    await probe.call('case binding that asks two things', 'POST', 'cases/case-x/connector', {
      revision: 'r',
      fence: true,
      connectorId: null,
    });
    await setUp(probe, 'setup goal stopped', 'POST', `goals/${goalId}/stop`);
    await probe.call('goal after it was stopped', 'POST', `goals/${goalId}/pause`);
    await expectGolden(probe.results, 'refusals-kinds');
  });

  it('answers not found for a thing that is not there, with its own message', async () => {
    const { probe, ids: minted } = await start();
    const ids = {
      goal: 'goal-nothing',
      idea: 'idea-nothing',
      space: 'space-nothing',
      page: 'nobody',
      chat: 'chat-nothing',
    };
    await probe.call('wiki page', 'GET', `wiki/pages/${ids.page}`);
    await probe.call('wiki claim on a page', 'POST', `wiki/pages/${ids.page}/claims`, {
      text: 'x',
    });
    await probe.call('goal', 'GET', `goals/${ids.goal}`);
    await probe.call('goal pause', 'POST', `goals/${ids.goal}/pause`);
    await probe.call('idea', 'POST', `ideas/${ids.idea}/archive`);
    await probe.call('space', 'POST', `spaces/${ids.space}/update`, { name: 'x' });
    await probe.call('space pin', 'POST', `spaces/${ids.space}/pin`, { pageId: ids.page });
    await probe.call('side chat', 'POST', `side-chats/${ids.chat}/remove`);
    await probe.call('feed item answer', 'POST', 'feed/feed-nothing/answer', { choice: 'a' });
    await probe.call('feed item dismiss', 'POST', 'feed/feed-nothing/dismiss');
    await probe.call('case', 'GET', 'cases/case-nothing');
    await probe.call('case binding', 'GET', 'cases/case-nothing/connector');
    await probe.call('connector', 'GET', 'connectors/connector-nothing');
    await probe.call('connector case actions', 'GET', 'connectors/connector-nothing/case-actions');
    await probe.call('connector pulled', 'GET', 'connectors/connector-nothing/pulled');
    await probe.call('connector disconnect', 'POST', 'connectors/connector-nothing/disconnect', {});
    await probe.call('connector provisioning', 'GET', 'connectors/provision/never-asked');
    await probe.call('offer', 'GET', 'tasks/offers/offer-nothing');
    await probe.call('launch', 'GET', 'tasks/launches/launch-nothing');
    const space = (await setUp(probe, 'setup space', 'POST', 'spaces', { name: 'Garden' }))['space']
      .id as string;
    minted.push(space);
    await probe.call('page that is not there, pinned', 'POST', `spaces/${space}/pin`, {
      pageId: ids.page,
    });
    await probe.call('page that is not there, unpinned', 'POST', `spaces/${space}/unpin`, {
      pageId: ids.page,
    });
    await expectGolden(probe.results, 'refusals-not-there');
  });

  it('answers the task routes with a status for each way a start or a decision is refused', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'refusals-tasks-'));
    directories.push(stateDir);
    // A start a stopped agent left half way, for a task that has changed since: it cannot be taken up again.
    const stamp = new Date().toISOString();
    await createFileLaunchStore({
      files: createStateFiles(join(stateDir, 'task-catalog')),
    }).reserve(
      launchIntent(1, {
        requestDigest: digestOf({
          definitionId: 'check-fact-on-page',
          inputs: { page: PAGE, question: QUESTION },
        }),
        definitionDigest: 'c'.repeat(64),
        inputs: { page: PAGE, question: QUESTION },
        createdAt: stamp,
        updatedAt: stamp,
      }),
    );
    // The one test that needs a browser to be there: a task that reads a page is not ready without one.
    const { started, probe, ids } = await start({ stateDir, browserAvailable: () => true });
    started.model.script({ text: 'The page says shipping is free.' });
    const START = 'tasks/definitions/check-fact-on-page/start';
    const inputs = { page: PAGE, question: QUESTION };
    const body = (change: Record<string, unknown> = {}) => ({
      idempotencyKey: keyOf(2),
      inputs,
      ...change,
    });

    await probe.call('start refused as stale', 'POST', START, body({ idempotencyKey: keyOf(1) }));
    await probe.call(
      'start refused as invalid, key too short',
      'POST',
      START,
      body({ idempotencyKey: 'short' }),
    );
    await probe.call(
      'start refused as invalid, a field it has not',
      'POST',
      START,
      body({ extra: 1 }),
    );
    await probe.call('start refused as invalid, not an object', 'POST', START, [body()]);
    await probe.call('start refused as invalid, no body', 'POST', START);
    await probe.call(
      'start refused as too large',
      'POST',
      START,
      body({
        inputs: { page: PAGE, question: 'x'.repeat(9000) },
      }),
    );
    await probe.call(
      'start refused as unknown',
      'POST',
      'tasks/definitions/no-such-task/start',
      body(),
    );
    const first = await probe.call(
      'start accepted, to refuse its key afterwards',
      'POST',
      START,
      body(),
    );
    expect(first.status).toBe(201);
    await started.capabilities.runner()!.settled();
    await probe.call(
      'start refused as a conflict',
      'POST',
      START,
      body({
        inputs: { page: PAGE, question: 'Another question?' },
      }),
    );
    const launchId = bodyOf(first)['launch'].id as string;
    ids.push(launchId);
    const waiting = `tasks/launches/${launchId}`;
    await probe.call('account refused as invalid, no field', 'POST', `${waiting}/account`, {});
    await probe.call('account refused as invalid, an extra field', 'POST', `${waiting}/account`, {
      connectorId: 'connector-x',
      extra: 1,
    });
    await probe.call('account refused as too large', 'POST', `${waiting}/account`, {
      connectorId: 'c'.repeat(2000),
    });
    await probe.call('account refused as unknown', 'POST', 'tasks/launches/launch-none/account', {
      connectorId: 'connector-x',
    });
    await probe.call(
      'account refused for a launch that is under way',
      'POST',
      `${waiting}/account`,
      {
        connectorId: 'connector-x',
      },
    );
    await probe.call('confirm refused as a conflict', 'POST', `${waiting}/confirm`, {
      reviewDigest: 'a'.repeat(64),
    });
    await probe.call('confirm refused as invalid', 'POST', `${waiting}/confirm`, {
      reviewDigest: 'short',
    });
    await probe.call('cancel refused as invalid', 'POST', `${waiting}/cancel`, { now: true });
    await probe.call(
      'cancel of a launch that is not there',
      'POST',
      'tasks/launches/launch-none/cancel',
      {},
    );

    const { taskCatalog } = started.capabilities;
    await taskCatalog.submitOffer({
      id: 'offer-a1',
      definitionId: 'check-fact-on-page',
      definitionRevision: 1,
      source: 'agent',
      reason: 'A page changed.',
      contextRefs: [],
      createdAt: '2026-11-20T09:00:00Z',
      expiresAt: '2099-11-27T09:00:00Z',
      decision: 'open',
      dedupeKey: 'page-check:1',
    });
    await probe.call(
      'decision refused as invalid, a word it has not',
      'POST',
      'tasks/offers/offer-a1/decision',
      {
        decision: 'maybe',
      },
    );
    await probe.call(
      'decision refused as invalid, a time without a snooze',
      'POST',
      'tasks/offers/offer-a1/decision',
      {
        decision: 'dismissed',
        snoozedUntil: '2099-01-01T00:00:00Z',
      },
    );
    await probe.call(
      'decision refused as invalid, a snooze in the past',
      'POST',
      'tasks/offers/offer-a1/decision',
      {
        decision: 'snoozed',
        snoozedUntil: '2001-01-01T00:00:00Z',
      },
    );
    await probe.call(
      'decision refused as invalid, not an object',
      'POST',
      'tasks/offers/offer-a1/decision',
      ['x'],
    );
    await probe.call(
      'decision refused as invalid, too large',
      'POST',
      'tasks/offers/offer-a1/decision',
      {
        decision: 'dismissed',
        pad: 'x'.repeat(2000),
      },
    );
    await probe.call('decision refused as unknown', 'POST', 'tasks/offers/offer-none/decision', {
      decision: 'dismissed',
    });
    await taskCatalog.setOfferDecision('offer-a1', 'accepted');
    await probe.call('decision refused as a conflict', 'POST', 'tasks/offers/offer-a1/decision', {
      decision: 'dismissed',
    });
    await probe.call('preferences refused as invalid', 'PUT', 'tasks/offer-preferences', {
      nonsense: true,
    });
    await probe.call(
      'preferences refused as invalid, not an object',
      'PUT',
      'tasks/offer-preferences',
      ['x'],
    );
    await probe.call('preferences refused as too large', 'PUT', 'tasks/offer-preferences', {
      pad: 'x'.repeat(9000),
    });
    await expectGolden(probe.results, 'refusals-tasks');
  });
});

describe('what an ordinary failure inside a store becomes', () => {
  it('is the shared server’s answer, while the same file read as a refusal says what is wrong', async () => {
    const { started, probe } = await start();
    await setUp(probe, 'setup wiki page', 'POST', 'wiki/pages', {
      title: 'Mina',
      kind: 'person',
      text: 'Mina drinks green tea',
    });
    // A page file that is not JSON makes the file store throw an ordinary error, in every route that reads it.
    writeFileSync(join(started.stateDir, 'wiki', 'pages', 'broken.json'), 'this is not json');
    await probe.call('page read', 'GET', 'wiki/pages/broken');
    await probe.call('pages listed', 'GET', 'wiki/pages');
    await probe.call('library search', 'GET', 'search?q=mina');
    await probe.call('library check', 'GET', 'wiki/lint');
    await probe.call('page added to', 'POST', 'wiki/pages/broken/claims', { text: 'x' });
    await probe.call('page filed', 'POST', 'wiki/pages', {
      title: 'Another',
      kind: 'person',
      text: 'Another fact',
    });
    await probe.call('forget', 'POST', 'wiki/forget', { pageId: 'mina' });
    // The same kind of damage to the ideas file, reached by a route that writes.
    writeFileSync(join(started.stateDir, 'ideas', 'ideas.json'), '{"idea-a": ');
    await probe.call('ideas listed', 'GET', 'ideas');
    await probe.call('idea added', 'POST', 'ideas', { text: 'Visit Jeju' });
    // And to the files of the connectors, the spaces, the cases, the menu and the side chats.
    writeFileSync(join(started.stateDir, 'connectors', 'connectors.json'), '[');
    await probe.call('connectors listed', 'GET', 'connectors');
    await probe.call('connector read', 'GET', 'connectors/connector-nothing');
    await probe.call('connector added', 'POST', 'connectors', {
      title: 'Mail',
      kind: 'mail',
      endpoint: 'https://mail.example.com/mcp',
    });
    await probe.call(
      'connectors summary of case actions',
      'GET',
      'connectors/case-actions/summary',
    );
    await probe.call('provisioning read', 'GET', 'connectors/provision/notes');
    writeFileSync(join(started.stateDir, 'spaces', 'spaces.json'), '{"space-a": ');
    await probe.call('spaces listed', 'GET', 'spaces');
    await probe.call('space added', 'POST', 'spaces', { name: 'Garden' });
    writeFileSync(join(started.stateDir, 'cases', 'cases.json'), '{"case-a": ');
    await probe.call('cases listed', 'GET', 'cases');
    await probe.call('case read', 'GET', 'cases/case-a');
    writeFileSync(join(started.stateDir, 'layout', 'layout.json'), '{"tabs": ');
    await probe.call('layout read', 'GET', 'layout');
    await probe.call('layout saved', 'POST', 'layout', { tabs: ['chat'] });
    writeFileSync(join(started.stateDir, 'side-chats', 'side-chats.json'), '{"chats": ');
    await probe.call('side chats listed', 'GET', 'side-chats');
    await probe.call('side chat added', 'POST', 'side-chats', { id: 'session-a', title: 'Ferry' });
    // The delivery settings file is read by a store that turns a failure into a refusal of its own.
    mkdirSync(join(started.stateDir, 'delivery'), { recursive: true });
    writeFileSync(join(started.stateDir, 'delivery', 'settings.json'), '[]');
    await probe.call('delivery read, with a settings file of the wrong kind', 'GET', 'delivery');
    await probe.call(
      'delivery changed, with a settings file of the wrong kind',
      'PUT',
      'delivery',
      {
        quietHours: { enabled: false },
      },
    );
    // The server goes on answering after a failure.
    await probe.call('a route that reads nothing damaged', 'GET', 'notifications');
    await expectGolden(probe.results, 'refusals-store-failure');
  });
});

describe('what the approval routes answer to a mistake', () => {
  it('answers a refused approval or denial with the refusal text and a bad request', async () => {
    const { started, probe, ids } = await start();
    const goals = started.capabilities.goals;
    const report = await goals.post({ kind: 'report', title: 'Done', body: 'Nothing to decide.' });
    const settled = await goals.post({
      kind: 'approval',
      title: 'Open a page',
      body: 'The agent wants to open a page.',
      approval: { tool: 'BrowserOpen', detail: 'https://example.com', state: 'approved' },
    });
    const refusedBefore = await goals.post({
      kind: 'approval',
      title: 'Open another page',
      body: 'The agent wanted to open a page.',
      approval: { tool: 'BrowserOpen', detail: 'https://example.org', state: 'denied' },
    });
    const orphan = await goals.post({
      kind: 'approval',
      title: 'Send a note',
      body: 'Nothing is waiting on this one.',
      approval: { tool: 'BrowserSubmit', detail: 'https://example.com/form', state: 'pending' },
    });
    const orphanDenied = await goals.post({
      kind: 'approval',
      title: 'Send another note',
      body: 'Nothing is waiting on this one either.',
      approval: { tool: 'BrowserSubmit', detail: 'https://example.com/other', state: 'pending' },
    });
    ids.push(report.id, settled.id, refusedBefore.id, orphan.id, orphanDenied.id);
    await probe.call('approve an item that is not there', 'POST', 'feed/feed-nothing/approve');
    await probe.call('deny an item that is not there', 'POST', 'feed/feed-nothing/deny');
    await probe.call('approve a report', 'POST', `feed/${report.id}/approve`);
    await probe.call('deny a report', 'POST', `feed/${report.id}/deny`);
    await probe.call('approve what was already approved', 'POST', `feed/${settled.id}/approve`);
    await probe.call('deny what was already approved', 'POST', `feed/${settled.id}/deny`);
    await probe.call('approve what was already denied', 'POST', `feed/${refusedBefore.id}/approve`);
    await probe.call('approve one that nothing waits on', 'POST', `feed/${orphan.id}/approve`);
    await probe.call('approve the same one again', 'POST', `feed/${orphan.id}/approve`);
    await probe.call('deny one that nothing waits on', 'POST', `feed/${orphanDenied.id}/deny`);
    await probe.call(
      'approve with an id that cannot be one',
      'POST',
      `feed/${'x'.repeat(300)}/approve`,
    );
    await probe.call(
      'approve with a body that is not an object',
      'POST',
      `feed/${report.id}/approve`,
      ['x'],
    );
    await probe.call(
      'approve what the feed does not know, with a body',
      'POST',
      'feed/feed-nothing/approve',
      {
        anything: true,
      },
    );
    const feed = bodyOf(await probe.call('the feed afterwards', 'GET', 'feed'))['items'] as {
      id: string;
      approval?: { state: string };
    }[];
    const stateOf = (id: string): string | undefined =>
      feed.find((item) => item.id === id)?.approval?.state;
    await expectGolden(
      {
        ...probe.results,
        // The shape hides the one value that says what an answer to an orphan did.
        '~values': {
          orphanApprovedLeft: stateOf(orphan.id),
          orphanDeniedLeft: stateOf(orphanDenied.id),
          alreadyApprovedLeft: stateOf(settled.id),
          alreadyDeniedLeft: stateOf(refusedBefore.id),
        },
      },
      'refusals-feed-approval',
    );
  });

  it('answers an error that is not a refusal like a refusal: a bad request with its raw text', async () => {
    const { started, probe, ids } = await start();
    const runner = started.capabilities.runner()!;
    const answer = vi.spyOn(runner, 'answer');
    const items = {
      approve: await pendingApproval(started, ids, 'https://example.com/form'),
      deny: await pendingApproval(started, ids, 'https://example.com/other'),
    };
    // Whatever the runner throws is all the route has: an error object, a refusal, or any other value.
    const thrown: [string, unknown][] = [
      ['the runner throws an ordinary error', new Error('the approval store is unavailable')],
      ['the runner throws an error with no message', new Error('')],
      ['the runner throws a programming error', new TypeError('record.approval is not a function')],
      [
        'the runner throws a system error that names a file',
        Object.assign(
          new Error(`EACCES: permission denied, open '${started.stateDir}/goals/feed.json'`),
          { code: 'EACCES' },
        ),
      ],
      [
        'the runner throws a goal refusal',
        new GoalRefusedError('This approval changed; try again'),
      ],
      [
        'the runner throws a connector refusal',
        new ConnectorRefusedError('The connector connection is changing'),
      ],
      ['the runner throws a string', 'the store refused the write'],
      [
        'the runner throws an object that only looks like an error',
        { message: 'looks like an error' },
      ],
      ['the runner throws a number', 503],
      ['the runner throws undefined', undefined],
      ['the runner throws null', null],
    ];
    for (const action of ['approve', 'deny'] as const) {
      for (const [label, error] of thrown) {
        answer.mockRejectedValueOnce(error);
        await probe.call(`${action} :: ${label}`, 'POST', `feed/${items[action].id}/${action}`);
        expect(answer).toHaveBeenLastCalledWith(items[action].id, action === 'approve');
      }
    }
    const feed = bodyOf(await probe.call('the feed afterwards', 'GET', 'feed'))['items'] as {
      id: string;
      approval?: { state: string };
    }[];
    const stateOf = (id: string): string | undefined =>
      feed.find((item) => item.id === id)?.approval?.state;
    await expectGolden(
      {
        ...probe.results,
        // The shape hides the one value that says no failed answer changed the approval.
        '~values': {
          approvalApprovedLeft: stateOf(items.approve.id),
          approvalDeniedLeft: stateOf(items.deny.id),
          runnerAsked: answer.mock.calls.length,
        },
      },
      'refusals-feed-approval-errors',
    );
  });
});

describe('what the approval routes answer before the agent runs goals', () => {
  it('says the agent is not running goals, whatever the item is', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'refusals-detached-'));
    directories.push(stateDir);
    const profile = {
      type: 'openai',
      model: 'scripted-model',
      baseURL: 'http://127.0.0.1:9/v1',
      apiKeyEnv: 'SCRIPTED_KEY',
    };
    saveConfig(stateDir, { ...loadConfig(stateDir), provider: profile });
    // Not attached to a running agent: the capabilities answer, but no goal runner exists yet.
    const capabilities = createPersonalCapabilities({
      stateDir,
      environment: { HOME: stateDir, SCRIPTED_KEY: 'scripted-key' },
      providerAuthority: { managed: false, active: profile },
      goalTickMs: 0,
      deliveryTickMs: 0,
      browserAvailable: () => false,
      connectorRegistryUrl: null,
    });
    try {
      const results: Record<string, unknown> = {};
      for (const [label, id, action] of [
        ['approve', 'feed-nothing', 'approve'],
        ['deny', 'feed-nothing', 'deny'],
        ['dismiss', 'feed-nothing', 'dismiss'],
      ] as const) {
        const segments = ['feed', id, action];
        const reply = await capabilities.api({
          method: 'POST',
          path: `/${segments.join('/')}`,
          segments,
          query: new URLSearchParams(),
          body: undefined,
        });
        results[`${label} an item that is not there`] = describeReply(reply, { scrub: [stateDir] });
      }
      await expectGolden(results, 'refusals-feed-approval-detached');
    } finally {
      await capabilities.dispose();
    }
  });
});

describe('what a path or a method that no route has answers', () => {
  it('answers not found for an unknown area, an unknown collection and a method the path does not take', async () => {
    const { probe } = await start();
    await probe.call('the API root', 'GET', '');
    await probe.call('an unknown area', 'GET', 'nothing');
    await probe.call('an unknown area with a path', 'GET', 'nothing/here');
    await probe.call('an unknown area written to', 'POST', 'nothing/here', {});
    await probe.call('an unknown area put', 'PUT', 'nothing', {});
    await probe.call('an unknown area deleted', 'DELETE', 'nothing');
    await probe.call('an unknown method', 'PATCH', 'wiki/pages', {});
    await probe.call('the area alone, wiki', 'GET', 'wiki');
    await probe.call('the area alone, goals post', 'POST', 'feed', {});
    await probe.call('the area alone, tasks', 'GET', 'tasks');
    await probe.call('the area alone, connectors by id', 'GET', 'connectors/x');
    await probe.call('unknown collection in wiki', 'GET', 'wiki/nothing');
    await probe.call('unknown collection in delivery', 'GET', 'delivery/nothing');
    await probe.call('unknown collection in cases', 'GET', 'cases/reactions/nothing');
    await probe.call('unknown collection in tasks', 'GET', 'tasks/nothing');
    await probe.call('unknown collection in settings', 'GET', 'settings/nothing');
    await probe.call('unknown collection in browser', 'GET', 'browser/nothing');
    await probe.call('unknown action on a goal', 'POST', 'goals/goal-nothing/nothing');
    await probe.call('unknown action on an idea', 'POST', 'ideas/idea-nothing/nothing');
    await probe.call('unknown action on a space', 'POST', 'spaces/space-nothing/nothing', {});
    await probe.call('unknown action on a feed item', 'POST', 'feed/feed-nothing/nothing');
    await probe.call(
      'unknown action on a connector',
      'POST',
      'connectors/connector-nothing/nothing',
      {},
    );
    // A method the path does not take, in each area.
    await probe.call('GET on a route that is POST, wiki forget', 'GET', 'wiki/forget');
    await probe.call('PUT on a route that is POST, wiki pages', 'PUT', 'wiki/pages', {});
    await probe.call('DELETE on a route that is GET, wiki page', 'DELETE', 'wiki/pages/mina');
    await probe.call('POST on a route that is GET, wiki log', 'POST', 'wiki/log', {});
    await probe.call('POST on a route that is GET, wiki lint', 'POST', 'wiki/lint', {});
    await probe.call('POST on a route that is GET, search', 'POST', 'search?q=a', {});
    await probe.call('PUT on a collection of goals', 'PUT', 'goals', {});
    await probe.call('DELETE on a goal', 'DELETE', 'goals/goal-nothing');
    await probe.call('PUT on a feed', 'PUT', 'feed', {});
    await probe.call('POST on a feed list', 'POST', 'feed', {});
    await probe.call(
      'GET on a route that is POST, ideas archive',
      'GET',
      'ideas/idea-nothing/archive',
    );
    await probe.call(
      'GET on a route that is POST, spaces update',
      'GET',
      'spaces/space-nothing/update',
    );
    await probe.call(
      'GET on a route that is POST, side chat remove',
      'GET',
      'side-chats/chat/remove',
    );
    await probe.call('DELETE on a collection of ideas', 'DELETE', 'ideas');
    await probe.call('DELETE on a collection of spaces', 'DELETE', 'spaces');
    await probe.call('PUT on layout', 'PUT', 'layout', { tabs: [] });
    await probe.call('DELETE on layout', 'DELETE', 'layout');
    await probe.call('POST on delivery, which is changed with PUT', 'POST', 'delivery', {});
    await probe.call(
      'POST on the webhook, which is changed with PUT',
      'POST',
      'delivery/webhook',
      {},
    );
    await probe.call('GET on the webhook test', 'GET', 'delivery/webhook/test');
    await probe.call('POST on notifications', 'POST', 'notifications', {});
    await probe.call('POST on the push key', 'POST', 'push/key', {});
    await probe.call('GET on push subscribe', 'GET', 'push/subscribe');
    await probe.call('PUT on push subscribe', 'PUT', 'push/subscribe', {});
    await probe.call('GET on push status', 'GET', 'push/status');
    await probe.call('POST on the browser', 'POST', 'browser', {});
    await probe.call('GET on browser stop', 'GET', 'browser/stop');
    await probe.call('POST on settings', 'POST', 'settings', {});
    await probe.call('GET on provider settings', 'GET', 'settings/provider');
    await probe.call('POST on provider settings', 'POST', 'settings/provider', {});
    await probe.call('PUT on cases', 'PUT', 'cases', {});
    await probe.call('POST on a case', 'POST', 'cases/case-nothing', {});
    await probe.call('DELETE on a case binding', 'DELETE', 'cases/case-nothing/connector');
    await probe.call('GET on a task start', 'GET', 'tasks/definitions/check-fact-on-page/start');
    await probe.call(
      'PUT on a task start',
      'PUT',
      'tasks/definitions/check-fact-on-page/start',
      {},
    );
    await probe.call('POST on task definitions', 'POST', 'tasks/definitions', {});
    await probe.call('DELETE on task offers', 'DELETE', 'tasks/offers');
    await probe.call('POST on offer preferences', 'POST', 'tasks/offer-preferences', {});
    await probe.call('DELETE on offer preferences', 'DELETE', 'tasks/offer-preferences');
    await probe.call('GET on a launch step', 'GET', 'tasks/launches/launch-x/cancel');
    await probe.call('PUT on connectors', 'PUT', 'connectors', {});
    await probe.call('DELETE on connectors', 'DELETE', 'connectors');
    await probe.call(
      'GET on a connector disconnect',
      'GET',
      'connectors/connector-nothing/disconnect',
    );
    await probe.call('DELETE on a connector', 'DELETE', 'connectors/connector-nothing');
    await probe.call('POST on connector catalog', 'POST', 'connectors/catalog', {});
    await probe.call('GET on connector sync', 'GET', 'connectors/connector-nothing/sync');
    await expectGolden(probe.results, 'refusals-not-found');
  });

  it('ignores extra trailing segments on some routes and answers not found on others', async () => {
    const { started, probe, ids } = await start();
    const made = (id: string): string => {
      ids.push(id);
      return id;
    };
    // Every route is probed with one more segment on the end, on an object that exists, so that a route that
    // ignores the segment (and does its work) cannot be mistaken for one that answers not found because
    // nothing is there. Where the work would reach the network or cannot be undone, the body is one the route
    // refuses: the status then still tells a route that ignores the segment (400) from one that does not (404).
    await setUp(probe, 'setup wiki page', 'POST', 'wiki/pages', {
      title: 'Mina',
      kind: 'person',
      text: 'Mina drinks green tea',
    });
    const goalId = made(
      (
        await setUp(probe, 'setup goal', 'POST', 'goals', {
          title: 'Watch the weather',
          instructions: 'Look at the forecast.',
        })
      )['goal'].id as string,
    );
    const archivedIdea = made(
      (await setUp(probe, 'setup idea to archive', 'POST', 'ideas', { text: 'Visit Jeju' }))['idea']
        .id as string,
    );
    const removedIdea = made(
      (await setUp(probe, 'setup idea to remove', 'POST', 'ideas', { text: 'Read more' }))['idea']
        .id as string,
    );
    const takenIdea = made(
      (await setUp(probe, 'setup idea to take up', 'POST', 'ideas', { text: 'Learn Korean' }))[
        'idea'
      ].id as string,
    );
    const spaceId = made(
      (await setUp(probe, 'setup space', 'POST', 'spaces', { name: 'Garden' }))['space']
        .id as string,
    );
    const removedSpace = made(
      (await setUp(probe, 'setup space to remove', 'POST', 'spaces', { name: 'Attic' }))['space']
        .id as string,
    );
    await setUp(probe, 'setup side chat', 'POST', 'side-chats', {
      id: 'session-a',
      title: 'Ferry',
    });
    // A service that signs in with nothing, so no route that reaches it can cause a side effect.
    const connectorId = made(
      (
        await setUp(probe, 'setup connector', 'POST', 'connectors', {
          title: 'Notes',
          kind: 'notes',
          endpoint: 'https://notes.example.test/mcp',
          auth: 'none',
        })
      )['connector'].id as string,
    );
    const removedConnector = made(
      (
        await setUp(probe, 'setup connector to remove', 'POST', 'connectors', {
          title: 'Spare notes',
          kind: 'notes',
          endpoint: 'https://spare.example.test/mcp',
          auth: 'none',
        })
      )['connector'].id as string,
    );
    const feedItem = made(
      (
        await started.capabilities.goals.post({
          kind: 'report',
          title: 'Done',
          body: 'Nothing to decide.',
        })
      ).id,
    );
    const approving = await pendingApproval(started, ids, 'https://example.com/form');
    const denying = await pendingApproval(started, ids, 'https://example.com/other');
    const { case: opened } = await started.capabilities.cases.open({
      title: 'New sign-in to your account',
      noticed: 'A mail from Example says a new sign-in happened from Seoul at 10:02.',
      source: 'mail:message-1',
    });
    const caseId = made(opened.id);
    const { item: question } = await started.capabilities.cases.ask(caseId, {
      question: 'Did you sign in just now?',
      options: ['Yes, it was me', 'No'],
    });
    made(question.id);

    // Each pair is the route as it is meant, then the same with one more segment on the end.
    await probe.call('search', 'GET', 'search?q=mina');
    await probe.call('search with a trailing segment', 'GET', 'search/x?q=mina');
    await probe.call('search with two trailing segments', 'GET', 'search/x/y?q=mina');
    await probe.call('wiki log with a trailing segment', 'GET', 'wiki/log/x');
    await probe.call('wiki lint with a trailing segment', 'GET', 'wiki/lint/x');
    await probe.call('wiki pages list with a trailing segment', 'GET', 'wiki/pages/x');
    await probe.call('wiki page filed with a trailing segment', 'POST', 'wiki/pages/x', {
      title: 'Another',
      kind: 'person',
      text: 'Another fact',
    });
    await probe.call('wiki pages with a trailing segment', 'GET', 'wiki/pages/mina/x');
    await probe.call('wiki claims with a trailing segment', 'POST', 'wiki/pages/mina/claims/x', {
      text: 'Mina lives in Busan',
    });
    await probe.call('wiki forget with a trailing segment', 'POST', 'wiki/forget/x', {
      claimId: 'claim-none',
    });
    await probe.call('goals list with a trailing segment', 'GET', 'goals/x');
    await probe.call('goal create with a trailing segment', 'POST', 'goals/x', {
      title: 'Another',
      instructions: 'Look at the news.',
    });
    await probe.call('goal read with a trailing segment', 'GET', `goals/${goalId}/x`);
    await probe.call('goal pause with a trailing segment', 'POST', `goals/${goalId}/pause/x`);
    await probe.call('goal resume with a trailing segment', 'POST', `goals/${goalId}/resume/x`);
    await probe.call('goals collection with a trailing segment', 'GET', 'goals/x/y/z');
    // A run that is started is a model call: the scripted model answers it, and the call waits for it.
    started.model.script({ text: 'Nothing new.' });
    await probe.call('goal run with a trailing segment', 'POST', `goals/${goalId}/run/x`);
    await started.capabilities.runner()!.settled();
    await probe.call('feed with a trailing segment', 'GET', 'feed/x');
    await probe.call('feed dismiss with a trailing segment', 'POST', `feed/${feedItem}/dismiss/x`);
    await probe.call(
      'feed approve with a trailing segment',
      'POST',
      `feed/${approving.id}/approve/x`,
    );
    await probe.call('feed deny with a trailing segment', 'POST', `feed/${denying.id}/deny/x`);
    await probe.call(
      'feed answer with a trailing segment',
      'POST',
      `feed/${question.id}/answer/x`,
      {
        choice: 5,
      },
    );
    await probe.call('case list with a trailing segment', 'GET', 'cases/case-x/y/z');
    await probe.call('cases list with a trailing segment', 'GET', 'cases/x');
    await probe.call('case read with a trailing segment', 'GET', `cases/${caseId}/x`);
    await probe.call('case reactions with a trailing segment', 'GET', 'cases/reactions/x');
    await probe.call('case binding with a trailing segment', 'GET', `cases/${caseId}/connector/x`);
    await probe.call(
      'case binding change with a trailing segment',
      'POST',
      `cases/${caseId}/connector/x`,
      { revision: 'r', connectorId: 5 },
    );
    await probe.call('ideas list with a trailing segment', 'GET', 'ideas/x');
    await probe.call('idea create with a trailing segment', 'POST', 'ideas/x', {
      text: 'Visit Busan',
    });
    await probe.call(
      'idea archive with a trailing segment',
      'POST',
      `ideas/${archivedIdea}/archive/x`,
    );
    await probe.call(
      'idea remove with a trailing segment',
      'POST',
      `ideas/${removedIdea}/remove/x`,
    );
    await probe.call(
      'idea make-goal with a trailing segment',
      'POST',
      `ideas/${takenIdea}/make-goal/x`,
    );
    await probe.call('space create with a trailing segment', 'POST', 'spaces/x', { name: 'Shed' });
    await probe.call('space update with a trailing segment', 'POST', `spaces/${spaceId}/update/x`, {
      name: 'Garden',
    });
    await probe.call('space pin with a trailing segment', 'POST', `spaces/${spaceId}/pin/x`, {
      pageId: 'mina',
    });
    await probe.call('space unpin with a trailing segment', 'POST', `spaces/${spaceId}/unpin/x`, {
      pageId: 'mina',
    });
    await probe.call(
      'space remove with a trailing segment',
      'POST',
      `spaces/${removedSpace}/remove/x`,
    );
    await probe.call('spaces with a trailing segment', 'GET', 'spaces/x');
    await probe.call('layout read with a trailing segment', 'GET', 'layout/x');
    await probe.call('layout write with a trailing segment', 'POST', 'layout/x', { tabs: [] });
    await probe.call('side chats with a trailing segment', 'GET', 'side-chats/x');
    await probe.call('side chat create with a trailing segment', 'POST', 'side-chats/x', {
      id: 'session-b',
      title: 'Bus',
    });
    await probe.call(
      'side chat remove with a trailing segment',
      'POST',
      'side-chats/session-a/remove/x',
    );
    await probe.call('delivery with a trailing segment', 'GET', 'delivery/x');
    await probe.call('delivery change with a trailing segment', 'PUT', 'delivery/x', {
      quietHours: { enabled: false },
    });
    await probe.call('delivery webhook with a trailing segment', 'GET', 'delivery/webhook/x');
    await probe.call(
      'delivery webhook put with a trailing segment',
      'PUT',
      'delivery/webhook/x',
      {},
    );
    await probe.call(
      'delivery webhook removal with a trailing segment',
      'DELETE',
      'delivery/webhook/x',
    );
    await probe.call(
      'delivery webhook test with a trailing segment',
      'POST',
      'delivery/webhook/test/x',
    );
    await probe.call('notifications with a trailing segment', 'GET', 'notifications/x');
    await probe.call('push with a trailing segment', 'GET', 'push/x');
    await probe.call('push key with a trailing segment', 'GET', 'push/key/x');
    await probe.call('push status with a trailing segment', 'POST', 'push/status/x', {});
    await probe.call('push subscribe with a trailing segment', 'POST', 'push/subscribe/x', {
      endpoint: 7,
    });
    await probe.call('push stop with a trailing segment', 'DELETE', 'push/subscribe/x');
    await probe.call(
      'push subscriptions with a trailing segment',
      'DELETE',
      'push/subscriptions/x',
    );
    await probe.call('browser with a trailing segment', 'GET', 'browser/x');
    await probe.call('browser screenshot with a trailing segment', 'GET', 'browser/screenshot/x');
    await probe.call('browser stop with a trailing segment', 'POST', 'browser/stop/x');
    await probe.call('settings with a trailing segment', 'GET', 'settings/x');
    await probe.call('settings provider with a trailing segment', 'PUT', 'settings/provider/x', {});
    await probe.call('task definitions with a trailing segment', 'GET', 'tasks/definitions/x/y');
    await probe.call('task definition with a trailing segment', 'GET', 'tasks/definitions/x');
    await probe.call(
      'task start with a trailing segment',
      'POST',
      'tasks/definitions/check-fact-on-page/start/x',
      {},
    );
    await probe.call('task offers list with a trailing segment', 'GET', 'tasks/offers/x');
    await probe.call('task offers with a trailing segment', 'GET', 'tasks/offers/offer-nothing/x');
    await probe.call(
      'task offer decision with a trailing segment',
      'POST',
      'tasks/offers/offer-nothing/decision/x',
      { decision: 'maybe' },
    );
    await probe.call(
      'task offer preferences with a trailing segment',
      'GET',
      'tasks/offer-preferences/x',
    );
    await probe.call(
      'task offer preferences change with a trailing segment',
      'PUT',
      'tasks/offer-preferences/x',
      { nonsense: true },
    );
    await probe.call('task launches list with a trailing segment', 'GET', 'tasks/launches/x');
    await probe.call(
      'task launches with a trailing segment',
      'GET',
      'tasks/launches/launch-nothing/x',
    );
    // The task routes check what they are given before they look for the launch, so an invalid body
    // answers the same for a launch that is not there.
    await probe.call(
      'task launch account with a trailing segment',
      'POST',
      'tasks/launches/launch-nothing/account/x',
      {},
    );
    await probe.call(
      'task launch confirm with a trailing segment',
      'POST',
      'tasks/launches/launch-nothing/confirm/x',
      { reviewDigest: 'short' },
    );
    await probe.call(
      'task launch cancel with a trailing segment',
      'POST',
      'tasks/launches/launch-nothing/cancel/x',
      { now: true },
    );
    await probe.call('connectors list with a trailing segment', 'GET', 'connectors/x');
    await probe.call('connector create with a trailing segment', 'POST', 'connectors/x', {});
    await probe.call('connectors catalog', 'GET', 'connectors/catalog');
    await probe.call('connector case-action summary', 'GET', 'connectors/case-actions/summary');
    await probe.call('connectors catalog with a trailing segment', 'GET', 'connectors/catalog/x');
    await probe.call(
      'connector case-action summary with a trailing segment',
      'GET',
      'connectors/case-actions/summary/x',
    );
    await probe.call(
      'connector case-action fence with a trailing segment',
      'POST',
      'connectors/case-actions/fence/x',
      {},
    );
    await probe.call(
      'connector with a trailing segment',
      'GET',
      'connectors/connector-nothing/x/y/z',
    );
    await probe.call(
      'connector read with a trailing segment',
      'GET',
      `connectors/${connectorId}/x`,
    );
    await probe.call(
      'connector case actions read with a trailing segment',
      'GET',
      `connectors/${connectorId}/case-actions/x`,
    );
    await probe.call(
      'connector pulled with a trailing segment',
      'GET',
      `connectors/${connectorId}/pulled/x`,
    );
    await probe.call(
      'connector attention with a trailing segment',
      'PUT',
      `connectors/${connectorId}/attention/x`,
      { text: 'Ask me about money only.' },
    );
    await probe.call(
      'connector connect with a trailing segment',
      'POST',
      `connectors/${connectorId}/connect/x`,
      {},
    );
    await probe.call(
      'connector token with a trailing segment',
      'POST',
      `connectors/${connectorId}/token/x`,
      { token: 'abc' },
    );
    await probe.call(
      'connector disconnect with a trailing segment',
      'POST',
      `connectors/${connectorId}/disconnect/x`,
      {},
    );
    await probe.call(
      'connector sync with a trailing segment',
      'POST',
      `connectors/${connectorId}/sync/x`,
      { everyMinutes: 'often' },
    );
    await probe.call(
      'connector tool decision with a trailing segment',
      'POST',
      `connectors/${connectorId}/tools/x/y`,
      { decision: 'maybe' },
    );
    // A case request names its tool in the body, so any segment after the route is the extra one.
    await probe.call(
      'connector case actions change with a trailing segment',
      'POST',
      `connectors/${connectorId}/case-actions/x`,
      {},
    );
    await probe.call(
      'connector remove with a trailing segment',
      'POST',
      `connectors/${removedConnector}/remove/x`,
      {},
    );
    await probe.call('goal stop with a trailing segment', 'POST', `goals/${goalId}/stop/x`);
    await probe.call('goals after the trailing-segment calls', 'GET', 'goals');
    await probe.call('ideas after the trailing-segment calls', 'GET', 'ideas?archived=1');
    await probe.call('spaces after the trailing-segment calls', 'GET', 'spaces');
    await probe.call('side chats after the trailing-segment calls', 'GET', 'side-chats');
    await probe.call('connectors after the trailing-segment calls', 'GET', 'connectors');
    await probe.call('feed after the trailing-segment calls', 'GET', 'feed');
    await expectGolden(probe.results, 'refusals-trailing-segments');
  });
});

describe('what the connector provisioning route answers to a key it cannot use', () => {
  it('refuses a missing or malformed key and a method or a trailing segment it does not take', async () => {
    const { probe } = await start();
    const goodBody = {
      title: 'Notes',
      endpoint: 'http://127.0.0.1:9/mcp',
      auth: 'none',
      readTools: ['search'],
    };
    await probe.call('read without a key', 'GET', 'connectors/provision');
    await probe.call('install without a key', 'PUT', 'connectors/provision', goodBody);
    await probe.call('install without a key or a body', 'PUT', 'connectors/provision');
    await probe.call('post without a key', 'POST', 'connectors/provision', goodBody);
    await probe.call('delete without a key', 'DELETE', 'connectors/provision');
    await probe.call('post with a key', 'POST', 'connectors/provision/notes', goodBody);
    await probe.call('delete with a key', 'DELETE', 'connectors/provision/notes');
    await probe.call(
      'read with a key that starts with a dash',
      'GET',
      'connectors/provision/-notes',
    );
    await probe.call(
      'read with a key that starts with a dot',
      'GET',
      'connectors/provision/.notes',
    );
    await probe.call('read with a key that has a space', 'GET', 'connectors/provision/a%20b');
    await probe.call('read with a key that has a slash', 'GET', 'connectors/provision/a%2Fb');
    await probe.call('read with a key that has a colon', 'GET', 'connectors/provision/a:b');
    await probe.call(
      'read with a key of 96 characters',
      'GET',
      `connectors/provision/${'k'.repeat(96)}`,
    );
    await probe.call(
      'read with a key of 97 characters',
      'GET',
      `connectors/provision/${'k'.repeat(97)}`,
    );
    await probe.call(
      'install with a key that starts with a dash',
      'PUT',
      'connectors/provision/-notes',
      goodBody,
    );
    await probe.call(
      'install with a key of 97 characters',
      'PUT',
      `connectors/provision/${'k'.repeat(97)}`,
      goodBody,
    );
    await probe.call(
      'install with a key that is bad and no body',
      'PUT',
      'connectors/provision/a%20b',
    );
    await probe.call('read with a trailing segment', 'GET', 'connectors/provision/notes/x');
    await probe.call(
      'install with a trailing segment',
      'PUT',
      'connectors/provision/notes/x',
      goodBody,
    );
    await probe.call(
      'read with a bad key and a trailing segment',
      'GET',
      'connectors/provision/-notes/x',
    );
    await probe.call('read a good key nobody asked for', 'GET', 'connectors/provision/notes');
    await probe.call(
      'install with a body that is not an object',
      'PUT',
      'connectors/provision/notes',
      ['x'],
    );
    await probe.call('install with no body', 'PUT', 'connectors/provision/notes');
    await probe.call('install with a field it has not', 'PUT', 'connectors/provision/notes', {
      ...goodBody,
      extra: 1,
    });
    await probe.call('install without an endpoint', 'PUT', 'connectors/provision/notes', {
      title: 'Notes',
      auth: 'none',
      readTools: ['search'],
    });
    await probe.call('install with an auth it has not', 'PUT', 'connectors/provision/notes', {
      ...goodBody,
      auth: 'oauth',
    });
    await probe.call('install with a token for no auth', 'PUT', 'connectors/provision/notes', {
      ...goodBody,
      token: 'abc',
    });
    await probe.call('install with no tools', 'PUT', 'connectors/provision/notes', {
      ...goodBody,
      readTools: [],
    });
    await probe.call(
      'install with a tool that is not a name',
      'PUT',
      'connectors/provision/notes',
      {
        ...goodBody,
        readTools: ['not a name'],
      },
    );
    await probe.call(
      'install with an endpoint on this machine',
      'PUT',
      'connectors/provision/notes',
      goodBody,
    );
    await probe.call('read after the refused installs', 'GET', 'connectors/provision/notes');
    await expectGolden(probe.results, 'refusals-provisioning-keys');
  });
});

describe('what the shared server answers before the personal API is reached', () => {
  it('refuses a request without the cookie, the write header or a body the API can use', async () => {
    const { started, probe } = await start();
    const raw = await rawClient(started);
    const record = async (
      label: string,
      path: string,
      init: { method: string; headers?: Record<string, string>; body?: string },
    ): Promise<void> => {
      if (label in probe.results) throw new Error(`Probe label used twice: ${label}`);
      try {
        probe.results[label] = describeReply(await raw.send(path, init), {
          scrub: stateNames(started.stateDir),
        });
      } catch (error) {
        // A connection the server closed on the caller has no status, and how it ended depends on the
        // timing. Any other failure is a fault of this test and must not be recorded as an answer.
        if (!isSocketFailure(error)) throw error;
        probe.results[label] = { status: 0, shape: 'no answer: the connection was closed' };
      }
    };
    const json = { 'content-type': 'application/json' };
    const write = { 'x-robota-api': '1' };
    const withCookie = { cookie: raw.cookie };

    await probe.call('read without the cookie', 'GET', 'wiki/pages', undefined, { cookie: false });
    await probe.call(
      'write without the cookie',
      'POST',
      'wiki/pages',
      { title: 'T' },
      { cookie: false },
    );
    await probe.call(
      'write without the write header',
      'POST',
      'wiki/pages',
      { title: 'T' },
      { write: false },
    );
    await probe.call('read with neither', 'GET', 'wiki/pages', undefined, {
      cookie: false,
      write: false,
    });
    await probe.call('write with neither', 'PUT', 'delivery', {}, { cookie: false, write: false });
    await record('read with a cookie that is wrong', 'wiki/pages', {
      method: 'GET',
      headers: { cookie: 'robota_monitor=wrong' },
    });
    await record('read with the cookie twice', 'wiki/pages', {
      method: 'GET',
      headers: { cookie: `${raw.cookie}; ${raw.cookie}` },
    });
    await record('write with a write header that is not 1', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, 'x-robota-api': 'yes' },
      body: '{}',
    });
    await record('body that is not JSON', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: '{not json',
    });
    await record('body of text with the JSON type', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: 'plain words',
    });
    await record('body of another type', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, 'content-type': 'text/plain', ...write },
      body: '{"title":"T"}',
    });
    await record('body of a form', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, 'content-type': 'application/x-www-form-urlencoded', ...write },
      body: 'title=T',
    });
    await record('body with no type', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...write },
      body: '{"kind":"planet","title":"T","text":"x"}',
    });
    await record('body with no type and no content', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...write },
    });
    await record('body empty for a route that wants an object', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: '',
    });
    await record('body empty for a route that wants nothing', 'browser/stop', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: '',
    });
    await record('body of a bare word', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: 'null',
    });
    await record('body of a string', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: '"text"',
    });
    await record('body of a number', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: '7',
    });
    await record('body of a list', 'wiki/pages', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: '[]',
    });
    for (const [label, path] of [
      ['goals', 'goals'],
      ['ideas', 'ideas'],
      ['spaces', 'spaces'],
      ['layout', 'layout'],
      ['side chats', 'side-chats'],
      ['wiki forget', 'wiki/forget'],
      ['connectors', 'connectors'],
      ['task start', 'tasks/definitions/check-fact-on-page/start'],
    ] as const) {
      await record(`list for a route that wants an object, ${label}`, path, {
        method: 'POST',
        headers: { ...withCookie, ...json, ...write },
        body: '[]',
      });
    }
    await record('list for a route that is changed with PUT, delivery', 'delivery', {
      method: 'PUT',
      headers: { ...withCookie, ...json, ...write },
      body: '[]',
    });
    await record('no body for a route that is changed with PUT, delivery', 'delivery', {
      method: 'PUT',
      headers: { ...withCookie, ...json, ...write },
    });
    await record(
      'no body for a route that is changed with PUT, preferences',
      'tasks/offer-preferences',
      {
        method: 'PUT',
        headers: { ...withCookie, ...json, ...write },
      },
    );
    await record('no body for a route that wants a tab list', 'layout', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
    });
    await record('body that is exactly as large as the server takes', 'wiki/forget', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: objectOfLength(1024 * 1024),
    });
    await record('body one character over what the server takes', 'wiki/forget', {
      method: 'POST',
      headers: { ...withCookie, ...json, ...write },
      body: objectOfLength(1024 * 1024 + 1),
    });
    await record('read with a JSON content type and no body', 'wiki/pages', {
      method: 'GET',
      headers: { ...withCookie, ...json },
    });
    await record('read as HEAD', 'wiki/pages', { method: 'HEAD', headers: withCookie });
    await record('a path that cannot be decoded', 'wiki/%zz', {
      method: 'GET',
      headers: withCookie,
    });
    await record('a path with an encoded slash', 'wiki/pages/a%2Fb', {
      method: 'GET',
      headers: withCookie,
    });
    await record('a path that climbs out of the library', 'wiki/pages/..%2F..%2Fconfig', {
      method: 'GET',
      headers: withCookie,
    });
    await record('a path with empty segments', 'wiki//pages', {
      method: 'GET',
      headers: withCookie,
    });
    await record('a path with a trailing slash', 'wiki/pages/', {
      method: 'GET',
      headers: withCookie,
    });
    await record('a query on a route that takes none', 'wiki/pages?q=x&after=y', {
      method: 'GET',
      headers: withCookie,
    });
    // The server answers the next request after every one of these.
    await probe.call('a plain read afterwards', 'GET', 'wiki/pages');
    await expectGolden(probe.results, 'refusals-request-level');
  });
});
