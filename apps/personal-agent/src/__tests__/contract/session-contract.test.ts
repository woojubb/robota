/**
 * What the model is given in each kind of session the agent runs: the person's chat, a goal run, the
 * run that keeps a connector in sync, the goal run of a started task, the follow-up turn on a case the
 * person answered, and a messenger turn. Each session is driven for one turn against a scripted model,
 * and the tools offered (in the order offered) and the whole system prompt are recorded in a golden
 * file, so a change to what a session may do or is told shows up as a diff.
 *
 * The prompt is stored as lines. Text that differs between runs is replaced by a name before it is
 * recorded: the state directory by `<state>`, and the ids the agent mints (a case, a connector, a goal)
 * by `<id>`. The rest of what a prompt carries is fixed by the state each test sets up: the goal's title,
 * the case's title, observation and the person's answer, the connector's title and the messenger's name.
 *
 * Whether the machine has a Chromium decides what the agent's own browser can do, not what a session is
 * offered or told. Every harness here states that it has none, so the recordings are the same on a
 * machine with one and on one without.
 */
import { realpathSync } from 'node:fs';
import { join } from 'node:path';

import { ConnectorBook, createFileConnectorStore } from '../../connectors/book.js';
import { createStateFiles } from '../../base/host/node/state-files.js';
import { createFixtureChannel } from '../../testing/channel-fixture.js';
import { afterEach, describe, expect, it } from 'vitest';

import { createCaseConnectorBindings } from '../../cases/authority.js';
import { createFileCaseStore } from '../../cases/store.js';
import { createCaseActionScope } from '../../connectors/tool-scope.js';
import { expectGolden, scrub } from '../../testing/api-probe.js';
import { startHarness } from '../../testing/harness.js';
import { PAGE, QUESTION as PAGE_QUESTION, keyOf } from '../../testing/launch-world.js';
import { offeredTools } from '../../testing/scripted-model.js';
import { startStandInConnector, virtualHostFetch } from '../../testing/stand-in-connector.js';

import type { IGoal } from '../../goals/types.js';
import type { IHarness } from '../../testing/harness.js';

let harness: IHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

/**
 * A harness whose browser is stated, not looked for on this machine. The tools a session is offered do not
 * depend on it; what it decides is what the API answers and which tasks can start, so a recording must not
 * depend on whether a Chromium is installed.
 */
