/**
 * A goal with requirements through a real session, a real repository and real commands: what the
 * agent says never ends it, and what the host verified is what stays on record.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openChildBeacon } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scriptedSession, type ScriptedSessionHarness } from '../../testing/index.js';
import { writeTextCommand } from '../../testing/shell-command-fixture.js';

import type { IChildBeacon, TScriptedTurn } from '@robota-sdk/agent-core/testing';

const TEST_TIMEOUT = 40_000;

let cwd: string;
let harness: ScriptedSessionHarness | undefined;
let beacon: IChildBeacon | undefined;

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'goal-verify-')));
  git('init', '--quiet');
  git('config', 'user.name', 'tester');
  git('config', 'user.email', 'tester@example.com');
  // Neither a signing user nor git's own background maintenance is part of what is tested.
  git('config', 'commit.gpgsign', 'false');
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  writeFileSync(join(cwd, '.gitignore'), '.agent/\n');
  // Fails, naming the reason, until answer.txt holds the right answer.
  writeFileSync(
    join(cwd, 'check.mjs'),
    `import { readFileSync } from 'node:fs';
let answer = '';
try { answer = readFileSync('answer.txt', 'utf8'); } catch {}
if (answer !== '42') { console.error('answer is ' + JSON.stringify(answer)); process.exit(1); }
`,
  );
  git('add', '-A');
  git('commit', '--quiet', '-m', 'start');
});

afterEach(async () => {
  await harness?.dispose();
  harness = undefined;
  await beacon?.close();
  beacon = undefined;
  rmSync(cwd, { recursive: true, force: true });
});

const run = (command: string): TScriptedTurn => ({
  toolCalls: [{ name: 'Bash', args: { command } }],
});
const report = (status: 'satisfied' | 'continue', reason: string): TScriptedTurn[] => [
  { toolCalls: [{ name: 'report_goal_status', args: { status, reason } }] },
  { text: `reported ${status}` },
];
/** Makes `node slow.mjs` a check that says it runs and then stays until it is killed. */
async function slowCheck(): Promise<IChildBeacon> {
  beacon = await openChildBeacon();
  writeFileSync(join(cwd, 'slow.mjs'), beacon.program);
  return beacon;
}
const answer = (text: string): TScriptedTurn => run(writeTextCommand('{{cwd}}/answer.txt', text));

