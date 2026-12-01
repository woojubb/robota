import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { comparePublicApi, previousCompatibleVersion } from '../publish/public-api-compat.mjs';

const name = '@robota-sdk/fixture';
const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
});

const dual = (stem) => ({
  import: { types: `./${stem}.d.ts`, default: `./${stem}.js` },
  require: { types: `./${stem}.d.cts`, default: `./${stem}.cjs` },
});

function tarball(version, exports, files) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'public-api-fixture-'));
  fixtures.push(directory);
  mkdirSync(path.join(directory, 'package'));
  for (const [file, content] of Object.entries({
    'package.json': JSON.stringify({ name, version, exports, type: 'module' }),
    ...files,
  }))
    writeFileSync(path.join(directory, 'package', file), content);
  const archive = path.join(directory, 'package.tgz');
  execFileSync('tar', ['-czf', archive, '-C', directory, 'package']);
  return archive;
}

function dualFiles(stem, module, declarations) {
  return {
    [`${stem}.js`]: module,
    [`${stem}.d.ts`]: declarations,
    [`${stem}.d.cts`]: declarations,
    [`${stem}.cjs`]: 'module.exports = {};',
  };
}

describe('an SDK publication baseline', () => {
  it('selects the newest prior version whose normal caret ranges admit the candidate', () => {
    expect(previousCompatibleVersion('3.3.5', ['3.3.4', '4.0.0', '3.3.5', '3.3.0'])).toBe('3.3.4');
    expect(previousCompatibleVersion('4.0.0', ['3.3.4'])).toBeUndefined();
    expect(previousCompatibleVersion('0.2.0', ['0.1.9'])).toBeUndefined();
    expect(previousCompatibleVersion('1.0.0', [])).toBeUndefined();
  });

  it('rejects a corrupt version list', () => {
    expect(() => previousCompatibleVersion('3.3.5', ['not a version'])).toThrow(
      'valid npm versions',
    );
  });
});

describe('the incoming npm tarball', () => {
  it('rejects a removed runtime named export and an erased declaration-only export', () => {
    const declarations = 'export declare const MODEL_PRICES: {}; export type Options = {};';
    const previous = tarball(
      '3.3.4',
      { '.': dual('old') },
      dualFiles('old', 'export const MODEL_PRICES = {};', declarations),
    );
    const candidate = tarball(
      '3.3.5',
      { '.': dual('new') },
      dualFiles('new', 'export {};', 'export declare const MODEL_PRICES: {};'),
    );

    expect(comparePublicApi(previous, candidate, name)).toEqual([
      `Node ESM entry '${name}' no longer exports 'MODEL_PRICES'`,
      `TypeScript import entry '${name}' no longer exports 'Options'`,
      `TypeScript require entry '${name}' no longer exports 'Options'`,
    ]);
  });

  it('rejects a dangling local re-export while retaining opaque external re-exports', () => {
    const entry = 'export { MODEL_PRICES, External } from "./barrel.js";';
    const barrel =
      'export { MODEL_PRICES } from "./leaf.js"; export { External } from "fixture-dependency";';
    const surface = {
      ...dualFiles('entry', entry, entry),
      ...dualFiles('barrel', barrel, barrel),
    };
    const previous = tarball(
      '3.3.4',
      { '.': dual('entry') },
      {
        ...surface,
        ...dualFiles(
          'leaf',
          'export const MODEL_PRICES = {};',
          'export declare const MODEL_PRICES: {};',
        ),
      },
    );
    const candidate = tarball(
      '3.3.5',
      { '.': dual('entry') },
      {
        ...surface,
        ...dualFiles('leaf', 'export {};', 'export {};'),
      },
    );

    expect(comparePublicApi(previous, candidate, name)).toEqual([
      `Node ESM entry '${name}' no longer exports 'MODEL_PRICES'`,
      `TypeScript import entry '${name}' no longer exports 'MODEL_PRICES'`,
      `TypeScript require entry '${name}' no longer exports 'MODEL_PRICES'`,
    ]);
  });

  it('rejects a value-only replacement for an export usable as a type', () => {
    const runtime = 'export const Options = {};';
    const value = 'export declare const Options: {};';
    const previous = tarball(
      '3.3.4',
      { '.': dual('entry') },
      dualFiles('entry', runtime, `${value} export type Options = {};`),
    );
    const candidate = tarball('3.3.5', { '.': dual('entry') }, dualFiles('entry', runtime, value));

    expect(comparePublicApi(previous, candidate, name)).toEqual([
      `TypeScript import entry '${name}' no longer exposes a type named 'Options'`,
      `TypeScript require entry '${name}' no longer exposes a type named 'Options'`,
    ]);
  });

  it('permits moved files and additive exports but rejects an unavailable published subpath', () => {
    const declaration = 'export type Options = {};';
    const previous = tarball(
      '3.3.4',
      { '.': dual('public'), './nested': dual('nested') },
      {
        ...dualFiles('public', 'export {}', declaration),
        ...dualFiles('nested', 'export {}', declaration),
      },
    );
    const files = {
      ...dualFiles(
        'replacement',
        'export const added = 1;',
        `${declaration} export declare const added: number;`,
      ),
      ...dualFiles('nested', 'export {}', declaration),
    };
    const compatible = tarball(
      '3.3.5',
      { '.': dual('replacement'), './nested': dual('nested') },
      files,
    );
    const missing = tarball('3.3.5', { '.': dual('replacement') }, files);

    expect(comparePublicApi(previous, compatible, name)).toEqual([]);
    expect(comparePublicApi(previous, missing, name)).toEqual([
      `Node ESM entry '${name}/nested' is no longer available`,
      `TypeScript import entry '${name}/nested' is no longer available`,
      `TypeScript require entry '${name}/nested' is no longer available`,
    ]);
  });
});
