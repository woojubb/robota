#!/usr/bin/env node
// Delivers the checked-out commit to one environment of the hosted server, staging or production (staging
// first), and runs a model turn through it. Each deployment carries the commit in its message, so the
// commit live before is known and is what to check out and deliver again to roll back. A change of the
// command protocol between the live commit and this one stops the delivery, because executors still
// running the old protocol could not settle the runs they hold; such a change needs a quiesced deploy
// (docs/README.md).
//
// Needs: a clean checkout, the owner's wrangler login or CLOUDFLARE_API_TOKEN, a Docker engine that builds
// linux/amd64 images (DOCKER_CONTEXT), and the environment's operator token in OPERATOR_TOKEN.
//
//   node apps/agent-server/scripts/deliver.mjs --env=staging|production [--protocol-change] [--live=<sha>]
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { caller, checkRun } from './run-check.mjs';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = {
  staging: { flags: ['--env', 'staging'], api: 'https://staging-api.robota.io' },
  production: { flags: [], api: 'https://api.robota.io' },
};
const PROTOCOL_FILE = 'packages/agent-platform/src/contracts/internal.ts';

const git = (...args) => execFileSync('git', args, { cwd: app, encoding: 'utf8' }).trim();
/** Runs the wrangler version production is deployed with; `capture` returns its output instead of showing it. */
const wrangler = (args, capture = false) =>
  execFileSync('npx', ['--yes', 'wrangler@4.171.0', ...args], {
    cwd: app,
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'],
  });

function protocolAt(commit) {
  try {
    git('cat-file', '-e', `${commit}^{commit}`);
  } catch {
    throw new Error(
      `${commit} is not in this checkout's history; check the live commit and state it with --live=<sha>`,
    );
  }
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

/** A turn in the environment's smoke project, as its operator. */
async function smoke(target, token) {
  const { projects } = await caller(target.api, token)('GET', '/v1/projects');
  const project =
    projects.find((candidate) => candidate.name === 'delivery-smoke') ??
    (await caller(target.api, token)('POST', '/v1/projects', { name: 'delivery-smoke' }));
  await checkRun({ api: target.api, token, runs: `/v1/projects/${project.id}/runs` });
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
const token = process.env.OPERATOR_TOKEN?.trim();
if (!token) throw new Error(`Set OPERATOR_TOKEN to the ${name} operator token`);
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
if (!quiesced && !live)
  throw new Error(
    `${name}: no deployment names the live commit; check it and rerun with --live=<sha>`,
  );
if (!quiesced && protocolAt(live) !== protocolAt(commit))
  throw new Error(
    `${name}: the command protocol changed since ${live}; deliver it quiesced (docs/README.md)`,
  );
wrangler(['deploy', ...target.flags, '--message', `commit ${commit}`]);
await smoke(target, token);
console.log(`${name}: ${commit} delivered, a run succeeded`);
