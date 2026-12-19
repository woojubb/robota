// Delivers the checked-out commit of a Worker to one environment: builds its pages, deploys with the commit as
// the deployment message, then asks the live site.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { schemaOfHealth, schemaOfSource, schemaRefusal, waitForSchema } from './schema.mjs';
import { askSite } from './site.mjs';

const WRANGLER = ['--yes', 'wrangler@4.171.0'];
/** A hostname made just now is served after its certificate is. */
const FIRST_ANSWER_MS = 300_000;

/** The secrets a Worker lacks, out of what `wrangler secret list` printed. */
export function missingSecrets(listed, needed) {
  const names = JSON.parse(listed).map(({ name }) => name);
  return needed.filter((name) => !names.includes(name));
}

/** What a delivery does outside, so that a test can stand in for it. */
const outsideOf = (app) => ({
  read: (command, args) =>
    execFileSync(command, args, {
      cwd: app,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
    }),
  run: (command, args) => execFileSync(command, args, { cwd: app, stdio: 'inherit' }),
  ask: (site) => askSite(site, '/api/health'),
  wait: waitForSchema,
  say: (line) => console.log(line),
});

function readArguments(args, names) {
  const given = args.filter((arg) => arg !== '--dry-run');
  const name = names.find((known) => given[0] === `--env=${known}`);
  if (!name || given.length !== 1)
    throw new Error(
      `Name the environment: ${names.map((known) => `--env=${known}`).join(' or ')}; --dry-run beside it delivers nothing`,
    );
  return { name, dryRun: given.length < args.length };
}

/** A Worker that lacks a secret would take the hostname and then fail the people who come. */
function checkSecrets(name, flags, { needed, help }, outside) {
  let listed;
  try {
    listed = outside.read('npx', [...WRANGLER, 'secret', 'list', ...flags]);
  } catch {
    throw new Error(
      `${name}: the Worker's secrets cannot be read. A new Worker gets them before its first delivery (${help})`,
    );
  }
  const missing = missingSecrets(listed, needed);
  if (missing.length > 0)
    throw new Error(`${name}: the Worker lacks ${missing.join(', ')} (${help})`);
}

/**
 * - `app`: the folder of the Worker.
 * - `targets`: by name, `{ env, site }` and what `before` and `check` need besides; `env` is the one of
 *   wrangler.jsonc, empty for its top level.
 * - `schemaFile`: the source in `app` that declares `SCHEMA_VERSION`.
 * - `ours`: whether a health answer is this service's, where another one may still have the hostname.
 * - `secrets`: `{ needed, help }`, the names the Worker must have, and where it says how to set them.
 * - `before`: whatever else must hold before anything changes; it throws when it does not.
 * - `check`: asks the live site as somebody who uses it would, and says what was seen.
 */
export async function deliverWorker(
  { app, targets, schemaFile, ours = () => true, secrets, before, check },
  { args = process.argv.slice(2), outside = outsideOf(app) } = {},
) {
  const { name, dryRun } = readArguments(args, Object.keys(targets));
  const target = targets[name];
  const flags = ['--env', target.env];
  const git = (...words) => outside.read('git', words).trim();
  if (git('status', '--porcelain') !== '') throw new Error('Deliver from a clean checkout');
  const commit = git('rev-parse', 'HEAD');

  // A delivery never takes a store back: a commit older than what the live site holds would run on tables it
  // does not know. A site where nobody or another service answers does not stop it.
  const { body: health } = await outside.ask(target.site);
  const live = ours(health) ? schemaOfHealth(health) : undefined;
  const schema = schemaOfSource(readFileSync(join(app, schemaFile), 'utf8'));
  const refusal = schemaRefusal(live, schema);
  if (refusal) throw new Error(`${name}: ${refusal}`);
  await before?.(target);
  // Only the account itself can say which secrets there are.
  if (secrets && !dryRun) checkSecrets(name, flags, secrets, outside);

  outside.run('npx', ['--yes', 'vite', 'build']);
  outside.run('npx', [
    ...WRANGLER,
    'deploy',
    ...flags,
    '--message',
    `commit ${commit}`,
    ...(dryRun ? ['--dry-run'] : []),
  ]);
  if (dryRun) return outside.say(`${name}: ${commit} could be delivered; nothing was`);

  // The old version answers too until the data object has adopted the new one.
  await outside.wait(target.site, schema, live === undefined ? { within: FIRST_ANSWER_MS } : {});
  return outside.say(`${name}: ${commit} delivered: ${await check(target)}`);
}
