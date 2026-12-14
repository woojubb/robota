import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('loads the provider definition first in native ESM with capability metadata that names the model source', () => {
  const definitionUrl = new URL('../provider-definition.ts', import.meta.url).href;
  const tableUrl = new URL('../capability-table.ts', import.meta.url).href;
  const code = `
    const definition = await import(${JSON.stringify(definitionUrl)});
    const table = await import(${JSON.stringify(tableUrl)});
    const catalog = definition.createGeminiProviderDefinition().modelCatalog;
    if (table.GEMINI_CAPABILITY_TABLE.sourceUrl !== catalog.sourceUrl) {
      throw new Error('Gemini capability metadata drifted');
    }
  `;
  const result = spawnSync(
    process.execPath,
    ['--conditions=source', '--import', 'tsx', '--input-type=module', '--eval', code],
    {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)),
      encoding: 'utf8',
    },
  );

  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
});
