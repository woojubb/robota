#!/usr/bin/env node
// Delivers the checked-out commit to one environment of Robota Desk, staging or production (staging
// first): builds the pages, deploys with the commit as the deployment message, then checks the live site.
// The check is the health route, and, when the live page names a guide agent (GUIDE_AGENTS), one real
// visitor turn with it that must end `done` with a non-empty reply. Without a guide agent only health is
// checked, and the script says so.
//
// Needs: a clean checkout and the owner's wrangler login or CLOUDFLARE_API_TOKEN.
//
//   node apps/agent-desk/scripts/deliver.mjs --env=staging|production
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { schemaOfHealth, schemaOfSource, schemaRefusal } from './schema.mjs';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = {
  staging: { flags: ['--env', 'staging'], site: 'https://staging-desk.robota.io' },
  production: { flags: [], site: 'https://desk.robota.io' },
};
const NO_ROOM = [
  'agent_daily_limit',
  'visitor_daily_limit',
  'paused',
  'service_daily_limit',
  'busy',
  'rate_limited',
];
const TURN_TIMEOUT_MS = 180_000;
const REQUEST_TIMEOUT_MS = 30_000;

const git = (...args) => execFileSync('git', args, { cwd: app, encoding: 'utf8' }).trim();
const run = (command, args) => execFileSync(command, args, { cwd: app, stdio: 'inherit' });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const name = /^--env=(staging|production)$/.exec(process.argv[2] ?? '')?.[1];
if (!name || process.argv.length !== 3)
  throw new Error('Name the environment: --env=staging or --env=production');
const { flags, site } = TARGETS[name];
if (git('status', '--porcelain') !== '') throw new Error('Deliver from a clean checkout');
const commit = git('rev-parse', 'HEAD');

// A delivery never takes a store back: a commit older than what the live site holds would run on a
// schema it does not know. A live site that does not answer or names no schema (a first delivery, an
// older version) does not stop it.
const live = await fetch(`${site}/api/health`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  .then((response) => response.json())
  .then(schemaOfHealth)
  .catch(() => undefined);
const refusal = schemaRefusal(
  live,
  schemaOfSource(readFileSync(join(app, 'src/server/store.ts'), 'utf8')),
);
if (refusal) throw new Error(`${name}: ${refusal}`);

run('npx', ['--yes', 'vite', 'build']);
run('npx', ['--yes', 'wrangler@4.171.0', 'deploy', ...flags, '--message', `commit ${commit}`]);

async function get(path, init) {
  return fetch(site + path, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS), ...init });
}

// A new hostname may not resolve at first, and a data object may answer an error while it adopts new code.
let healthy = false;
for (let attempt = 0; attempt < 12 && !healthy; attempt += 1) {
  if (attempt > 0) await pause(5000);
  healthy = await get('/api/health')
    .then(async (response) => response.ok && (await response.json()).ok === true)
    .catch(() => false);
}
if (!healthy) throw new Error(`${site} is not healthy`);

const page = await (await get('/')).text();
const guides = /<meta name="desk-guide" content="([^"]*)"/u.exec(page)?.[1]?.split(' ') ?? [];
const slug = (guides.find((entry) => entry.startsWith('en:')) ?? guides[0])?.split(':')[1];
if (!slug) {
  console.log(
    `${name}: ${commit} delivered, health checked; no guide agent is set, so no visitor turn ran`,
  );
} else {
  // A browser sends the origin of its own page; this stands in for one.
  const headers = {
    'content-type': 'application/json',
    origin: site,
    'sec-fetch-site': 'same-origin',
  };
  const said = await get(`/api/public/${slug}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      turnId: randomBytes(16).toString('base64url'),
      text: 'Reply with a short greeting.',
    }),
  });
  const turn = await said.json();
  // The service is up and answered; it only had no room for a turn right now (a spent day, many at once).
  if (!said.ok && NO_ROOM.includes(turn.error?.code)) {
    console.log(
      `${name}: ${commit} delivered; the service answered but no turn could run (${turn.error.code})`,
    );
    process.exit(0);
  }
  if (!said.ok) throw new Error(`the guide agent refused: ${turn.error?.code}`);
  const deadline = Date.now() + TURN_TIMEOUT_MS;
  let state = turn;
  while (state.status === 'working' && Date.now() < deadline)
    state = await (await get(`/api/turns/${turn.id}?wait=20`)).json();
  if (state.status !== 'done' || !state.reply?.trim())
    throw new Error(`the guide agent's turn ended ${state.status} ${state.error ?? ''}`);
  console.log(`${name}: ${commit} delivered, a visitor turn with the guide agent was answered`);
}
