/**
 * What the personal API answers for the owner's work: goals, the feed, ideas and spaces. Each scenario
 * records its calls with the probe, and the plain values that tell one answer from another next to them,
 * and compares both with a golden file, so a change of an answer shows up as a change of that file and
 * nothing else does. The recordings state what the routes do, whether or not it is what a design would
 * choose; a comment in a scenario says what looks odd.
 *
 * The agent's own browser is pinned as unavailable, so the recordings read the same on a machine with a
 * Chromium and on one without.
 */
import { rmSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import { expectGolden, startProbe } from '../../testing/api-probe.js';
import { createFixtureWebRoot, startHarness } from '../../testing/harness.js';

import type { IApiReply, IHarness } from '../../testing/harness.js';

let harness: IHarness | undefined;
let webRoot: string | undefined;
/** Ids the agent minted during a scenario, which a message may name and a recording must not repeat. */
const minted: string[] = [];
afterEach(async () => {
  await harness?.close();
  harness = undefined;
  if (webRoot !== undefined) rmSync(webRoot, { recursive: true, force: true });
  webRoot = undefined;
});

type TProbe = Awaited<ReturnType<typeof startProbe>>;

/** Everything the scenarios read out of an answer body without a type of its own. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type TBody = any;

async function open(): Promise<{ started: IHarness; probe: TProbe }> {
  webRoot = createFixtureWebRoot();
  minted.length = 0;
  // Whether a Chromium is installed must not change what is recorded.
  harness = await startHarness({ gui: true, webRoot, browserAvailable: () => false });
  return { started: harness, probe: await startProbe(harness, { mask: minted }) };
}

/** Collects the ids an answer names, so a message that repeats one is masked in the recording. */
function collectIds(value: unknown): void {
  if (Array.isArray(value)) value.forEach(collectIds);
  else if (typeof value === 'object' && value !== null)
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:id|goalId|runId|pageId)$/u.test(key) && typeof child === 'string')
        minted.push(child);
      else collectIds(child);
    }
}

/** The body of an answer; the ids it names are remembered for masking. */
function bodyOf(reply: IApiReply): TBody {
  collectIds(reply.body);
  return reply.body;
}

/** The state of the goal in an answer: its status and whether it is scheduled to run. */
function goalState(reply: IApiReply): unknown {
  const goal = bodyOf(reply).goal as Record<string, unknown>;
  return { status: goal['status'], hasNextRunAt: goal['nextRunAt'] !== undefined };
}

/** A call that builds state rather than being recorded: it must answer 200, or the scenario means nothing. */
async function setup(probe: TProbe, method: string, path: string, body?: unknown): Promise<TBody> {
  const reply = await probe.client.send(method, path, body);
  expect(reply.status, `${method} ${path}`).toBe(200);
  return bodyOf(reply);
}

/** Puts a plain value into the golden next to the calls, for what a body's shape cannot show. */
function note(probe: TProbe, label: string, value: unknown): void {
  if (label in probe.results) throw new Error(`Probe label used twice: ${label}`);
  (probe.results as Record<string, unknown>)[label] = value;
}

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const value = await read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** The model call a goal run asks for an approval with: no connector exists, so only the prompt matters. */
const CONNECTOR_CALL = {
  tool: 'ConnectorAct',
  args: { connector: 'stand-in', tool: 'send', argumentsJson: '{}' },
} as const;

const pendingApproval = (started: IHarness) => () =>
  started.capabilities.goals
    .feed()
    .then((items) => items.find((item) => item.approval?.state === 'pending'));

/** A reply the scripted model gives only when the test lets it, so a run stays in progress until then. */
function gatedReply(text: string): { open: () => void; reply: () => Promise<{ text: string }> } {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, reply: () => gate.then(() => ({ text })) };
}

