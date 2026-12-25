import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { ALL_CODING_TASKS } from './outcome-coding-tasks-repository.js';
import { materializeTask, runContainerVerifier } from './outcome-coding-verify.js';

/**
 * Opt-in: runs the exact broken and solved controls through the locked-down verifier container.
 * Set EVAL_DOCKER=1 with a local Docker daemon and an image that has Node already pulled
 * (EVAL_DOCKER_IMAGE, default node:22). EVAL_DOCKER_TMP names a host directory the daemon can
 * mount. It has no default: only whoever runs the daemon knows which directories it shares.
 */
const enabled = process.env.EVAL_DOCKER === '1';
const image = process.env.EVAL_DOCKER_IMAGE ?? 'node:22';
const base = process.env.EVAL_DOCKER_TMP;

test(
  'controls in the verifier container: broken fails, solved passes, for every task',
  { skip: enabled ? false : 'set EVAL_DOCKER=1 and EVAL_DOCKER_TMP to run', timeout: 300_000 },
  async () => {
    assert.ok(base, 'set EVAL_DOCKER_TMP to a writable directory the Docker daemon can mount');
    for (const definition of ALL_CODING_TASKS) {
      for (const kind of ['broken', 'solved'] as const) {
        const root = mkdtempSync(join(base, '.coding-docker-'));
        try {
          chmodSync(root, 0o755);
          materializeTask(definition, root, kind);
          const observation = await runContainerVerifier(definition, root, { image });
          assert.equal(observation.timedOut, false, `${definition.id} ${kind} timed out`);
          if (kind === 'solved') {
            assert.equal(observation.exitCode, 0, `${definition.id} solved must pass`);
          } else {
            assert.notEqual(observation.exitCode, 0, `${definition.id} broken must fail`);
            assert.notEqual(observation.exitCode, null, `${definition.id} broken must exit`);
          }
          assert.equal(observation.protectedFilesUnchanged, true);
          assert.equal(observation.noUnexpectedFiles, true);
          assert.equal(observation.noEscapes, true);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    }
  },
);
