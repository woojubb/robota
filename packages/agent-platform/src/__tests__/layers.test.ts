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
  hosts: ['kernel', 'contracts', 'domain', 'application', 'adapters', 'console'],
  node: ['kernel', 'contracts', 'domain', 'application', 'adapters', 'hosts'],
  cloudflare: ['kernel', 'contracts', 'domain', 'application', 'adapters', 'hosts'],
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
          const name = relative(SRC, target).split(/[\\/]/)[0] ?? '';
          if (name === layer) continue;
          expect(allowed, `${relative(SRC, file)} imports ${name}`).toContain(name);
        }
      }
    });
  }

  it('keeps each adapter family independent of the others', () => {
    for (const file of files(join(SRC, 'adapters'))) {
      const family = relative(join(SRC, 'adapters'), file).split(/[\\/]/)[0];
      for (const target of importsOf(file)) {
        const rel = relative(join(SRC, 'adapters'), target);
        if (rel.startsWith('..')) continue;
        expect(rel.split(/[\\/]/)[0], `${relative(SRC, file)} reaches another adapter family`).toBe(
          family,
        );
      }
    }
  });

  it('keeps Node built-ins and SDK code out of every layer but node', () => {
    // The main entry is platform-neutral: only the Node-only subpath may touch a Node built-in.
    const offenders = Object.keys(ALLOWED)
      .filter((layer) => layer !== 'node')
      .flatMap((layer) =>
        files(join(SRC, layer))
          .filter((file) => /from '(node:|@robota-sdk\/)/.test(readFileSync(file, 'utf8')))
          .map((file) => relative(SRC, file)),
      );
    expect(offenders).toEqual([]);
  });

  it('keeps the domain importing only the kernel and the contracts', () => {
    for (const file of files(join(SRC, 'domain'))) {
      expect(readFileSync(file, 'utf8'), relative(SRC, file)).not.toMatch(/from '(?!\.)/);
    }
  });
});
