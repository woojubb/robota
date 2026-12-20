#!/usr/bin/env node
// Delivers the checked-out commit to one environment of Robota Front Desk, staging or production (staging
// first), then asks the live site as a visitor would (visitor-check.mjs).
//
// Needs: a clean checkout and the owner's wrangler login or CLOUDFLARE_API_TOKEN.
//
//   node apps/agent-desk/scripts/deliver.mjs --env=staging|production [--dry-run]
import { fileURLToPath } from 'node:url';

import { deliverWorker } from '@robota-sdk/service-kit/delivery';

import { checkFormerAddress } from './former-address.mjs';
import { checkLive } from './visitor-check.mjs';

await deliverWorker({
  app: fileURLToPath(new URL('..', import.meta.url)),
  targets: {
    staging: { env: 'staging', site: 'https://staging-desk.robota.io' },
    production: {
      env: '',
      site: 'https://frontdesk.robota.io',
      former: 'https://desk.robota.io',
    },
  },
  schemaFile: 'src/server/store.ts',
  before: ({ former, site }) => (former ? checkFormerAddress(former, site) : undefined),
  check: async ({ former, site }) => {
    const answered = await checkLive(site);
    if (former) await checkFormerAddress(former, site);
    return answered;
  },
});
