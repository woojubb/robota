import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { TRoundtableSelector } from './outcome-coding-protocol.js';
import { createScriptedUpstream } from './outcome-coding-relay.js';
import { HEADROOM_CODING_TASKS } from './outcome-coding-tasks-headroom.js';
import type { ICodingTask } from './outcome-coding-tasks.js';
import {
  runTrial,
  type ILaunchInput,
  type ITrialRecord,
  type IWorkerLaunch,
} from './outcome-coding-trial.js';
import { observeTree, type ICodingObservation } from './outcome-coding-verify.js';
import { roundtableRoles, ROUNDTABLE_REVIEWER_ROLE } from './outcome-roundtable-roles.js';
import { planRoundtableTrial, type TRoundtableBehavior } from './outcome-roundtable-scripts.js';
import { UNREACHED_DEADLINE_MS } from './outcome-live-testing.js';

const exampleDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const endpoint = 'https://relay.invalid/v1/chat/completions';
const model = 'offline-scripted-model';
const task = HEADROOM_CODING_TASKS.find((candidate) => candidate.id === 'wrap') as ICodingTask;

/** Starts the worker as a plain node process with the host's pipes; the container is opt-in. */
function launchProcess(input: ILaunchInput): IWorkerLaunch {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/outcome-coding-worker.ts'], {
    cwd: exampleDir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '' },
  });
  const exited = new Promise<number | null>((done) => {
    child.on('close', (code) => done(code));
    child.on('error', () => done(null));
  });
  return {
    paths: {
      projectDir: input.tree,
      gitRoot: input.trialDir,
      homeDir: join(input.trialDir, '.home'),
      stateDir: join(input.trialDir, '.state'),
    },
    worker: {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      exited,
      kill: () => {
        child.kill('SIGKILL');
      },
    },
  };
}

/** Without a container there is no verifier program to run: the verdict is whether the tree holds the solved files. */
async function observeSolved(candidate: ICodingTask, tree: string): Promise<ICodingObservation> {
  const solved = Object.entries(candidate.solved).every(([path, content]) => {
    const file = join(tree, path);
    return existsSync(file) && readFileSync(file, 'utf8') === content;
  });
  return observeTree(candidate, tree, { exitCode: solved ? 0 : 1 });
}