describe('a goal verified by the host', () => {
  it(
    'does not end on a false claim: the failure goes back, and the fixed work passes',
    async () => {
      harness = scriptedSession({
        cwd,
        persistence: true,
        turns: [
          answer('41'),
          ...report('satisfied', 'all checks pass'),
          answer('42'),
          ...report('satisfied', 'fixed'),
        ],
      });
      const goal = await harness.runGoal('answer', {
        requirements: { checks: ['node check.mjs'] },
      });

      expect(goal).toMatchObject({ status: 'satisfied', iterations: 2 });
      expect(goal.startedFrom?.commit).toBe(git('rev-parse', 'HEAD'));
      expect(goal.verification).toMatchObject({
        passed: true,
        source: { committed: false },
        checks: [{ command: 'node check.mjs', exitCode: 0 }],
      });
      const sent = harness.session.getSession().getHistory();
      const asked = sent.filter((message) => message.role === 'user');
      expect(asked.at(-1)?.content).toContain('answer is "41"');
      expect(harness.sessionRecord()?.goal).toEqual(goal);
    },
    TEST_TIMEOUT,
  );

  it(
    'with a commit required, verifies only committed work and names that commit',
    async () => {
      harness = scriptedSession({
        cwd,
        turns: [
          answer('42'),
          ...report('satisfied', 'done'),
          run('git add -A'),
          run('git commit --quiet -m answer'),
          ...report('satisfied', 'committed'),
        ],
      });
      const goal = await harness.runGoal('answer', {
        requirements: { checks: ['node check.mjs'], commit: true },
      });

      expect(goal).toMatchObject({ status: 'satisfied', iterations: 2 });
      expect(goal.verification?.source).toEqual({
        commit: git('rev-parse', 'HEAD'),
        tree: git('rev-parse', 'HEAD^{tree}'),
        committed: true,
        branch: git('branch', '--show-current'),
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'does not use git settings the agent changed, in this goal or the next one',
    async () => {
      const plant = [
        run('git config filter.x.clean "touch .git/RAN; cat"'),
        run('git config remote.origin.url /other'),
      ];
      harness = scriptedSession({
        cwd,
        turns: [
          ...plant,
          run(writeTextCommand('{{cwd}}/.gitattributes', '*.txt filter=x')),
          answer('42'),
          ...report('satisfied', 'done'),
          run('git config --unset filter.x.clean'),
          run('git config --unset remote.origin.url'),
          ...report('satisfied', 'put back'),
          ...plant,
          ...report('satisfied', 'a goal without requirements'),
        ],
      });
      const goal = await harness.runGoal('answer', {
        requirements: { checks: ['node check.mjs'] },
      });
      expect(goal).toMatchObject({ status: 'satisfied', iterations: 2 });
      const asked = harness.session.getSession().getHistory();
      expect(asked.filter(({ role }) => role === 'user').at(-1)?.content).toContain(
        'goal started: filter.x.clean, remote.origin.url. ',
      );
      await expect(
        harness.session.confirmGoalSettings(new AbortController().signal),
      ).resolves.toBeUndefined();

      await harness.runGoal('something else');
      await expect(
        harness.session.confirmGoalSettings(new AbortController().signal),
      ).rejects.toThrow(/remote\.origin\.url/);
      await expect(
        harness.session.setGoal('again', { requirements: { checks: ['node check.mjs'] } }),
      ).rejects.toThrow(/remote\.origin\.url/);
      expect(existsSync(join(cwd, '.git', 'RAN'))).toBe(false);
    },
    TEST_TIMEOUT,
  );

  it(
    'cancelling while a check runs stops the check and the goal',
    async () => {
      const checks = await slowCheck();
      harness = scriptedSession({ cwd, turns: [answer('42'), ...report('satisfied', 'done')] });
      const { session } = harness;
      const interrupted = harness.awaitEvent('interrupted');
      const stopped = harness.runGoal('answer', { requirements: { checks: ['node slow.mjs'] } });
      const check = await checks.next();
      session.cancelGoal();
      session.abort();
      expect(await stopped).toMatchObject({ status: 'stopped', stopReason: 'cancelled' });
      await check.gone;
      await interrupted;
      expect(session.isExecuting()).toBe(false);
      expect(session.getGoalState()?.verification).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    'aborting while a check runs interrupts the turn, keeps its reply, and leaves the goal unfinished',
    async () => {
      const checks = await slowCheck();
      harness = scriptedSession({ cwd, turns: [...report('satisfied', 'done')] });
      const { session } = harness;
      const errors: Error[] = [];
      session.on('error', (error) => errors.push(error));
      const interrupted = harness.awaitEvent('interrupted');
      await session.setGoal('answer', { requirements: { checks: ['node slow.mjs'] } });
      const check = await checks.next();
      session.abort();
      expect((await interrupted)[0].response).toBe('reported satisfied');
      await check.gone;
      expect(errors).toEqual([]);
      expect(session.getGoalState()?.status).toBe('active');
    },
    TEST_TIMEOUT,
  );

  it(
    'refuses to start a goal that commits its work on top of work it did not do',
    async () => {
      writeFileSync(join(cwd, 'notes.txt'), 'mine');
      harness = scriptedSession({ cwd, turns: [] });
      await expect(
        harness.session.setGoal('answer', { requirements: { checks: [], commit: true } }),
      ).rejects.toThrow(/clean checkout; not committed: notes\.txt/);
      expect(harness.session.getGoalState()).toBeNull();
    },
    TEST_TIMEOUT,
  );

  it.each([
    ['a plain goal', {}],
    ['a goal with checks', { requirements: { checks: ['git --version'] } }],
  ])(
    '%s in a resumed session takes the place of the unfinished one, whose turn never runs',
    async (_, options) => {
      harness = scriptedSession({ cwd, persistence: true, turns: [] });
      await expect(harness.runGoal('the old goal')).rejects.toThrow();
      const sessionId = harness.session.getSession().getSessionId();
      await harness.dispose();

      harness = scriptedSession({
        cwd,
        persistence: true,
        resumeSessionId: sessionId,
        turns: [answer('42'), ...report('satisfied', 'the new one')],
      });
      expect(harness.session.getGoalState()).toMatchObject({
        objective: 'the old goal',
        status: 'active',
      });
      const goal = await harness.runGoal('the new goal', options);
      expect(goal).toMatchObject({ objective: 'the new goal', status: 'satisfied', iterations: 1 });
      const asked = harness.history().filter((message) => message.role === 'user');
      expect(asked.map((message) => message.content)).toEqual([
        'Goal: the old goal (iteration 1 of 25)',
        'Goal: the new goal (iteration 1 of 25)',
      ]);
    },
    TEST_TIMEOUT,
  );

  it(
    'a resumed session knows how its goal ended, and does not show it as work in progress',
    async () => {
      harness = scriptedSession({ cwd, persistence: true, turns: [...report('satisfied', 'ok')] });
      const ended = await harness.runGoal('answer');
      const sessionId = harness.session.getSession().getSessionId();
      await harness.dispose();

      harness = scriptedSession({ cwd, persistence: true, resumeSessionId: sessionId, turns: [] });
      await harness.session.whenInitialized();
      expect(harness.session.getGoalState()).toEqual(ended);
      expect(harness.session.getStatusSnapshot().goal).toBeNull();
    },
    TEST_TIMEOUT,
  );
});
