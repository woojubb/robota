#!/usr/bin/env node
// Delivers the checked-out commit to the hosted server: staging, a run through it, then production and a
// run through it. Each deployment carries the commit in its message, so the commit live before is known
// and is what to check out and deliver again to roll back. A change of the command protocol between the
// live commit and this one stops the delivery, because executors still running the old protocol could not
// settle the runs they hold; such a change needs a quiesced deploy (docs/README.md).
//
// Needs: a clean checkout, the owner's wrangler login or CLOUDFLARE_API_TOKEN, a Docker engine that builds
// linux/amd64 images (DOCKER_CONTEXT), and each environment's secrets file.
//
//   node apps/agent-server/scripts/deliver.mjs [--staging-only] [--protocol-change] [--live=<sha>]
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const secretsDir =
  process.env.ROBOTA_SERVER_SECRETS_DIR ?? join(homedir(), '.local/share/robota-agent-server');
const TARGETS = [
  {
    name: 'staging',
    flags: ['--env', 'staging'],
    api: 'https://staging-api.robota.io',
    secrets: 'cloudflare-staging-secrets.json',
  },
  {
    name: 'production',
    flags: [],
    api: 'https://api.robota.io',
    secrets: 'cloudflare-secrets.json',
  },
];
const PROTOCOL_FILE = 'packages/agent-platform/src/contracts/internal.ts';
const RUN_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;

const git = (...args) => execFileSync('git', args, { cwd: app, encoding: 'utf8' }).trim();
/** Runs the wrangler version production is deployed with; `capture` returns its output instead of showing it. */
const wrangler = (args, capture = false) =>
  execFileSync('npx', ['--yes', 'wrangler@4.171.0', ...args], {
    cwd: app,
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  });

function protocolAt(commit) {
  const source = git('show', `${commit}:${PROTOCOL_FILE}`);
  return /COMMAND_PROTOCOL_VERSION = (\d+)/.exec(source)?.[1];
}

/** The commit the environment runs: the newest deployment naming one (a secret change names none). */
function liveCommit(target) {
  const deployments = JSON.parse(
    wrangler(['deployments', 'list', '--json', ...target.flags], true),
  );
  for (const deployment of deployments.reverse()) {
    const message = deployment.annotations?.['workers/message'] ?? '';
    const commit = /^commit ([0-9a-f]{40})$/.exec(message)?.[1];
    if (commit) return commit;
  }
  return undefined;
}

/** Starts a model turn in the environment's smoke project as its operator and waits for it to succeed. */
async function smoke(target) {
  const secrets = JSON.parse(readFileSync(join(secretsDir, target.secrets), 'utf8'));
  const token = String(secrets.OPERATOR_TOKENS).split(',')[0].trim();
  const call = async (method, path, body) => {
    const response = await fetch(target.api + path, {
      method,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const reply = await response.json().catch(() => ({}));
    if (!response.ok)
      throw new Error(
        `${method} ${path} answered ${response.status} ${reply.error?.message ?? ''}`,
      );
    return reply;
  };
  // The data object adopts a deploy's code within 30 s, and may answer an error while it does; a new
  // hostname may not resolve at first either.
  let ready = 'no answer';
  for (let attempt = 0; attempt < 12 && ready !== 200; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 5000));
    ready = await fetch(`${target.api}/readyz`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      .then((response) => response.status)
      .catch((error) => error.message);
  }
  if (ready !== 200) throw new Error(`${target.name} is not ready (${ready})`);
  const { projects } = await call('GET', '/v1/projects');
  const project =
    projects.find((candidate) => candidate.name === 'delivery-smoke') ??
    (await call('POST', '/v1/projects', { name: 'delivery-smoke' }));
  const runs = `/v1/projects/${project.id}/runs/smoke-${Date.now().toString(36)}`;
  await call('PUT', runs, {
    capability: 'agent.turn@1',
    request: { input: 'Reply with the single word: ok' },
  });
  const deadline = Date.now() + RUN_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const run = await call('GET', `${runs}?wait=20`);
    if (run.status === 'succeeded') return;
    if (!['queued', 'running'].includes(run.status))
      throw new Error(`${target.name} smoke run ended ${run.status}: ${run.error?.message ?? ''}`);
  }
  throw new Error(`${target.name} smoke run did not finish in ${RUN_TIMEOUT_MS / 1000} s`);
}

if (git('status', '--porcelain') !== '') throw new Error('Deliver from a clean checkout');
const commit = git('rev-parse', 'HEAD');
const targets = process.argv.includes('--staging-only') ? TARGETS.slice(0, 1) : TARGETS;
// Given after the quiesced steps in docs/README.md, which leave no run for an old executor to settle.
const quiesced = process.argv.includes('--protocol-change');
// The live commit, when no listed deployment names one (secret changes push it off the short list).
const stated = /^--live=([0-9a-f]{40})$/.exec(
  process.argv.find((arg) => arg.startsWith('--live=')) ?? '',
)?.[1];
for (const target of targets) {
  const live = liveCommit(target) ?? stated;
  console.log(`${target.name}: live ${live ?? 'unknown'}, delivering ${commit}`);
  if (!quiesced && !live)
    throw new Error(
      `${target.name}: no deployment names the live commit; check it and rerun with --live=<sha>`,
    );
  if (!quiesced && protocolAt(live) !== protocolAt(commit))
    throw new Error(
      `${target.name}: the command protocol changed since ${live}; deliver it quiesced (docs/README.md)`,
    );
  wrangler(['deploy', ...target.flags, '--message', `commit ${commit}`]);
  await smoke(target);
  console.log(`${target.name}: ${commit} delivered, a run succeeded`);
}