describe('the personal API: goals', () => {
  it('creates, reads, pauses, resumes and stops a goal, and refuses bad input', async () => {
    const { probe } = await open();
    await probe.call('goals-list-empty', 'GET', 'goals');
    const minimal = bodyOf(
      await probe.call('goals-create-minimal', 'POST', 'goals', {
        title: 'Watch the river level',
        instructions: 'Check the river level and tell me when it rises.',
      }),
    );
    await probe.call('goals-create-scheduled-read-only', 'POST', 'goals', {
      title: 'Price watch',
      instructions: 'Look at the ticket price.',
      everyMinutes: 60,
      readOnly: true,
    });
    await probe.call('goals-create-missing-title', 'POST', 'goals', { instructions: 'Do it.' });
    await probe.call('goals-create-blank-instructions', 'POST', 'goals', {
      title: 'Blank',
      instructions: '   ',
    });
    await probe.call('goals-create-every-minutes-string', 'POST', 'goals', {
      title: 'Typed wrong',
      instructions: 'Do it.',
      everyMinutes: '60',
    });
    await probe.call('goals-create-every-minutes-fraction', 'POST', 'goals', {
      title: 'Fraction',
      instructions: 'Do it.',
      everyMinutes: 1.5,
    });
    await probe.call('goals-create-secret', 'POST', 'goals', {
      title: 'Secret',
      instructions: 'password: hunter2-very-secret',
    });
    await probe.call('goals-create-body-is-a-list', 'POST', 'goals', []);
    await probe.call('goals-list', 'GET', 'goals');

    const goalId = minimal.goal.id as string;
    await probe.call('goals-get', 'GET', `goals/${goalId}`);
    await probe.call('goals-get-unknown', 'GET', 'goals/goal-unknown');
    note(
      probe,
      'values-goal-created',
      goalState(await probe.client.send('GET', `goals/${goalId}`)),
    );
    note(
      probe,
      'values-goal-paused',
      goalState(await probe.call('goals-pause', 'POST', `goals/${goalId}/pause`)),
    );
    note(
      probe,
      'values-goal-paused-again',
      goalState(await probe.call('goals-pause-again', 'POST', `goals/${goalId}/pause`)),
    );
    await probe.call('goals-pause-unknown', 'POST', 'goals/goal-unknown/pause');
    note(
      probe,
      'values-goal-resumed',
      goalState(await probe.call('goals-resume', 'POST', `goals/${goalId}/resume`)),
    );
    note(
      probe,
      'values-goal-resumed-again',
      goalState(await probe.call('goals-resume-already-active', 'POST', `goals/${goalId}/resume`)),
    );
    await probe.call('goals-resume-unknown', 'POST', 'goals/goal-unknown/resume');
    await probe.call('goals-run-unknown', 'POST', 'goals/goal-unknown/run');
    await probe.call('goals-unknown-action', 'POST', `goals/${goalId}/rename`, {});
    await probe.call('goals-put-is-not-a-route', 'PUT', 'goals', {});
    await probe.call('goals-stop-unknown', 'POST', 'goals/goal-unknown/stop');
    await probe.call('goals-stop', 'POST', `goals/${goalId}/stop`);
    await probe.call('goals-stop-again', 'POST', `goals/${goalId}/stop`);
    await probe.call('goals-get-after-stop', 'GET', `goals/${goalId}`);
    await probe.call('goals-list-after-stop', 'GET', 'goals');

    await expectGolden(probe.results, 'work-goals-lifecycle');
  });

  it('runs a goal now against the model and records the answer, the goal and the feed after it', async () => {
    const { started, probe } = await open();
    const first = await setup(probe, 'POST', 'goals', {
      title: 'Morning briefing',
      instructions: 'Say what is on today.',
    });
    // A second goal is due as well: running one runs every goal that is due, which the run answer hides.
    const second = await setup(probe, 'POST', 'goals', {
      title: 'Evening briefing',
      instructions: 'Say what happened today.',
    });
    const paused = await setup(probe, 'POST', 'goals', {
      title: 'Paused briefing',
      instructions: 'Say nothing yet.',
      everyMinutes: 30,
    });
    await setup(probe, 'POST', `goals/${paused.goal.id}/pause`);
    const firstId = first.goal.id as string;
    const secondId = second.goal.id as string;
    const pausedId = paused.goal.id as string;

    // The model waits for the test, so the goal is still in progress when the run answer is built.
    const gate = gatedReply('Nothing is on today.');
    started.model.script(gate.reply);
    await probe.call('run-answer-while-running', 'POST', `goals/${firstId}/run`);
    await probe.call('goal-while-running', 'GET', `goals/${firstId}`);
    note(probe, 'values-while-running', await valuesOf(probe, firstId));
    await probe.call('run-again-while-running', 'POST', `goals/${firstId}/run`);
    await probe.call('pause-while-running', 'POST', `goals/${firstId}/pause`);
    await probe.call('stop-while-running', 'POST', `goals/${firstId}/stop`);
    await probe.call('feed-while-running', 'GET', 'feed');
    gate.open();
    await started.capabilities.runner()!.settled();

    await probe.call('goal-after-run', 'GET', `goals/${firstId}`);
    await probe.call('other-due-goal-after-run', 'GET', `goals/${secondId}`);
    note(probe, 'values-after-run', {
      first: await valuesOf(probe, firstId),
      other: await valuesOf(probe, secondId),
    });
    await probe.call('feed-after-run', 'GET', 'feed');
    note(probe, 'values-feed-after-run', await feedValues(probe));

    // A paused goal is resumed by the run, and runs although it is not due.
    started.model.script({ text: 'Ran although paused.' });
    await probe.call('run-answer-paused-goal', 'POST', `goals/${pausedId}/run`);
    await started.capabilities.runner()!.settled();
    await probe.call('goal-after-run-paused-goal', 'GET', `goals/${pausedId}`);
    note(probe, 'values-paused-goal-after-run', await valuesOf(probe, pausedId));

    // A goal that finished runs again when asked.
    started.model.script({ text: 'Second time.' });
    await probe.call('run-answer-finished-goal', 'POST', `goals/${firstId}/run`);
    await started.capabilities.runner()!.settled();
    await probe.call('goal-after-second-run', 'GET', `goals/${firstId}`);
    note(probe, 'values-after-second-run', await valuesOf(probe, firstId));

    await expectGolden(probe.results, 'work-goals-run');
  });

  it('runs a read-only scheduled goal and keeps it scheduled afterwards', async () => {
    const { started, probe } = await open();
    const created = await setup(probe, 'POST', 'goals', {
      title: 'Price watch',
      instructions: 'Look at the ticket price.',
      everyMinutes: 60,
      readOnly: true,
    });
    const goalId = created.goal.id as string;
    started.model.script({ text: 'Price is 40 dollars.' });
    await probe.call('run-read-only', 'POST', `goals/${goalId}/run`);
    await started.capabilities.runner()!.settled();
    await probe.call('read-only-goal-after-run', 'GET', `goals/${goalId}`);
    note(probe, 'values-read-only-goal', await valuesOf(probe, goalId));
    await expectGolden(probe.results, 'work-goals-run-read-only');
  });
});

