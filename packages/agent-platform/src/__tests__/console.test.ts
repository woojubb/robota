import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// @ts-expect-error The generator is a plain build script without type declarations.
import { generatedPath, renderConsoleModule } from '../../scripts/console-assets.mjs';

describe('embedded console', () => {
  it('matches a fresh build of the console sources (run `pnpm run console` after editing them)', async () => {
    expect(readFileSync(generatedPath as string, 'utf8').replace(/\r\n/g, '\n')).toBe(
      await (renderConsoleModule as () => Promise<string>)(),
    );
  });

  it('carries the deployment title and API address into the page, escaped', async () => {
    const { consoleAssets } = await import('../hosts/console.js');
    const assets = consoleAssets({ title: 'Acme <Platform>', apiUrl: 'https://api.example.com' });
    const page = await (await assets('/'))?.text();
    expect(page).toContain('<title>Acme &#60;Platform&#62;</title>');
    expect(page).toContain('<meta name="platform-api-url" content="https://api.example.com" />');
  });
});
