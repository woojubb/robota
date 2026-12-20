import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'vitest';
import YAML from 'yaml';
import {
  activeDeployment,
  affectedComponents,
  plan,
  previousDeliverySucceeded,
  previousRun,
} from '../delivery-plan.mjs';

const all = { platform: true, desk: true, assistant: true };
const none = { platform: false, desk: false, assistant: false };
const services = ['desk-staging', 'desk-production', 'assistant-staging', 'assistant-production'];

function manifests(assistantDependency = true) {
  const entries = [
    ['robota-agent-server', 'apps/agent-server', { '@test/core': 'workspace:*' }],
    ['robota-agent-desk', 'apps/agent-desk', { '@test/core': 'workspace:*' }],
    [
      'robota-assistant',
      'apps/assistant',
      assistantDependency ? { '@test/wiki': 'workspace:*' } : {},
    ],
    ['@test/core', 'packages/core', {}],
    ['@test/wiki', 'packages/wiki', {}],
    ['@test/cli', 'packages/cli', {}],
  ];
  return new Map(
    entries.map(([name, dir, dependencies]) => [
      name,
      { path: dir, manifest: { name, dependencies } },
    ]),
  );
}

function successfulJobs(deployed = services) {
  return [
    { name: 'staging', conclusion: 'success' },
    { name: 'production', conclusion: 'success' },
    { name: 'no-deployment', conclusion: deployed.length ? 'skipped' : 'success' },
    ...services.map((name) => ({
      name,
      conclusion: deployed.includes(name) ? 'success' : 'skipped',
    })),
  ];
}

const prior = {
  event: 'push',
  head_branch: 'main',
  status: 'completed',
  conclusion: 'success',
  run_attempt: 1,
};

const workflowJobs = YAML.parse(
  readFileSync(new URL('../../../.github/workflows/platform-deliver.yml', import.meta.url), 'utf8'),
).jobs;

test('a rollback checkout without the planner still deploys the selected commit', () => {
  for (const name of ['staging', 'production']) {
    const job = workflowJobs[name];
    const fullStep = job.steps.find((step) => step.id === 'full');
    const planStep = job.steps.find((step) => step.id === 'plan');
    const deliverStep = job.steps.find((step) => step.run?.includes('robota-agent-server deliver'));
    assert.deepEqual(job.permissions, { contents: 'read', actions: 'read' });
    assert.match(fullStep.if, /github\.event_name != 'push'/);
    assert.match(fullStep.run, /platform=true/);
    assert.match(planStep.if, /github\.event_name == 'push'/);
    assert.equal(planStep.env.GITHUB_TOKEN, '${{ github.token }}');
    assert.match(job.outputs.platform, /steps\.full\.outputs\.platform/);
    assert.match(deliverStep.if, /steps\.full\.outputs\.platform/);
  }
});

function simulateJobs(
  stagingSelection,
  productionSelection = stagingSelection,
  event = 'push',
  assistantDelivery = true,
  failures = [],
) {
  const results = {};
  const remaining = new Set(Object.keys(workflowJobs));
  while (remaining.size) {
    let progressed = false;
    for (const name of remaining) {
      const job = workflowJobs[name];
      const deps = typeof job.needs === 'string' ? [job.needs] : (job.needs ?? []);
      if (!deps.every((dep) => results[dep])) continue;
      const needs = Object.fromEntries(deps.map((dep) => [dep, results[dep]]));
      const expression = job.if
        ?.trim()
        .replace(/^\$\{\{\s*/, '')
        .replace(/\s*\}\}$/, '')
        .replace(/needs\.([a-z]+(?:-[a-z]+)+)/g, 'needs["$1"]');
      const enabled = expression
        ? vm.runInNewContext(expression, {
            needs,
            github: { event_name: event },
            inputs: { commit: event === 'workflow_dispatch' ? 'previous-commit' : '' },
            cancelled: () => false,
          })
        : deps.every((dep) => results[dep].result === 'success');
      const selection = name === 'staging' ? stagingSelection : productionSelection;
      results[name] = {
        result: enabled ? (failures.includes(name) ? 'failure' : 'success') : 'skipped',
        outputs:
          name === 'staging' || name === 'production'
            ? {
                ...Object.fromEntries(
                  Object.entries(selection).map(([key, value]) => [key, String(value)]),
                ),
                none: String(!selection.platform && !selection.desk && !selection.assistant),
                ...(name === 'staging' ? { assistant_delivery: String(assistantDelivery) } : {}),
              }
            : {},
      };
      remaining.delete(name);
      progressed = true;
    }
    if (!progressed) throw new Error('Delivery jobs contain a dependency cycle');
  }
  return Object.fromEntries(Object.entries(results).map(([name, value]) => [name, value.result]));
}