function start(options: Parameters<typeof startHarness>[0] = {}): Promise<IHarness> {
  return startHarness({ browserAvailable: () => false, ...options });
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The text of a message whose content is plain text, or the JSON of one that is made of parts. */
function textOf(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

/**
 * What the model was shown by the first request of a session: the tools in the order offered, the system
 * prompt as lines, and the other messages. The state directory, the ids the agent minted (`minted`) and
 * times are replaced by names.
 */
function recorded(started: IHarness, minted: readonly string[] = [], request = 0) {
  const shown = started.model.requests[request]!;
  const exact = [realpathSync(started.stateDir), started.stateDir];
  const lines = (text: string): string[] => scrub(text, { scrub: exact, mask: minted }).split('\n');
  const system = shown.messages.filter((message) => message.role === 'system');
  return {
    tools: offeredTools(shown),
    systemMessages: system.length,
    systemPrompt: system.flatMap((message) => lines(textOf(message.content))),
    otherMessages: shown.messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({ role: message.role, content: lines(textOf(message.content)) })),
  };
}

/** Wait until the one request a session makes has arrived. */
async function firstRequest(started: IHarness): Promise<void> {
  await until(async () => started.model.requests.length > 0, 'the first model request');
}

async function runGoal(
  started: IHarness,
  input: { title: string; instructions: string; readOnly?: boolean },
): Promise<IGoal> {
  const { goals } = started.capabilities;
  const goal = await goals.create(input);
  expect(await started.capabilities.runner()!.runDue()).toBe(1);
  await started.capabilities.runner()!.settled();
  return goal;
}

const MAIL_HOST = 'mail.stand-in.test';

const SIGN_IN = {
  title: 'New sign-in to your account',
  noticed: 'A mail from Example says a new sign-in happened from Seoul at 10:02.',
  source: 'mail:message-1',
};
const QUESTION = { question: 'Did you sign in just now?', options: ['Yes, it was me', 'No'] };

/** A case with its question waiting in the feed, made through the agent's own books. */
async function asked(started: IHarness) {
  const { cases } = started.capabilities;
  const { case: opened } = await cases.open(SIGN_IN);
  const { item } = await cases.ask(opened.id, QUESTION);
  return { opened, item };
}

/** The person's answer through the personal API, as the page sends it. */
async function answer(started: IHarness, feedItemId: string, choice: string): Promise<void> {
  const reply = await started.capabilities.api({
    method: 'POST',
    path: `/feed/${feedItemId}/answer`,
    segments: ['feed', feedItemId, 'answer'],
    query: new URLSearchParams(),
    body: { choice },
  });
  expect(reply.status).toBe(200);
}

/** Wait until the case's goal has run once and that run is over and reported. */
async function turnEnded(started: IHarness, caseId: string): Promise<void> {
  const { goals } = started.capabilities;
  const find = async () => (await goals.list()).find((goal) => goal.caseId === caseId);
  await until(async () => {
    const goal = await find();
    return (
      goal !== undefined &&
      (goal.status === 'done' || goal.status === 'failed') &&
      (await goals.runs(goal.id)).length >= 1
    );
  }, `the turn on ${caseId}`);
  await started.capabilities.runner()!.settled();
}

/**
 * The owner's choices that let a case turn propose one connector action: a connector, a tool its scope
 * allows, and the case bound to it. They are written where the agent reads them, as the settings page does.
 */
async function allowCaseAction(started: IHarness, caseId: string): Promise<void> {
  const book = new ConnectorBook({
    store: createFileConnectorStore(createStateFiles(join(started.stateDir, 'connectors'))),
  });
  const connector = await book.create({
    title: 'Notes',
    kind: 'notes',
    protocol: 'mcp',
    endpoint: 'https://notes.example/mcp',
    auth: 'none',
  });
  const scope = createCaseActionScope(
    createStateFiles(join(started.stateDir, 'case-action-scope')),
  );
  await scope.exclusive(async () => {
    await scope.initialize(connector.id);
    await scope.set(connector.id, 'create_note', true);
  });
  const bindings = createCaseConnectorBindings({
    files: createStateFiles(join(started.stateDir, 'case-connector-bindings')),
    cases: createFileCaseStore(createStateFiles(join(started.stateDir, 'cases'))),
    connectors: book,
    scope,
    writes: createCaseActionScope(createStateFiles(join(started.stateDir, 'cases'))),
  });
  const initial = (await bindings.get(caseId))!;
  expect(await bindings.set(caseId, connector.id, initial.revision)).toBeDefined();
}

describe('what the model is given in each kind of session', () => {
  it("offers the person's chat the agent's tools and the chat-only search", async () => {
    harness = await start();
    harness.model.script({ text: 'Hello.' });
    const reply = await harness.submit('Hello there.');
    expect(reply.status).toBe(200);
    expect(reply.text).toBe('Hello.');
    await expectGolden(recorded(harness), 'sessions-chat');
  });

  it('runs a goal without the goal tools or the chat-only search, in the mode that accepts edits', async () => {
    harness = await start();
    harness.model.script({ text: 'Nothing to report.' });
    const goal = await runGoal(harness, { title: 'Water the plants', instructions: 'Remind me.' });
    expect((await harness.capabilities.goals.get(goal.id))?.status).toBe('done');
    await expectGolden(recorded(harness), 'sessions-goal');
  });

  it('runs a read-only goal in plan mode and records what it is offered', async () => {
    harness = await start();
    harness.model.script({ text: 'Nothing to report.' });
    const goal = await runGoal(harness, {
      title: 'Look around',
      instructions: 'Only read.',
      readOnly: true,
    });
    expect((await harness.capabilities.goals.get(goal.id))?.readOnly).toBe(true);
    expect((await harness.capabilities.goals.get(goal.id))?.status).toBe('done');
    await expectGolden(recorded(harness), 'sessions-goal-read-only');
  });

  it('gives the follow-up turn on an answered case its own prompt and only the tools to look and keep the case', async () => {
    harness = await start();
    const { opened, item } = await asked(harness);
    harness.model.script({ text: 'Noted your answer.' });
    await answer(harness, item.id, 'No');
    await turnEnded(harness, opened.id);
    const goal = (await harness.capabilities.goals.list()).find(
      (entry) => entry.caseId === opened.id,
    )!;
    expect(goal.readOnly).toBe(true);
    expect(goal.status).toBe('done');
    // The case's id is the one piece of data that differs between runs and is named in the prompt.
    await expectGolden(recorded(harness, [opened.id]), 'sessions-case-answer');
  });

  it('adds the connector action to the case turn when the owner allowed one before the answer', async () => {
    harness = await start();
    const { opened, item } = await asked(harness);
    await allowCaseAction(harness, opened.id);
    harness.model.script({ text: 'Noted your answer.' });
    await answer(harness, item.id, 'No');
    await turnEnded(harness, opened.id);
    const goal = (await harness.capabilities.goals.list()).find(
      (entry) => entry.caseId === opened.id,
    )!;
    expect(goal.status).toBe('done');
    const shown = recorded(harness, [opened.id]);
    expect(shown.tools).toContain('ConnectorAct');
    await expectGolden(shown, 'sessions-case-answer-with-action');
  });

  it('gives a connector sync run only the tools to read and keep from the service, and its own progress tool', async () => {
    const mail = await startStandInConnector({
      access: 'open',
      publicBase: `https://${MAIL_HOST}`,
      tools: [{ name: 'list_messages', annotations: { readOnlyHint: true }, run: () => '[]' }],
    });
    try {
      harness = await start({
        connectorNetwork: {
          fetch: virtualHostFetch({ [MAIL_HOST]: mail.port }),
          lookup: async () => ['203.0.113.10'],
        },
      });
      const call = async (method: string, segments: string[], body?: unknown) =>
        harness!.capabilities.api({
          method,
          path: `/${segments.join('/')}`,
          segments,
          query: new URLSearchParams(),
          body,
        });
      const made = await call('POST', ['connectors'], {
        title: 'Work mail',
        kind: 'mail',
        endpoint: `https://${MAIL_HOST}/mcp`,
        auth: 'none',
      });
      expect(made.status).toBe(200);
      const connectorId = (made.body as { connector: { id: string } }).connector.id;
      expect(
        (await call('POST', ['connectors', connectorId, 'sync'], { everyMinutes: 60 })).status,
      ).toBe(200);
      const goal = (await harness.capabilities.goals.list()).find(
        (entry) => entry.connectorId === connectorId,
      )!;
      harness.model.script({ text: 'Nothing new.' });
      expect(await harness.capabilities.runner()!.runDue()).toBe(1);
      await harness.capabilities.runner()!.settled(goal.id);
      expect((await harness.capabilities.goals.get(goal.id))?.status).not.toBe('failed');
      const shown = recorded(harness, [connectorId, goal.id]);
      expect(shown.tools).toContain('ConnectorSyncProgress');
      await expectGolden(shown, 'sessions-sync');
    } finally {
      await mail.close();
    }
  });

  it('gives the goal run of a started task only the browser tools that read, and tells it the page is data', async () => {
    // The start is judged on the stated browser, so it must be available; no page is opened because the
    // scripted model only answers in text.
    harness = await start({ browserAvailable: () => true });
    harness.model.script({ text: 'Yes.' });
    const started = await harness.capabilities.api({
      method: 'POST',
      path: '/tasks/definitions/check-fact-on-page/start',
      segments: ['tasks', 'definitions', 'check-fact-on-page', 'start'],
      query: new URLSearchParams(),
      body: { idempotencyKey: keyOf(1), inputs: { page: PAGE, question: PAGE_QUESTION } },
    });
    expect(started.status).toBe(201);
    const { goalId, launch } = started.body as { goalId: string; launch: { id: string } };
    // The goal is run by the runner as soon as the start made it, not by this test.
    await firstRequest(harness);
    await harness.capabilities.runner()!.settled(goalId);
    const goal = (await harness.capabilities.goals.get(goalId))!;
    expect(goal).toMatchObject({ status: 'done', readOnly: true });
    await expectGolden(recorded(harness, [goalId, launch.id]), 'sessions-task-launch');
  });

  it("offers a messenger turn the agent's tools without the chat-only search, and says it is a messenger", async () => {
    harness = await start();
    const channel = createFixtureChannel();
    await harness.capabilities.channels.connect({ adapter: channel, ownerSenderIds: ['owner-1'] });
    harness.model.script({ text: 'Dinner is at seven.' });
    await channel.deliver('chat-1', 'owner-1', 'When is dinner?');
    expect(channel.sent).toEqual([{ conversationId: 'chat-1', text: 'Dinner is at seven.' }]);
    await firstRequest(harness);
    await expectGolden(recorded(harness), 'sessions-channel');
  });
});
