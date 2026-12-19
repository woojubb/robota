import { readFileSync } from 'node:fs';

import { schemaOfSource } from '@robota-sdk/service-kit/delivery';
import { expect, it } from 'vitest';

// Plain JavaScript, as the delivery runs it.
import { isAssistant } from '../../../scripts/live-check.mjs';
import { SCHEMA_VERSION } from '../schema-version';

it('a delivery reads the commit’s schema from its source without running it', () => {
  const source = readFileSync(new URL('../schema-version.ts', import.meta.url), 'utf8');
  expect(schemaOfSource(source)).toBe(SCHEMA_VERSION);
});

it('a delivery takes only an answer that counts who is late for the assistant’s', () => {
  expect(isAssistant({ ok: true, schema: 8, late: 0 })).toBe(true);
  expect(isAssistant({ ok: true, schema: 8, late: 2 })).toBe(true);
  // The visitor service, which had the hostname before, with a store of its own.
  expect(isAssistant({ ok: true, schema: 99 })).toBe(false);
  expect(isAssistant({})).toBe(false);
});