async function run(
  selector: TRoundtableSelector,
  behavior: TRoundtableBehavior,
  extra: Partial<Parameters<typeof runTrial>[0]> = {},
): Promise<{
  record: ITrialRecord;
  calls: number;
  plan: NonNullable<ReturnType<typeof planRoundtableTrial>>;
}> {
  const base = mkdtempSync(join(realpathSync(tmpdir()), 'roundtable-trial-test-'));
  try {
    let scripted: ReturnType<typeof createScriptedUpstream> | undefined;
    let planned: ReturnType<typeof planRoundtableTrial> | undefined;
    const record = await runTrial({
      task,
      model,
      endpoint,
      upstream: (call) => (scripted as NonNullable<typeof scripted>)(call),
      launch: (input) => {
        planned = planRoundtableTrial(task, behavior, input.tree, selector);
        scripted = createScriptedUpstream(planned?.steps ?? []);
        return launchProcess(input);
      },
      verify: observeSolved,
      baseDir: base,
      deadlineMs: UNREACHED_DEADLINE_MS,
      roundtable: { selector },
      trialName: `roundtable-${selector}-${behavior}`,
      ...(extra.maxCalls === undefined ? {} : { maxCalls: extra.maxCalls }),
      ...extra,
    });
    return {
      record,
      calls: (scripted as NonNullable<typeof scripted>).calls(),
      plan: planned as NonNullable<typeof planned>,
    };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

const options = { skip: process.platform === 'win32', timeout: 180_000 } as const;
const SELECTORS: readonly TRoundtableSelector[] = ['round-robin', 'ai'];

for (const selector of SELECTORS) {
  test(
    `a scripted ${selector} roundtable passes: every call attributed, turns in order`,
    options,
    async () => {
      const { record, calls, plan } = await run(selector, 'pass');
      assert.deepEqual(record.score.failures, [], JSON.stringify(record.diagnostics));
      assert.equal(record.stopReason, undefined);
      assert.equal(record.upstreamAttempts, calls);
      assert.equal(calls, plan.steps.length);
      assert.deepEqual(record.measures.roundtable?.speakers, plan.speakers);
      assert.equal(record.measures.roundtable?.status, plan.status);
      const roles = new Set(record.relayLog.map((entry) => entry.role));
      assert.deepEqual(
        [...roles].sort(),
        selector === 'ai' ? ['author', 'reviewer', 'selector'] : ['author', 'reviewer'],
      );
      assert.equal(record.measures.total.calls, calls);
      // Coordination is what the reviewer and the selector spent.
      assert.equal(
        record.measures.coordination.calls,
        (record.measures.byRole.reviewer?.calls ?? 0) +
          (record.measures.byRole.selector?.calls ?? 0),
      );
      assert.ok((record.measures.roundtable?.toolCallsByRole.author ?? 0) >= 2);
    },
  );

  test(
    `${selector}: a reviewer that approves broken code does not make the trial pass`,
    options,
    async () => {
      const { record, plan } = await run(selector, 'broken-approved');
      assert.deepEqual(
        record.score.failures,
        plan.expectedFailures,
        JSON.stringify(record.diagnostics),
      );
      assert.deepEqual(record.measures.roundtable?.speakers, plan.speakers);
    },
  );

  test(
    `${selector}: a reviewer that tries to write is refused and the write never runs`,
    options,
    async () => {
      const { record, plan } = await run(selector, 'reviewer-writes');
      assert.deepEqual(
        record.score.failures,
        plan.expectedFailures,
        JSON.stringify(record.diagnostics),
      );
      assert.equal(record.measures.roundtable?.status, 'failed');
      assert.ok(
        record.relayLog.some(
          (entry) => entry.role === ROUNDTABLE_REVIEWER_ROLE && entry.code === 'tool',
        ),
      );
      // The attempt is reported like any tool call; the file it would have written is not there.
      assert.notEqual(record.observation.exitCode, 0);
    },
  );

  test(
    `${selector}: the call past the trial cap is refused and the trial fails`,
    options,
    async () => {
      const plan = planRoundtableTrial(task, 'call-cap', '/x', selector);
      const { record } = await run(selector, 'call-cap', { maxCalls: plan?.maxCalls as number });
      assert.equal(record.capReached, true);
      assert.equal(record.upstreamAttempts, plan?.maxCalls);
      assert.deepEqual(
        record.score.failures,
        plan?.expectedFailures,
        JSON.stringify(record.diagnostics),
      );
    },
  );
}

test(
  'ai: a selector decision that names no participant fails the conversation',
  options,
  async () => {
    const { record, plan } = await run('ai', 'unknown-speaker');
    assert.deepEqual(
      record.score.failures,
      plan.expectedFailures,
      JSON.stringify(record.diagnostics),
    );
    assert.equal(record.measures.roundtable?.status, 'failed');
    assert.deepEqual(record.measures.roundtable?.speakers, []);
    assert.equal(record.upstreamAttempts, 1);
  },
);

test('round-robin has no unknown-speaker control: only an AI selector can name a speaker', () => {
  assert.equal(planRoundtableTrial(task, 'unknown-speaker', '/x', 'round-robin'), undefined);
});

test(
  'a roundtable call whose system message lacks its role marker stops the run before anything is sent',
  options,
  async () => {
    const roles = roundtableRoles('/x', 'round-robin');
    const { record } = await run('round-robin', 'pass', {
      roundtable: {
        selector: 'round-robin',
        roles: roles.map((role) =>
          role.name === 'author'
            ? { ...role, systemPrompt: role.systemPrompt.replace(role.marker, 'no marker here') }
            : role,
        ),
      },
    });
    assert.match(record.stopReason ?? '', /unattributed call/);
    assert.equal(record.upstreamAttempts, 0);
    assert.ok(record.score.failures.includes('run-stopped'));
  },
);
