import { expect, it } from 'vitest';

import { DIRECTORY_STEPS } from '../directory/schema';
import { SCHEMA_VERSION } from '../schema-version';
import { stage } from './stage';

it('the schema version is the number of steps of all tables: raise it with every step you add', () => {
  const parts = stage().person.features.map((part) => part.tables?.length ?? 0);
  expect(SCHEMA_VERSION).toBe(DIRECTORY_STEPS.length + parts.reduce((sum, steps) => sum + steps));
});