test('workflow job gates preserve selective and rollback deployments', () => {
  assert.deepEqual(simulateJobs(none), {
    'no-deployment': 'success',
    staging: 'success',
    production: 'success',
    'desk-staging': 'skipped',
    'desk-production': 'skipped',
    'assistant-staging': 'skipped',
    'assistant-production': 'skipped',
  });
  const deskOnly = simulateJobs({ platform: false, desk: true, assistant: false });
  assert.equal(deskOnly['desk-staging'], 'success');
  assert.equal(deskOnly['desk-production'], 'success');
  assert.equal(deskOnly.staging, 'success');
  assert.equal(deskOnly['assistant-production'], 'skipped');
  const assistantOnly = simulateJobs({ platform: false, desk: false, assistant: true });
  assert.equal(assistantOnly['assistant-staging'], 'success');
  assert.equal(assistantOnly['assistant-production'], 'success');
  assert.equal(assistantOnly.production, 'success');
  assert.equal(assistantOnly['desk-production'], 'skipped');
  const bothServices = simulateJobs({ platform: false, desk: true, assistant: true });
  assert.equal(bothServices['assistant-production'], 'success');
  assert.equal(bothServices['desk-production'], 'success');
  assert.equal(Object.values(simulateJobs(all)).filter((value) => value === 'success').length, 6);
  const productionOnly = simulateJobs(none, { platform: false, desk: false, assistant: true });
  assert.equal(productionOnly['assistant-staging'], 'skipped');
  assert.equal(productionOnly['assistant-production'], 'success');
  const oldRollback = simulateJobs(all, all, 'workflow_dispatch', false);
  assert.equal(oldRollback.production, 'success');
  assert.equal(oldRollback['assistant-production'], 'skipped');
  assert.equal(oldRollback['desk-production'], 'success');
  const failedStaging = simulateJobs(all, all, 'push', true, ['assistant-staging']);
  assert.equal(failedStaging.production, 'skipped');
  assert.equal(failedStaging['desk-production'], 'skipped');
});

test('component changes include both old and new workspace dependency closures', () => {
  const old = manifests(false);
  const next = manifests(true);
  assert.deepEqual(affectedComponents(old, next, ['apps/agent-server/src/worker.ts']), all);
  assert.deepEqual(affectedComponents(old, next, ['apps/agent-desk/src/worker.ts']), {
    platform: false,
    desk: true,
    assistant: false,
  });
  assert.deepEqual(affectedComponents(old, next, ['packages/wiki/src/index.ts']), {
    platform: false,
    desk: false,
    assistant: true,
  });
  assert.deepEqual(affectedComponents(next, old, ['packages/wiki/src/index.ts']), {
    platform: false,
    desk: false,
    assistant: true,
  });
  assert.deepEqual(affectedComponents(old, next, ['packages/cli/src/index.ts']), none);
  assert.deepEqual(affectedComponents(old, next, ['packages/core/src/index.ts']), all);
  assert.deepEqual(affectedComponents(old, next, ['pnpm-lock.yaml']), all);
  assert.deepEqual(affectedComponents(old, next, ['scripts/new-helper.mjs']), all);
  assert.deepEqual(affectedComponents(old, next, ['README.md']), none);
});

test('unresolved workspace dependencies cannot be treated as unrelated', () => {
  const graph = manifests();
  graph.get('robota-assistant').manifest.dependencies = { '@test/missing': 'workspace:*' };
  assert.throws(
    () => affectedComponents(graph, graph, ['packages/cli/src/index.ts']),
    /Unresolved workspace dependency/,
  );
});

test('the previous successful run must account for every deployment job', () => {
  assert.equal(previousDeliverySucceeded(prior, successfulJobs(), true), true);
  assert.equal(previousDeliverySucceeded(prior, successfulJobs([]), true), true);
  assert.equal(
    previousDeliverySucceeded(prior, successfulJobs(['desk-staging', 'desk-production']), true),
    true,
  );
  assert.equal(
    previousDeliverySucceeded({ ...prior, conclusion: 'failure' }, successfulJobs(), true),
    false,
  );
  assert.equal(
    previousDeliverySucceeded({ ...prior, event: 'workflow_dispatch' }, successfulJobs(), true),
    false,
  );
  assert.equal(
    previousDeliverySucceeded({ ...prior, run_attempt: 2 }, successfulJobs(), true),
    false,
  );
  assert.equal(previousDeliverySucceeded(prior, successfulJobs(), false), false);
  assert.equal(
    previousDeliverySucceeded(
      prior,
      successfulJobs().filter((job) => job.name !== 'production'),
      true,
    ),
    false,
  );
  assert.equal(
    previousDeliverySucceeded(
      prior,
      successfulJobs().map((job) =>
        job.name === 'desk-production' ? { ...job, conclusion: 'failure' } : job,
      ),
      true,
    ),
    false,
  );
  assert.equal(
    previousDeliverySucceeded(
      prior,
      successfulJobs().filter((job) => job.name !== 'no-deployment'),
      true,
    ),
    false,
  );
});

