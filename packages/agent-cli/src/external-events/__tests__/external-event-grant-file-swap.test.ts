import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { readExternalEventGrantFiles } from '../external-event-grant-file.js';

/** Runs once, right after the grant file is opened: the moment before its path is looked at. */
const opened = vi.hoisted(() => ({ then: undefined as (() => void) | undefined }));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const descriptor = actual.openSync(...args);
      const then = opened.then;
      opened.then = undefined;
      then?.();
      return descriptor;
    },
  };
});

const grant = (grantId: string): string =>
  JSON.stringify({
    grantId,
    issuer: 'https://issuer.example',
    resource: `https://test-product.example/events/${grantId}`,
    client: 'ci-bot',
    scopes: ['test-product.events.submit'],
  });

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'grant-swap-'));
  path = join(dir, 'grant.json');
});
afterEach(() => {
  opened.then = undefined;
  rmSync(dir, { recursive: true, force: true });
});

/** The new file cannot get the number of the opened one, which its open descriptor keeps. */
const replaceWithFile = (): void => {
  rmSync(path);
  writeFileSync(path, grant('named'));
};

it('refuses a grant file whose path names another file once it is open', () => {
  writeFileSync(path, grant('opened'));
  const replace = vi.fn(replaceWithFile);
  opened.then = replace;

  expect(() => readExternalEventGrantFiles([path])).toThrow(/grant file 1: not readable/);
  // A replacement that failed would be refused with the same words.
  expect(replace).toHaveReturnedTimes(1);
});

it('refuses what it opened through a link although a file has taken the place of the link', () => {
  const other = join(dir, 'other.json');
  writeFileSync(other, grant('linked'));
  symlinkSync(other, path);
  const replace = vi.fn(replaceWithFile);
  opened.then = replace;

  expect(() => readExternalEventGrantFiles([path])).toThrow(/grant file 1: not readable/);
  // Only Windows opens a link at all; elsewhere the open refuses it and nothing is replaced.
  expect(replace).toHaveReturnedTimes(process.platform === 'win32' ? 1 : 0);
});
