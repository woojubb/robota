import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** A layer imports only the layers listed here; anything else is a dependency pointing the wrong way. */
const ALLOWED: Record<string, string[]> = {
  kernel: [],
  contracts: ['kernel'],
  domain: ['kernel', 'contracts'],
  application: ['kernel', 'contracts', 'domain'],
  adapters: ['kernel', 'contracts', 'domain', 'application'],
  hosts: ['kernel', 'contracts', 'domain', 'application', 'adapters'],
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

const importsOf = (file: string): string[] =>
  [...readFileSync(file, 'utf8').matchAll(/from '(\.[^']+)'/g)].map((m) =>
    resolve(dirname(file), m[1] ?? ''),
  );

describe('layer direction', () => {
  for (const [layer, allowed] of Object.entries(ALLOWED)) {
    it(`${layer} imports only ${allowed.join(', ') || 'itself'}`, () => {
      for (const file of files(join(SRC, layer))) {
        for (const target of importsOf(file)) {
          const name = relative(SRC, target).split('/')[0] ?? '';
          if (name === layer) continue;
          expect(allowed, `${relative(SRC, file)} imports ${name}`).toContain(name);
        }
      }
    });
  }

  it('keeps each adapter family independent of the others', () => {
    for (const file of files(join(SRC, 'adapters'))) {
      const family = relative(join(SRC, 'adapters'), file).split('/')[0];
      for (const target of importsOf(file)) {
        const rel = relative(join(SRC, 'adapters'), target);
        if (rel.startsWith('..')) continue;
        expect(rel.split('/')[0], `${relative(SRC, file)} reaches another adapter family`).toBe(
          family,
        );
      }
    }
  });

  it('keeps the domain pure and the wire layers free of Node and provider code', () => {
    for (const file of files(join(SRC, 'domain'))) {
      expect(readFileSync(file, 'utf8'), relative(SRC, file)).not.toMatch(/from '(?!\.)/);
    }
    for (const layer of ['client', 'console', 'contracts']) {
      for (const file of files(join(SRC, layer))) {
        expect(readFileSync(file, 'utf8'), relative(SRC, file)).not.toMatch(
          /from '(node:|@robota-sdk\/|@google-cloud\/)/,
        );
      }
    }
  });

  it('keeps the application free of Node and provider code', () => {
    for (const file of files(join(SRC, 'application'))) {
      expect(readFileSync(file, 'utf8'), relative(SRC, file)).not.toMatch(
        /from '(node:|@robota-sdk\/)/,
      );
    }
  });
});