test('the immediately previous run is required even when an older run was rerun', async () => {
  const originalFetch = globalThis.fetch;
  const urls = [];
  let runs = [
    { id: 4, run_number: 4, status: 'in_progress', updated_at: '2026-12-20T00:05:00Z' },
    { id: 3, run_number: 3, status: 'completed', updated_at: '2026-12-20T00:03:00Z' },
    {
      id: 2,
      run_number: 2,
      status: 'completed',
      event: 'workflow_dispatch',
      head_branch: 'develop',
      updated_at: '2026-12-20T00:02:00Z',
    },
    {
      id: 1,
      run_number: 1,
      status: 'completed',
      run_attempt: 2,
      updated_at: '2026-12-20T00:04:00Z',
    },
  ];
  globalThis.fetch = async (url, options) => {
    urls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer placeholder');
    return {
      ok: true,
      json: async () =>
        !url.includes('/jobs?')
          ? { total_count: runs.length, workflow_runs: runs }
          : { total_count: successfulJobs().length, jobs: successfulJobs() },
    };
  };
  try {
    const env = { GITHUB_TOKEN: 'placeholder' };
    await assert.rejects(previousRun('woojubb/robota', 4, 4, env), /later attempt/);
    runs[3].updated_at = '2026-12-20T00:01:00Z';
    const result = await previousRun('woojubb/robota', 4, 4, env);
    assert.equal(result.run.id, 3);
    assert.equal(urls.length, 3);
    assert.equal(urls[0].includes('branch='), false);
    assert.equal(urls[0].includes('status='), false);
    runs = runs.filter((run) => run.id !== 3);
    await assert.rejects(previousRun('woojubb/robota', 4, 4, env), /previous delivery/);
    await assert.rejects(previousRun('woojubb/robota', 4, 4, {}), /Missing Actions token/);
    globalThis.fetch = async () => ({ ok: false, status: 403 });
    await assert.rejects(previousRun('woojubb/robota', 4, 4, env), (error) => {
      assert.match(error.message, /Actions API unavailable/);
      assert.equal(error.status, 403);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('only one fully active Worker version with a stamped commit is trusted', async () => {
  const originalFetch = globalThis.fetch;
  const commit = 'a'.repeat(40);
  const deployment = {
    created_on: '2026-12-20T00:01:00Z',
    annotations: { 'workers/message': 'commit ' + commit },
    versions: [{ percentage: 100, version_id: 'af948eb0-3077-4bee-b92c-61a7f6173aa3' }],
  };
  const urls = [];
  globalThis.fetch = async (url, options) => {
    urls.push(url);
    assert.equal(options.headers.Authorization, 'Bearer placeholder');
    return {
      ok: true,
      json: async () => ({
        success: true,
        result: { deployments: [deployment] },
      }),
    };
  };
  try {
    const env = { CLOUDFLARE_ACCOUNT_ID: 'a'.repeat(32), CLOUDFLARE_API_TOKEN: 'placeholder' };
    assert.deepEqual(await activeDeployment('platform', 'staging', env), {
      commit,
      created: Date.parse(deployment.created_on),
    });
    assert.match(urls[0], /robota-agent-server-staging\/deployments/);
    deployment.versions[0].percentage = 50;
    await assert.rejects(
      activeDeployment('platform', 'production', env),
      /Ambiguous active deployment/,
    );
    deployment.versions[0].percentage = 100;
    deployment.versions[0].version_id = 'invalid';
    await assert.rejects(
      activeDeployment('assistant', 'production', env),
      /Ambiguous active deployment/,
    );
    deployment.versions[0].version_id = 'af948eb0-3077-4bee-b92c-61a7f6173aa3';
    delete deployment.annotations['workers/message'];
    await assert.rejects(
      activeDeployment('assistant', 'production', env),
      /Ambiguous active deployment/,
    );
    globalThis.fetch = async () => ({ ok: false, status: 403 });
    await assert.rejects(activeDeployment('assistant', 'production', env), (error) => {
      assert.match(error.message, /Deployment metadata unavailable/);
      assert.equal(error.status, 403);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'delivery-plan-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture');
  git(root, 'config', 'user.email', 'fixture@example.test');
  const write = (file, value) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, value);
  };
  for (const entry of manifests().values()) {
    write(entry.path + '/package.json', JSON.stringify(entry.manifest));
  }
  write('.github/workflows/platform-deliver.yml', 'name: Delivery\n');
  write('packages/cli/src/index.ts', 'export const cli = 1;\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Initial delivery');
  return {
    root,
    write,
    head: () => git(root, 'rev-parse', 'HEAD'),
    commit: (message) => {
      git(root, 'add', '.');
      git(root, 'commit', '-qm', message);
    },
  };
}

test('live commits determine skips, and an older rollback after a successful run forces delivery', async () => {
  const setup = fixture();
  const originalCwd = process.cwd();
  try {
    process.chdir(setup.root);
    const baseline = setup.head();
    setup.write('packages/cli/src/index.ts', 'export const cli = 2;\n');
    setup.commit('Update CLI');
    const head = setup.head();
    const env = {
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_SHA: head,
      GITHUB_RUN_NUMBER: '42',
      GITHUB_RUN_ID: '4242',
      GITHUB_REPOSITORY: 'woojubb/robota',
      DELIVERY_ENV: 'staging',
    };
    const successful = (previousHead) => ({
      run: { ...prior, head_sha: previousHead, updated_at: '2026-12-20T00:02:00Z' },
      jobs: successfulJobs(),
    });
    const readPrevious = async () => successful(baseline);
    const live = async () => ({ commit: baseline, created: Date.parse('2026-12-20T00:01:00Z') });
    assert.deepEqual(await plan(env, readPrevious, live), {
      ...none,
      reason: 'verified live staging changes',
    });
    const warnings = [];
    const originalWarn = console.warn;
    try {
      console.warn = (message) => warnings.push(message);
      assert.deepEqual(
        await plan(
          env,
          async () => {
            const error = new Error('secret-bearing upstream detail');
            error.status = 403;
            throw error;
          },
          live,
        ),
        {
          ...all,
          reason: 'prior delivery or live changes could not be verified',
        },
      );
    } finally {
      console.warn = originalWarn;
    }
    assert.deepEqual(warnings, [
      'Delivery verification failed at Actions history (HTTP 403); full delivery selected',
    ]);
    assert.deepEqual(await plan({ ...env, GITHUB_RUN_ATTEMPT: '2' }), {
      ...all,
      reason: 'dispatch or retry',
    });
    assert.deepEqual(await plan({ ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' }), {
      ...all,
      reason: 'dispatch or retry',
    });
    setup.write('scripts/unknown.mjs', 'export {};\n');
    setup.commit('Change shared script');
    assert.deepEqual(await plan({ ...env, GITHUB_SHA: setup.head() }, readPrevious, live), {
      ...all,
      reason: 'verified live staging changes',
    });
    const previousHead = setup.head();
    setup.write('apps/assistant/src/index.ts', 'export const answer = 1;\n');
    setup.commit('Update assistant');
    const currentHead = setup.head();
    const readLatest = async () => successful(previousHead);
    const rolledBack = async (name) => ({
      commit: previousHead,
      created: Date.parse(name === 'platform' ? '2026-12-20T00:03:00Z' : '2026-12-20T00:01:00Z'),
    });
    assert.deepEqual(await plan({ ...env, GITHUB_SHA: currentHead }, readLatest, rolledBack), {
      ...all,
      reason: 'prior delivery or live changes could not be verified',
    });
    const intact = async () => ({
      commit: previousHead,
      created: Date.parse('2026-12-20T00:01:00Z'),
    });
    assert.deepEqual(await plan({ ...env, GITHUB_SHA: currentHead }, readLatest, intact), {
      platform: false,
      desk: false,
      assistant: true,
      reason: 'verified live staging changes',
    });
    assert.deepEqual(
      await plan({ ...env, GITHUB_SHA: currentHead }, readLatest, async () => {
        throw new Error('Cloudflare API refused');
      }),
      {
        ...all,
        reason: 'prior delivery or live changes could not be verified',
      },
    );
    git(setup.root, 'checkout', '--detach', head);
    assert.deepEqual(
      await plan(
        env,
        async () => ({
          run: { ...prior, head_sha: currentHead, updated_at: '2026-12-20T00:02:00Z' },
          jobs: successfulJobs(),
        }),
        live,
      ),
      { ...all, reason: 'prior delivery or live changes could not be verified' },
    );
    assert.deepEqual(
      await plan(
        env,
        async () => ({
          run: { ...prior, head_sha: 'f'.repeat(40), updated_at: '2026-12-20T00:02:00Z' },
          jobs: successfulJobs(),
        }),
        live,
      ),
      { ...all, reason: 'prior delivery or live changes could not be verified' },
    );
  } finally {
    process.chdir(originalCwd);
    rmSync(setup.root, { recursive: true, force: true });
  }
});
