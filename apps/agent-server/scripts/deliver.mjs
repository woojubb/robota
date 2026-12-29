#!/usr/bin/env node
// Delivers the checked-out commit to one environment of the hosted server, staging or production (staging
// first), and has an agent run through it answer with a tool. Each deployment carries the commit in its message, so the
// commit live before is known and is what to deliver again to undo. A change of the command protocol
// between the live commit and this one stops the delivery, because executors still running the old
// protocol could not settle the runs they hold; such a change needs a quiesced deploy (docs/README.md).
//
// Needs: a clean checkout, the owner's wrangler login or CLOUDFLARE_API_TOKEN, a Docker engine that builds
// linux/amd64 images (DOCKER_CONTEXT), and a key of the environment's delivery project in DELIVERY_KEY:
// the run is that project's, so a delivery holds no operating power.
//
//   node apps/agent-server/scripts/deliver.mjs --env=staging|production [--protocol-change] [--live=<sha>]
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkDelivered } from './run-check.mjs';
import { readDeliveryUsage, waitForDeliveryLimit } from './delivery-project.mjs';
import {
  capacityMeasurements,
  deliveredVersion,
  executorApplication,
  readExecutorAttestation,
  waitForExecutorRollout,
} from './executor-rollout.mjs';
import { canDeliverStorage } from './storage-schema.mjs';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = {
  staging: { flags: ['--env', 'staging'], api: 'https://staging-api.robota.io' },
  production: { flags: [], api: 'https://api.robota.io' },
};
const PROTOCOL_FILE = 'packages/agent-platform/src/contracts/internal.ts';
const STORAGE_FILE = 'packages/agent-platform/src/adapters/storage/sqlite.ts';

const git = (...args) => execFileSync('git', args, { cwd: app, encoding: 'utf8' }).trim();
/** Runs the wrangler version production is deployed with; `capture` returns its output instead of showing it. */
const wrangler = (args, capture = false) =>
  execFileSync('npx', ['--yes', 'wrangler@4.171.0', ...args], {
    cwd: app,
    encoding: 'utf8',
    ...(capture ? { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 } : {}),
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  });
const listed = (args) => JSON.parse(wrangler(args, true));

function sourceAt(commit, file) {
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
  } catch {
    throw new Error(
      `${commit} is not in this checkout's history; check the live commit and state it with --live=<sha>`,
    );
  }
  return git('show', `${commit}:${file}`);
}
const protocolAt = (commit) =>
  /COMMAND_PROTOCOL_VERSION = (\d+)/.exec(sourceAt(commit, PROTOCOL_FILE))?.[1];

/** The commit the environment runs: the newest deployment naming one (a secret change names none). */
function liveCommit(target) {
  const deployments = listed(['deployments', 'list', '--json', ...target.flags]);
  for (const deployment of deployments.reverse()) {
    const message = deployment.annotations?.['workers/message'] ?? '';
    const commit = /^commit ([0-9a-f]{40})$/.exec(message)?.[1];
    if (commit) return commit;
  }
  return undefined;
}

const args = process.argv.slice(2);
const unknown = args.find(
  (arg) => !/^(--env=(staging|production)|--protocol-change|--live=[0-9a-f]{40})$/.test(arg),
);
if (unknown) throw new Error(`Unknown option ${unknown}`);
if (new Set(args.map((arg) => arg.split('=')[0])).size !== args.length)
  throw new Error('Give each option once');
const name = /^--env=(staging|production)$/.exec(
  args.find((arg) => arg.startsWith('--env=')) ?? '',
)?.[1];
if (!name) throw new Error('Name the environment: --env=staging or --env=production');
const target = { name, ...TARGETS[name] };
const key = process.env.DELIVERY_KEY?.trim();
if (!key) throw new Error(`Set DELIVERY_KEY to a key of the ${name} delivery project`);
if (git('status', '--porcelain') !== '') throw new Error('Deliver from a clean checkout');
const commit = git('rev-parse', 'HEAD');
// The next delivery, possibly from CI's checkout, reads this commit's protocol version.
if (!/^\s*origin\//m.test(git('branch', '--remotes', '--contains', commit)))
  throw new Error('Deliver a commit origin has; push it first');
// Given after the quiesced steps in docs/README.md, which leave no run for an old executor to settle.
const quiesced = args.includes('--protocol-change');
// The live commit as the operator checked it, used instead of what the deployments name: none may name
// one (secret changes push it off the short list), or the one named may be missing from this checkout.
const live =
  /^--live=([0-9a-f]{40})$/.exec(args.find((arg) => arg.startsWith('--live=')) ?? '')?.[1] ??
  liveCommit(target);
console.log(`${name}: live ${live ?? 'unknown'}, delivering ${commit}`);
if (!live)
  throw new Error(
    `${name}: no deployment names the live commit; check it and rerun with --live=<sha>`,
  );
if (!canDeliverStorage(sourceAt(live, STORAGE_FILE), sourceAt(commit, STORAGE_FILE)))
  throw new Error(
    `${name}: the live storage schema is newer than this commit; an older binary cannot open it. Deliver a forward fix instead of rolling back (docs/README.md)`,
  );
if (!quiesced && protocolAt(live) !== protocolAt(commit))
  throw new Error(
    `${name}: the command protocol changed since ${live}; deliver it quiesced (docs/README.md)`,
  );
const deliveryBefore = await readDeliveryUsage(target.api, key);
const repairLimit = name === 'production' && deliveryBefore.dailyUnitLimit === 20_000;
const before = executorApplication(listed(['containers', 'list', '--json']), name);
const beforeAttestation = await readExecutorAttestation(target.api);
wrangler([
  'deploy',
  ...target.flags,
  '--var',
  `CAPACITY_CHECK_PROJECT:${deliveryBefore.projectId}`,
  ...(repairLimit ? ['--var', `DELIVERY_PROJECT_ID:${deliveryBefore.projectId}`] : []),
  '--message',
  `commit ${commit}`,
]);
const after = executorApplication(listed(['containers', 'list', '--json']), name);
const version = deliveredVersion(
  listed(['deployments', 'list', '--json', ...target.flags]),
  commit,
);
const changed = await waitForExecutorRollout({
  environment: name,
  before,
  after,
  beforeAttestation,
  version,
  attestation: () => readExecutorAttestation(target.api),
  instances: (id) => listed(['containers', 'instances', id, '--json']),
});
if (repairLimit) await waitForDeliveryLimit(target.api, key, deliveryBefore);
// Probe both named containers with the delivery key, without submitting paid work.
for (let attempt = 0; attempt < 3; attempt++) {
  const response = await fetch(target.api + '/readyz/capacity', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60000),
    headers: { authorization: `Bearer ${key}` },
  }).catch(() => undefined);
  if (response?.ok) {
    const evidence = capacityMeasurements(await response.json().catch(() => null), version);
    console.log(JSON.stringify(evidence));
    console.log(`${name}: both reserved executors answered their internal health checks`);
    break;
  }
  if (attempt === 2 || (response && response.status < 500 && response.status !== 429))
    throw new Error(
      `${name}: reserved executor health check failed (${response?.status ?? 'no response'})`,
    );
  await new Promise((resolve) => setTimeout(resolve, 5000));
}
const checked = await checkDelivered(name, target.api, key, { requireRun: changed });
console.log(`${name}: ${commit} delivered`);
// On a line of its own, where the workflow shows a warning as one.
console.log(checked);
