/**
 * A goal with requirements through a real session, a real repository and real commands: what the
 * agent says never ends it, and what the host verified is what stays on record.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { scriptedSession, type ScriptedSessionHarness } from '../../testing/index.js';
import { writeTextCommand } from '../../testing/shell-command-fixture.js';

import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';

const TEST_TIMEOUT = 40_000;

let cwd: string;
let harness: ScriptedSessionHarness | undefined;

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'goal-verify-')));
  git('init', '--quiet');
  git('config', 'user.name', 'tester');
  git('config', 'user.email', 'tester@example.com');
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
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

const run = (command: string): TScriptedTurn => ({
  toolCalls: [{ name: 'Bash', args: { command } }],
});
const report = (status: 'satisfied' | 'continue', reason: string): TScriptedTurn[] => [
  { toolCalls: [{ name: 'report_goal_status', args: { status, reason } }] },
  { text: `reported ${status}` },
];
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
      });
    },
    TEST_TIMEOUT,
  );

  it(
    'cancelling while a check runs stops the check and the goal',
    async () => {
      writeFileSync(join(cwd, 'slow.mjs'), 'setTimeout(() => {}, 60_000);\n');
      harness = scriptedSession({ cwd, turns: [answer('42'), ...report('satisfied', 'done')] });
      const { session } = harness;
      const stopped = harness.runGoal('answer', { requirements: { checks: ['node slow.mjs'] } });
      await expect.poll(() => session.getGoalState()?.progress.length, { timeout: 10_000 }).toBe(1);
      const startedAt = Date.now();
      session.cancelGoal();
      session.abort();
      expect(await stopped).toMatchObject({ status: 'stopped', stopReason: 'cancelled' });
      await expect.poll(() => session.isExecuting(), { timeout: 10_000 }).toBe(false);
      expect(Date.now() - startedAt).toBeLessThan(20_000);
      expect(session.getGoalState()?.verification).toBeUndefined();
    },
    TEST_TIMEOUT,
  );

  it(
    'a new goal in a resumed session is not credited with the turn of the unfinished one',
    async () => {
      harness = scriptedSession({
        cwd,
        persistence: true,
        turns: [run('git status'), { error: new Error('the provider went away') } as never],
      });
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
      const goal = await harness.runGoal('the new goal');
      expect(goal).toMatchObject({ objective: 'the new goal', status: 'satisfied', iterations: 1 });
      const asked = harness.history().filter((message) => message.role === 'user');
      expect(asked.at(-1)?.content).toContain('Goal: the new goal');
    },
    TEST_TIMEOUT,
  );
});