/** The plain facts of a goal that make a diff readable: status, schedule kind, runs and their actions. */
async function valuesOf(probe: TProbe, goalId: string): Promise<unknown> {
  const body = bodyOf(await probe.client.send('GET', `goals/${goalId}`));
  const goal = body.goal as Record<string, unknown>;
  return {
    status: goal['status'],
    readOnly: goal['readOnly'],
    everyMinutes: goal['everyMinutes'] ?? null,
    hasLastRunAt: goal['lastRunAt'] !== undefined,
    hasNextRunAt: goal['nextRunAt'] !== undefined,
    goalKeys: Object.keys(goal).sort(),
    runs: (body.runs as TBody[]).map((run) => ({
      outcome: run.outcome,
      report: run.report,
      runKeys: Object.keys(run).sort(),
      actions: (run.actions as TBody[]).map((action) => [action.tool, action.outcome]),
    })),
  };
}

/** The feed as a reader sees it, without ids or times: kind, title, body and the approval's state. */
async function feedValues(probe: TProbe): Promise<unknown> {
  const body = bodyOf(await probe.client.send('GET', 'feed'));
  const shown = (body.items as TBody[]).map((item) => ({
    kind: item.kind,
    title: item.title,
    body: item.body,
    dismissed: item.dismissed,
    approval: item.approval === undefined ? null : [item.approval.tool, item.approval.state],
    itemKeys: Object.keys(item).sort(),
  }));
  // Reports of goals that ran together arrive in the order their runs ended, which no test controls.
  return shown.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

describe('the personal API: the feed', () => {
  it('shows a report, dismisses it, and refuses answers for items that do not exist', async () => {
    const { started, probe } = await open();
    await probe.call('feed-empty', 'GET', 'feed');
    const goal = await setup(probe, 'POST', 'goals', {
      title: 'Morning briefing',
      instructions: 'Say what is on today.',
    });
    started.model.script({ text: 'Nothing is on today.' });
    await setup(probe, 'POST', `goals/${goal.goal.id}/run`);
    await started.capabilities.runner()!.settled();

    const feed = bodyOf(await probe.call('feed-after-goal-run', 'GET', 'feed'));
    note(probe, 'values-feed-after-goal-run', await feedValues(probe));
    const itemId = feed.items[0].id as string;
    await probe.call('feed-approve-unknown', 'POST', 'feed/feed-unknown/approve');
    await probe.call('feed-deny-unknown', 'POST', 'feed/feed-unknown/deny');
    // A report is no approval: answering it is refused the same way as an item that does not exist.
    await probe.call('feed-approve-a-report', 'POST', `feed/${itemId}/approve`);
    await probe.call('feed-deny-a-report', 'POST', `feed/${itemId}/deny`);
    await probe.call('feed-dismiss-unknown', 'POST', 'feed/feed-unknown/dismiss');
    await probe.call('feed-dismiss', 'POST', `feed/${itemId}/dismiss`);
    await probe.call('feed-after-dismiss', 'GET', 'feed');
    await probe.call('feed-dismiss-again', 'POST', `feed/${itemId}/dismiss`);
    await probe.call('feed-unknown-action', 'POST', `feed/${itemId}/archive`, {});
    await probe.call('feed-put-is-not-a-route', 'PUT', 'feed', {});
    await probe.call('feed-item-get-is-not-a-route', 'GET', `feed/${itemId}`);

    await expectGolden(probe.results, 'work-feed-report');
  });

  it('holds a goal at an approval until the person approves it from the feed', async () => {
    const { started, probe } = await open();
    const goal = await setup(probe, 'POST', 'goals', {
      title: 'Send the update',
      instructions: 'Send the weekly update.',
    });
    const goalId = goal.goal.id as string;
    started.model.script(CONNECTOR_CALL, { text: 'The update went out.' });
    await setup(probe, 'POST', `goals/${goalId}/run`);
    const pending = await until(pendingApproval(started), 'the pending approval');

    await probe.call('feed-with-pending-approval', 'GET', 'feed');
    note(probe, 'values-feed-with-pending-approval', await feedValues(probe));
    await probe.call('goal-waiting-for-approval', 'GET', `goals/${goalId}`);
    note(probe, 'values-goal-waiting', await valuesOf(probe, goalId));
    await probe.call('pause-while-waiting', 'POST', `goals/${goalId}/pause`);
    await probe.call('stop-while-waiting', 'POST', `goals/${goalId}/stop`);
    await probe.call('dismiss-pending-approval', 'POST', `feed/${pending.id}/dismiss`);
    await probe.call('approve', 'POST', `feed/${pending.id}/approve`);
    await started.capabilities.runner()!.settled();
    await probe.call('approve-again', 'POST', `feed/${pending.id}/approve`);
    await probe.call('deny-after-approve', 'POST', `feed/${pending.id}/deny`);
    await probe.call('feed-after-approve', 'GET', 'feed');
    note(probe, 'values-feed-after-approve', await feedValues(probe));
    await probe.call('goal-after-approve', 'GET', `goals/${goalId}`);
    note(probe, 'values-goal-after-approve', await valuesOf(probe, goalId));
    await probe.call('dismiss-answered-approval', 'POST', `feed/${pending.id}/dismiss`);
    await probe.call('feed-after-dismiss-answered', 'GET', 'feed');

    await expectGolden(probe.results, 'work-feed-approve');
  });

  it('refuses the action when the person denies the approval, and the goal still reports', async () => {
    const { started, probe } = await open();
    const goal = await setup(probe, 'POST', 'goals', {
      title: 'Send the update',
      instructions: 'Send the weekly update.',
    });
    const goalId = goal.goal.id as string;
    started.model.script(CONNECTOR_CALL, { text: 'I did not send it.' });
    await setup(probe, 'POST', `goals/${goalId}/run`);
    const pending = await until(pendingApproval(started), 'the pending approval');

    await probe.call('deny', 'POST', `feed/${pending.id}/deny`);
    await started.capabilities.runner()!.settled();
    await probe.call('deny-again', 'POST', `feed/${pending.id}/deny`);
    await probe.call('approve-after-deny', 'POST', `feed/${pending.id}/approve`);
    await probe.call('feed-after-deny', 'GET', 'feed');
    note(probe, 'values-feed-after-deny', await feedValues(probe));
    await probe.call('goal-after-deny', 'GET', `goals/${goalId}`);
    note(probe, 'values-goal-after-deny', await valuesOf(probe, goalId));

    await expectGolden(probe.results, 'work-feed-deny');
  });
});

describe('the personal API: ideas', () => {
  it('adds, lists, archives and removes ideas, and refuses bad input', async () => {
    const { probe } = await open();
    await probe.call('ideas-list-empty', 'GET', 'ideas');
    const picnic = bodyOf(
      await probe.call('ideas-add', 'POST', 'ideas', {
        text: 'Plan a picnic at the river this weekend.',
        tags: ['Weekend', 'family', 'weekend'],
      }),
    );
    const reading = bodyOf(
      await probe.call('ideas-add-without-tags', 'POST', 'ideas', {
        text: 'Read the book Mina lent me.',
      }),
    );
    const drafted = bodyOf(
      await probe.call('ideas-add-third', 'POST', 'ideas', { text: 'Draft the trip budget.' }),
    );
    await probe.call('ideas-add-missing-text', 'POST', 'ideas', {});
    await probe.call('ideas-add-blank-text', 'POST', 'ideas', { text: '   ' });
    await probe.call('ideas-add-tags-not-a-list', 'POST', 'ideas', { text: 'x', tags: 'family' });
    await probe.call('ideas-add-tag-not-a-string', 'POST', 'ideas', { text: 'x', tags: [1] });
    await probe.call('ideas-add-bad-tag', 'POST', 'ideas', {
      text: 'Idea with a bad tag.',
      tags: ['two words'],
    });
    await probe.call('ideas-add-secret', 'POST', 'ideas', {
      text: 'password: hunter2-very-secret',
    });
    await probe.call('ideas-add-body-is-a-list', 'POST', 'ideas', []);

    const picnicId = picnic.idea.id as string;
    const readingId = reading.idea.id as string;
    const draftedId = drafted.idea.id as string;
    const listed = bodyOf(await probe.call('ideas-list', 'GET', 'ideas'));
    note(probe, 'values-ideas-list', {
      count: listed.ideas.length,
      tags: listed.ideas.map((idea: TBody) => idea.tags.join(',')).sort(),
      origins: listed.ideas.map((idea: TBody) => idea.origin).sort(),
      statuses: listed.ideas.map((idea: TBody) => idea.status).sort(),
    });
    const byTag = bodyOf(await probe.call('ideas-list-by-tag', 'GET', 'ideas?tag=family'));
    note(probe, 'values-ideas-by-tag', byTag.ideas.length);
    await probe.call('ideas-list-by-unknown-tag', 'GET', 'ideas?tag=nothing');
    await probe.call('ideas-list-empty-tag', 'GET', 'ideas?tag=');

    await probe.call('ideas-archive', 'POST', `ideas/${readingId}/archive`);
    await probe.call('ideas-archive-again', 'POST', `ideas/${readingId}/archive`);
    await probe.call('ideas-archive-unknown', 'POST', 'ideas/idea-unknown/archive');
    const afterArchive = bodyOf(await probe.call('ideas-list-after-archive', 'GET', 'ideas'));
    note(probe, 'values-ideas-after-archive', afterArchive.ideas.length);
    const withArchived = bodyOf(
      await probe.call('ideas-list-with-archived', 'GET', 'ideas?archived=1'),
    );
    note(probe, 'values-ideas-with-archived', {
      count: withArchived.ideas.length,
      statuses: withArchived.ideas.map((idea: TBody) => idea.status).sort(),
    });
    const archivedWord = bodyOf(
      await probe.call('ideas-list-archived-true-word', 'GET', 'ideas?archived=true'),
    );
    note(probe, 'values-ideas-archived-true-word', archivedWord.ideas.length);

    await probe.call('ideas-remove', 'POST', `ideas/${draftedId}/remove`);
    await probe.call('ideas-remove-again', 'POST', `ideas/${draftedId}/remove`);
    await probe.call('ideas-remove-unknown', 'POST', 'ideas/idea-unknown/remove');
    await probe.call('ideas-unknown-action', 'POST', `ideas/${picnicId}/rename`, {});
    await probe.call('ideas-get-one-is-not-a-route', 'GET', `ideas/${picnicId}`);
    await probe.call('ideas-list-at-the-end', 'GET', 'ideas?archived=1');

    await expectGolden(probe.results, 'work-ideas-lifecycle');
  });

  it('turns an idea into a goal once, and refuses an idea that was taken up or archived', async () => {
    const { probe } = await open();
    const picnic = await setup(probe, 'POST', 'ideas', {
      text: 'Plan a picnic at the river this weekend. Ask Mina about the food.',
      tags: ['weekend'],
    });
    const long = await setup(probe, 'POST', 'ideas', {
      text: `${'Organise the whole spring garden. '.repeat(4)}Start with the beds.`,
    });
    const archived = await setup(probe, 'POST', 'ideas', { text: 'Learn to bake bread.' });
    await setup(probe, 'POST', `ideas/${archived.idea.id}/archive`);

    await probe.call('make-goal-unknown', 'POST', 'ideas/idea-unknown/make-goal');
    await probe.call('make-goal', 'POST', `ideas/${picnic.idea.id}/make-goal`);
    await probe.call('make-goal-again', 'POST', `ideas/${picnic.idea.id}/make-goal`);
    await probe.call('make-goal-long-text', 'POST', `ideas/${long.idea.id}/make-goal`);
    await probe.call('make-goal-archived', 'POST', `ideas/${archived.idea.id}/make-goal`);
    await probe.call('archive-a-taken-up-idea', 'POST', `ideas/${picnic.idea.id}/archive`);
    const goals = bodyOf(await probe.call('goals-after-make-goal', 'GET', 'goals'));
    note(probe, 'values-goals-after-make-goal', {
      titles: goals.goals.map((goal: TBody) => goal.title).sort(),
      readOnly: goals.goals.map((goal: TBody) => goal.readOnly),
    });
    const ideas = bodyOf(await probe.call('ideas-after-make-goal', 'GET', 'ideas?archived=1'));
    note(
      probe,
      'values-ideas-after-make-goal',
      ideas.ideas
        .map((idea: TBody) => ({
          status: idea.status,
          takenUpAs: idea.takenUpAs === undefined ? null : String(idea.takenUpAs).split(':')[0],
        }))
        .sort((a: TBody, b: TBody) =>
          `${a.status}${a.takenUpAs}`.localeCompare(`${b.status}${b.takenUpAs}`),
        ),
    );

    await expectGolden(probe.results, 'work-ideas-make-goal');
  });
});

describe('the personal API: spaces', () => {
  it('creates, updates, pins, unpins and lists spaces, and refuses bad input', async () => {
    const { probe } = await open();
    const page = await setup(probe, 'POST', 'wiki/pages', {
      title: 'River trip',
      kind: 'person',
      text: 'The river trip is planned for May',
    });
    const pageId = page.pageId as string;

    await probe.call('spaces-list-empty', 'GET', 'spaces');
    const created = bodyOf(
      await probe.call('spaces-create', 'POST', 'spaces', {
        name: 'River   trip',
        instructions: '  Keep the trip plans here.  ',
      }),
    );
    const bare = bodyOf(
      await probe.call('spaces-create-without-instructions', 'POST', 'spaces', { name: 'Garden' }),
    );
    await probe.call('spaces-create-missing-name', 'POST', 'spaces', {});
    await probe.call('spaces-create-blank-name', 'POST', 'spaces', { name: '   ' });
    await probe.call('spaces-create-instructions-not-text', 'POST', 'spaces', {
      name: 'Typed wrong',
      instructions: 5,
    });
    await probe.call('spaces-create-secret', 'POST', 'spaces', {
      name: 'Secrets',
      instructions: 'password: hunter2-very-secret',
    });
    await probe.call('spaces-create-body-is-a-list', 'POST', 'spaces', []);
    note(probe, 'values-space-created', {
      name: created.space.name,
      instructions: created.space.instructions,
      tag: created.space.tag,
      pages: created.space.pages,
      pinned: created.space.pinned,
      opening: created.space.opening,
      keys: Object.keys(created.space).sort(),
      bareName: bare.space.name,
    });
    const spaceId = created.space.id as string;

    await probe.call('spaces-list', 'GET', 'spaces');
    await probe.call('spaces-update', 'POST', `spaces/${spaceId}/update`, {
      name: 'River trip 2',
      instructions: 'Plans and packing lists.',
    });
    await probe.call('spaces-update-missing-name', 'POST', `spaces/${spaceId}/update`, {
      instructions: 'x',
    });
    await probe.call('spaces-update-without-instructions', 'POST', `spaces/${spaceId}/update`, {
      name: 'River trip 3',
    });
    await probe.call('spaces-update-secret', 'POST', `spaces/${spaceId}/update`, {
      name: 'River trip',
      instructions: 'password: hunter2-very-secret',
    });
    await probe.call('spaces-update-unknown', 'POST', 'spaces/space-unknown/update', {
      name: 'x',
    });
    const pinned = bodyOf(
      await probe.call('spaces-pin', 'POST', `spaces/${spaceId}/pin`, { pageId }),
    );
    note(probe, 'values-space-pinned', {
      pages: pinned.space.pages,
      pinned: pinned.space.pinned,
      opening: pinned.space.opening,
    });
    await probe.call('spaces-pin-again', 'POST', `spaces/${spaceId}/pin`, { pageId });
    await probe.call('spaces-pin-unknown-page', 'POST', `spaces/${spaceId}/pin`, {
      pageId: 'no-such-page',
    });
    await probe.call('spaces-pin-missing-page-id', 'POST', `spaces/${spaceId}/pin`, {});
    await probe.call('spaces-pin-unknown-space', 'POST', 'spaces/space-unknown/pin', { pageId });
    await probe.call('spaces-list-with-pinned-page', 'GET', 'spaces');
    await probe.call('spaces-unpin', 'POST', `spaces/${spaceId}/unpin`, { pageId });
    await probe.call('spaces-unpin-not-pinned', 'POST', `spaces/${spaceId}/unpin`, { pageId });
    await probe.call('spaces-unpin-unknown-page', 'POST', `spaces/${spaceId}/unpin`, {
      pageId: 'no-such-page',
    });
    await probe.call('spaces-unpin-unknown-space', 'POST', 'spaces/space-unknown/unpin', {
      pageId,
    });

    // A pinned page that is forgotten from the library drops out of the pinned list but stays in the space.
    await setup(probe, 'POST', `spaces/${spaceId}/pin`, { pageId });
    await setup(probe, 'POST', 'wiki/forget', { pageId });
    const afterForget = bodyOf(
      await probe.call('spaces-list-after-page-forgotten', 'GET', 'spaces'),
    );
    note(
      probe,
      'values-space-after-page-forgotten',
      afterForget.spaces.map((space: TBody) => ({
        pages: space.pages.length,
        pinned: space.pinned.length,
      })),
    );
    await probe.call('spaces-unknown-action', 'POST', `spaces/${spaceId}/rename`, {});
    await probe.call('spaces-get-one-is-not-a-route', 'GET', `spaces/${spaceId}`);
    await probe.call('spaces-put-is-not-a-route', 'PUT', 'spaces', {});

    await expectGolden(probe.results, 'work-spaces-lifecycle');
  });

  it('removes a space together with its tab in the layout', async () => {
    const { probe } = await open();
    const first = await setup(probe, 'POST', 'spaces', { name: 'River trip' });
    const second = await setup(probe, 'POST', 'spaces', { name: 'Garden' });
    const firstId = first.space.id as string;
    const secondId = second.space.id as string;
    const named = (tabs: readonly string[]): string[] =>
      tabs.map((tab) =>
        tab === `space:${firstId}`
          ? 'space:<first>'
          : tab === `space:${secondId}`
            ? 'space:<second>'
            : tab,
      );

    const empty = bodyOf(await probe.call('layout-before-any-save', 'GET', 'layout'));
    note(probe, 'values-layout-before-any-save', empty.tabs);
    const saved = bodyOf(
      await probe.call('layout-save', 'POST', 'layout', {
        tabs: ['chat', `space:${firstId}`, 'feed', `space:${secondId}`, 'goals'],
      }),
    );
    note(probe, 'values-layout-saved', named(saved.tabs));
    await probe.call('layout-save-not-a-list', 'POST', 'layout', { tabs: 'chat' });
    await probe.call('layout-save-not-a-tab', 'POST', 'layout', { tabs: ['chat', 'settings'] });
    const before = bodyOf(await probe.call('layout-before-remove', 'GET', 'layout'));
    note(probe, 'values-layout-before-remove', named(before.tabs));

    await probe.call('space-remove-unknown', 'POST', 'spaces/space-unknown/remove');
    await probe.call('space-remove', 'POST', `spaces/${firstId}/remove`);
    const after = bodyOf(await probe.call('layout-after-remove', 'GET', 'layout'));
    note(probe, 'values-layout-after-remove', named(after.tabs));
    await probe.call('space-remove-again', 'POST', `spaces/${firstId}/remove`);
    await probe.call('spaces-list-after-remove', 'GET', 'spaces');
    const stillThere = bodyOf(await probe.call('layout-after-remove-again', 'GET', 'layout'));
    note(probe, 'values-layout-after-remove-again', named(stillThere.tabs));

    await probe.call('space-remove-second', 'POST', `spaces/${secondId}/remove`);
    const last = bodyOf(await probe.call('layout-after-second-remove', 'GET', 'layout'));
    note(probe, 'values-layout-after-second-remove', named(last.tabs));

    // The layout takes a tab for a space that never existed, and keeps it.
    const unknown = bodyOf(
      await probe.call('layout-save-tab-of-unknown-space', 'POST', 'layout', {
        tabs: [...last.tabs, 'space:space-unknown', 'space:space-unknown'],
      }),
    );
    note(probe, 'values-layout-saved-unknown-space-tab', unknown.tabs);

    await expectGolden(probe.results, 'work-spaces-remove-layout');
  });
});
