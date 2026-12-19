#!/usr/bin/env node
// Delivers the checked-out commit to one environment of Robota Front Desk, staging or production (staging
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
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  askSite,
  schemaOfHealth,
  schemaOfSource,
  schemaRefusal,
  waitForSchema,
} from '@robota-sdk/service-kit/delivery';

import { checkFormerAddress } from './former-address.mjs';
import { askGuide } from './visitor-check.mjs';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = {
  staging: { flags: ['--env', 'staging'], site: 'https://staging-desk.robota.io' },
  production: {
    flags: [],
    site: 'https://frontdesk.robota.io',
    former: 'https://desk.robota.io',
  },
};
const REQUEST_TIMEOUT_MS = 30_000;

const git = (...args) => execFileSync('git', args, { cwd: app, encoding: 'utf8' }).trim();
const run = (command, args) => execFileSync(command, args, { cwd: app, stdio: 'inherit' });

const name = /^--env=(staging|production)$/.exec(process.argv[2] ?? '')?.[1];
if (!name || process.argv.length !== 3)
  throw new Error('Name the environment: --env=staging or --env=production');
const { flags, site, former } = TARGETS[name];
if (git('status', '--porcelain') !== '') throw new Error('Deliver from a clean checkout');
const commit = git('rev-parse', 'HEAD');

// A delivery never takes a store back: a commit older than what the live site holds would run on a
// schema it does not know. A live site that does not answer or names no schema does not stop it.
const live = schemaOfHealth((await askSite(site, '/api/health')).body);
const schema = schemaOfSource(readFileSync(join(app, 'src/server/store.ts'), 'utf8'));
const refusal = schemaRefusal(live, schema);
if (refusal) throw new Error(`${name}: ${refusal}`);
if (former) await checkFormerAddress(former, site);

run('npx', ['--yes', 'vite', 'build']);
run('npx', ['--yes', 'wrangler@4.171.0', 'deploy', ...flags, '--message', `commit ${commit}`]);

// The old version answers too until the data object has adopted the new one.
await waitForSchema(site, schema);
const page = await (
  await fetch(`${site}/`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
).text();
const guides = /<meta name="desk-guide" content="([^"]*)"/u.exec(page)?.[1]?.split(' ') ?? [];
const slug = (guides.find((entry) => entry.startsWith('en:')) ?? guides[0])?.split(':')[1];
if (!slug) {
  console.log(
    `${name}: ${commit} delivered, health checked; no guide agent is set, so no visitor turn ran`,
  );
} else {
  const answer = await askGuide(site, slug);
  console.log(
    answer.startsWith('answered')
      ? `${name}: ${commit} delivered, a visitor turn with the guide agent was ${answer}`
      : `${name}: ${commit} delivered; the service answered but no turn could run (${answer})`,
  );
}
