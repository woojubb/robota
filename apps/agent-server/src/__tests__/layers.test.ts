import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A layer imports only layers listed here; anything else is a dependency pointing the wrong way. */
const ALLOWED: Record<string, string[]> = {
  contracts: [],
  platform: ['contracts'],
  execution: ['contracts'],
  store: ['platform'],
  worker: ['contracts', 'platform', 'execution'],
  api: ['contracts', 'platform', 'execution', 'worker'],
  client: ['contracts'],
  console: ['client', 'contracts'],
};

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(dir, entry.name))
      : entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')
        ? [join(dir, entry.name)]
        : [],
  );
}

describe('layer direction', () => {
  for (const [layer, allowed] of Object.entries(ALLOWED)) {
    it(`${layer} imports only ${allowed.join(', ') || 'itself'}`, () => {
      for (const file of files(join(SRC, layer))) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/from '(\.[^']+)'/g)) {
          const target = relative(SRC, resolve(dirname(file), match[1] ?? '')).split('/')[0];
          if (target === layer || target === undefined) continue;
          expect(allowed, `${relative(SRC, file)} imports ${target}`).toContain(target);
        }
      }
    });
  }

  it('keeps provider and Node-only code out of the client and console', () => {
    for (const layer of ['client', 'console', 'contracts']) {
      for (const file of files(join(SRC, layer))) {
        const source = readFileSync(file, 'utf8');
        expect(source, relative(SRC, file)).not.toMatch(
          /from '(node:|@robota-sdk\/|@google-cloud\/)/,
        );
      }
    }
  });
});
