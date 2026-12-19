#!/usr/bin/env node
// Delivers the checked-out commit of the assistant to one environment: builds the pages, deploys with the
// commit as the deployment message, then asks the live site as a person would (live-check.mjs).
//
// Needs: a clean checkout and the owner's wrangler login or CLOUDFLARE_API_TOKEN; CHECK_TOKEN for a message
// and a reminder on the live site.
//
//   node apps/assistant/scripts/deliver.mjs --env=staging|production
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  askSite,
  schemaOfSource,
  schemaRefusal,
  waitForSchema,
} from '@robota-sdk/service-kit/delivery';

import { checkLive } from './live-check.mjs';
import { liveSchema, missingSecrets } from './readiness.mjs';

const app = join(dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = {
  staging: { flags: ['--env', 'staging'], site: 'https://staging-assistant.robota.io' },
  production: { flags: ['--env', ''], site: 'https://desk.robota.io' },
};
const WRANGLER = ['--yes', 'wrangler@4.171.0'];
/** A hostname made just now is served after its certificate is. */
const FIRST_ANSWER_MS = 300_000;

const git = (...args) => execFileSync('git', args, { cwd: app, encoding: 'utf8' }).trim();
const run = (command, args) => execFileSync(command, args, { cwd: app, stdio: 'inherit' });

const name = /^--env=(staging|production)$/.exec(process.argv[2] ?? '')?.[1];
if (!name || process.argv.length !== 3)
  throw new Error('Name the environment: --env=staging or --env=production');
const { flags, site } = TARGETS[name];
if (git('status', '--porcelain') !== '') throw new Error('Deliver from a clean checkout');
const commit = git('rev-parse', 'HEAD');

// A delivery never takes the objects back: a commit older than what they hold would run on tables it does
// not know. A site where nobody or another service answers (a first delivery) does not stop it.
const live = liveSchema((await askSite(site, '/api/health')).body);
const schema = schemaOfSource(readFileSync(join(app, 'src/server/schema-version.ts'), 'utf8'));
const refusal = schemaRefusal(live, schema);
if (refusal) throw new Error(`${name}: ${refusal}`);

// A Worker that lacks one would take the hostname and then fail the people who come.
const checked = Boolean(process.env.CHECK_TOKEN);
let listed;
try {
  listed = execFileSync('npx', [...WRANGLER, 'secret', 'list', ...flags], {
    cwd: app,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
} catch {
  throw new Error(
    `${name}: the Worker's secrets cannot be read. A new Worker gets them before its first delivery (docs/README.md, "Opening")`,
  );
}
const missing = missingSecrets(listed, checked);
if (missing.length > 0)
  throw new Error(
    `${name}: the Worker lacks ${missing.join(', ')} (docs/README.md, "Secrets and variables")`,
  );

run('npx', ['--yes', 'vite', 'build']);
run('npx', [...WRANGLER, 'deploy', ...flags, '--message', `commit ${commit}`]);

// The old version answers too until the directory has adopted the new one.
await waitForSchema(site, schema, live === undefined ? { within: FIRST_ANSWER_MS } : {});
console.log(`${name}: ${commit} delivered: ${await checkLive(site, process.env.CHECK_TOKEN)}`);
