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
});
