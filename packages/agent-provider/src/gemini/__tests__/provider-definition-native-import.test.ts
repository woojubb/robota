import { expect, it } from 'vitest';

import { nodeOnSource } from '../../__tests__/node-on-source';

it('loads the provider definition first in native ESM with capability metadata that names the model source', async () => {
  const definitionUrl = new URL('../provider-definition.ts', import.meta.url).href;
  const tableUrl = new URL('../capability-table.ts', import.meta.url).href;
  const modelsUrl = new URL('../models.ts', import.meta.url).href;
  const code = `
    const definition = await import(${JSON.stringify(definitionUrl)});
    const table = await import(${JSON.stringify(tableUrl)});
    const models = await import(${JSON.stringify(modelsUrl)});
    if (table.GEMINI_CAPABILITY_TABLE.sourceUrl !== models.GEMINI_MODELS.sources.models.sourceUrl) {
      throw new Error('Gemini capability metadata drifted');
    }
  `;
  const result = await nodeOnSource(['--input-type=module', '--eval', code]);

  expect(result.status, result.stderr).toBe(0);
});
