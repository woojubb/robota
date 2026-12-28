#!/usr/bin/env node
// Delivers the checked-out commit of the assistant to one environment, then asks the live site as a person
// would (live-check.mjs).
//
// Needs: a clean checkout and the owner's wrangler login or CLOUDFLARE_API_TOKEN; CHECK_TOKEN for a message
// and a reminder on the live site.
//
//   node apps/assistant/scripts/deliver.mjs --env=staging|production [--dry-run]
import { fileURLToPath } from 'node:url';

import { deliverWorker } from '@robota-sdk/service-kit/delivery';

import { checkLive, isAssistant, waitForApp } from './live-check.mjs';
import { checkSearchRuntime } from './search-runtime.mjs';

const { CHECK_TOKEN } = process.env;
const requireAnswer = process.env.REQUIRE_LIVE_ANSWER === '1';
if (requireAnswer && !CHECK_TOKEN) throw new Error('CHECK_TOKEN is required for a live answer');

await deliverWorker({
  app: fileURLToPath(new URL('..', import.meta.url)),
  targets: {
    staging: { env: 'staging', site: 'https://staging-assistant.robota.io' },
    production: { env: '', site: 'https://desk.robota.io' },
  },
  schemaFile: 'src/server/schema-version.ts',
  ours: isAssistant,
  secrets: {
    needed: [
      'PLATFORM_KEY',
      'SESSION_SECRET',
      'PUSH_PRIVATE_KEY',
      ...(CHECK_TOKEN ? ['CHECK_TOKEN'] : []),
    ],
    help: 'docs/README.md, "Opening" and "Secrets and variables"',
  },
  before: () => console.log(checkSearchRuntime()),
  async check({ site }) {
    await waitForApp(site);
    return `app and assets match the build. ${await checkLive(site, CHECK_TOKEN, { requireAnswer })}`;
  },
});
