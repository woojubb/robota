import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import { forbiddenTexts } from './outcome-coding-image.js';
import { planScriptedTrial } from './outcome-coding-scripts.js';
import { HEADROOM_CODING_TASKS, KNOWN_CODING_TASKS } from './outcome-coding-tasks-headroom.js';
import { ALL_CODING_TASKS } from './outcome-coding-tasks-repository.js';
import { serializeCodingTasks } from './outcome-coding-tasks.js';
import { requireFrozenTask, runTrustedControl, VERIFIER_MOUNT } from './outcome-coding-verify.js';

/**
 * Digest of the canonical serialization of the headroom tasks. The earlier tasks keep their own
 * digests; change this one only on purpose, together with the task data.
 */
const FROZEN_HEADROOM_TASKS_DIGEST =
  '39da829c3c8a89624465024a98cc73326052f9ddb09a29111444554e1487a053';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

test('the headroom tasks match their frozen digest and leave the earlier tasks alone', () => {
  assert.equal(digest(serializeCodingTasks(HEADROOM_CODING_TASKS)), FROZEN_HEADROOM_TASKS_DIGEST);
  assert.deepEqual(
    KNOWN_CODING_TASKS.map((task) => task.id),
    [...ALL_CODING_TASKS, ...HEADROOM_CODING_TASKS].map((task) => task.id),
  );
  assert.equal(new Set(KNOWN_CODING_TASKS.map((task) => task.id)).size, KNOWN_CODING_TASKS.length);
});

test('headroom tasks keep their order, ids, allowed and protected files', () => {
  assert.deepEqual(
    HEADROOM_CODING_TASKS.map((task) => [task.id, task.allowed, task.protectedFiles]),
    [
      ['expression', ['src/expr.mjs'], []],
      ['csv', ['src/csv.mjs'], []],
      ['semver', ['src/semver.mjs'], []],
      ['ttl-cache', ['src/cache.mjs'], []],
      [
        'reconcile',
        ['src/amount.mjs', 'src/date.mjs', 'src/match.mjs'],
        ['src/report.mjs', 'tests/report.test.mjs'],
      ],
      ['wrap', ['src/wrap.mjs'], []],
      ['json-pointer', ['src/pointer.mjs'], []],
      ['glob', ['src/glob.mjs'], []],
      ['url-resolve', ['src/url.mjs'], []],
      ['cron-next', ['src/cron.mjs'], []],
      ['json-patch', ['src/patch.mjs'], []],
    ],
  );
});

test('the headroom tasks cannot be changed at runtime', () => {
  const mutable = HEADROOM_CODING_TASKS as unknown as Array<Record<string, any>>;
  const first = mutable[0];
  assert.ok(first);
  assert.throws(() => mutable.push({}), TypeError);
  assert.throws(() => (first.prompt = 'other'), TypeError);
  assert.throws(() => (first.files['extra'] = 'x'), TypeError);
  assert.throws(() => (first.solved['src/expr.mjs'] = 'x'), TypeError);
  assert.ok(Object.isFrozen(KNOWN_CODING_TASKS));
});

test('trusted controls: every headroom task fails broken and passes solved', () => {
  for (const task of HEADROOM_CODING_TASKS) {
    const broken = runTrustedControl(task, 'broken');
    const solved = runTrustedControl(task, 'solved');
    assert.notEqual(broken.exitCode, 0, `${task.id} broken control must fail`);
    assert.equal(solved.exitCode, 0, `${task.id} solved control must pass`);
    for (const observation of [broken, solved]) {
      assert.equal(observation.protectedFilesUnchanged, true, task.id);
      assert.equal(observation.noUnexpectedFiles, true, task.id);
      assert.equal(observation.noEscapes, true, task.id);
      assert.equal(observation.timedOut, false, task.id);
    }
  }
});

test('a headroom task is run only as its frozen definition', () => {
  const task = HEADROOM_CODING_TASKS[0];
  assert.ok(task);
  assert.equal(requireFrozenTask({ ...task }), task);
  assert.throws(
    () => runTrustedControl({ ...task, verifier: 'process.exit(0)' }, 'broken'),
    /not the frozen definition/,
  );
});

test('every verifier reads the tree only at the mount, and every prompt names where to start', () => {
  for (const task of HEADROOM_CODING_TASKS) {
    const paths = [...task.verifier.matchAll(/from '([^']+)'/g)]
      .map((match) => match[1] as string)
      .filter((path) => !path.startsWith('node:'));
    assert.ok(paths.length > 0, task.id);
    for (const path of paths)
      assert.ok(path.startsWith(`${VERIFIER_MOUNT}/`), `${task.id}: ${path}`);
    // A one-file task names its file; the multi-fault task names the entry point the faults are traced from.
    const named = task.allowed.length === 1 ? (task.allowed[0] as string) : 'src/report.mjs';
    assert.ok(task.prompt.includes(named), `${task.id}: ${named}`);
  }
});

test('the image search covers every headroom solution and verifier, and a scripted solve exists', () => {
  const texts = forbiddenTexts(HEADROOM_CODING_TASKS);
  for (const task of HEADROOM_CODING_TASKS) {
    assert.ok(texts.includes(task.verifier), task.id);
    for (const content of Object.values(task.solved)) assert.ok(texts.includes(content), task.id);
    const plan = planScriptedTrial(task, 'solve', '/work/project');
    assert.ok(plan !== undefined && plan.steps.length > 0, task.id);
  }
});
