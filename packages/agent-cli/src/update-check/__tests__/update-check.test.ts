import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  mkdtempSync,
  statSync,
  writeFileSync,
  openSync,
  closeSync,
  fstatSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it, vi } from 'vitest';

import {
  CLI_UPDATE_CACHE_TTL_MS,
  checkForCliUpdate,
  compareSemverVersions,
  formatCliUpdateCheckMessage,
  formatCliUpdateNotice,
  isNewerSemverVersion,
  shouldRunStartupCliUpdateCheck,
} from '../update-check.js';
import {
  getUserUpdateCheckCachePath,
  readUpdateCheckCache,
  writeUpdateCheckCache,
} from '../update-check-cache.js';

import type { IUpdateCheckCache } from '../update-check-cache.js';

const TEST_DIR = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-update-check-test-')));

function cleanup(): void {
  rmSync(TEST_DIR, { recursive: true, force: true });
}

afterAll(cleanup);

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
  } as Response;
}

describe('CLI update check version comparison', () => {
  it('orders stable releases after prereleases of the same version', () => {
    expect(compareSemverVersions('3.0.0', '3.0.0-beta.56')).toBeGreaterThan(0);
    expect(isNewerSemverVersion('3.0.0', '3.0.0-beta.56')).toBe(true);
  });

  it('orders prerelease numeric identifiers numerically', () => {
    expect(compareSemverVersions('3.0.0-beta.57', '3.0.0-beta.56')).toBeGreaterThan(0);
    expect(compareSemverVersions('3.0.0-beta.9', '3.0.0-beta.10')).toBeLessThan(0);
  });

  it('ignores build metadata during comparison', () => {
    expect(compareSemverVersions('3.0.0-beta.56+abc', '3.0.0-beta.56+def')).toBe(0);
  });
});

describe('checkForCliUpdate', () => {
  it('keeps a long slash run that does not end the registry URL', async () => {
    cleanup();
    const seen: string[] = [];
    const registryUrl = `https://x${'/'.repeat(200_000)}y`;
    await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '1.0.0',
      force: true,
      registryUrl,
      cachePath: join(TEST_DIR, 'redos-cache.json'),
      fetchImpl: (async (url: string) => {
        seen.push(url);
        return jsonResponse({ 'dist-tags': { latest: '9.9.9' } });
      }) as typeof fetch,
    });
    expect(seen).toEqual([`${registryUrl}/%40test-product-sdk%2Fagent-cli`]);
  });

  it('strips exactly the trailing slashes from a registry URL', async () => {
    cleanup();
    const seen: string[] = [];
    await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '1.0.0',
      force: true,
      registryUrl: 'https://registry.npmjs.org///',
      cachePath: join(TEST_DIR, 'redos-cache.json'),
      fetchImpl: (async (url: string) => {
        seen.push(url);
        return jsonResponse({ 'dist-tags': { latest: '9.9.9' } });
      }) as typeof fetch,
    });
    expect(seen).toEqual(['https://registry.npmjs.org/%40test-product-sdk%2Fagent-cli']);
  });

  it('returns cached update notice when cache is fresh', async () => {
    cleanup();
    const cachePath = join(TEST_DIR, 'update-check.json');
    const now = new Date('2026-05-01T00:00:00.000Z');
    const fetchImpl = vi.fn(async () => jsonResponse({ 'dist-tags': { latest: '3.0.0-beta.57' } }));

    await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '3.0.0-beta.56',
      cachePath,
      now,
      fetchImpl,
      force: true,
      timeoutMs: 10,
      registryUrl: 'https://registry.example.test',
      packageName: '@robota-sdk/agent-cli',
    });

    const result = await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '3.0.0-beta.56',
      cachePath,
      now: new Date(now.getTime() + CLI_UPDATE_CACHE_TTL_MS - 1),
      fetchImpl,
      registryUrl: 'https://registry.example.test',
      packageName: '@robota-sdk/agent-cli',
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('update_available');
    if (result.status !== 'update_available') throw new Error('expected update');
    expect(result.notice.latestVersion).toBe('3.0.0-beta.57');
  });

  it('skips registry access when disabled for the invocation', async () => {
    const fetchImpl = vi.fn();

    const result = await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '3.0.0-beta.56',
      disabled: true,
      fetchImpl,
    });

    expect(result).toEqual({ status: 'skipped', reason: 'disabled' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('writes only the operational cache file and does not create settings', async () => {
    cleanup();
    const cachePath = getUserUpdateCheckCachePath(createTestProductRuntime('test-product', { HOME: TEST_DIR }));
    const settingsPath = join(TEST_DIR, '.test-product', 'settings.json');

    await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '3.0.0-beta.56',
      cachePath,
      force: true,
      registryUrl: 'https://registry.example.test',
      fetchImpl: async () => jsonResponse({ 'dist-tags': { latest: '3.0.0-beta.57' } }),
    });

    expect(existsSync(cachePath)).toBe(true);
    expect(existsSync(settingsPath)).toBe(false);
    expect(readUpdateCheckCache(cachePath)).toMatchObject({
      packageName: '@test-product-sdk/agent-cli',
      currentVersion: '3.0.0-beta.56',
      latestVersion: '3.0.0-beta.57',
    });
  });

  it('returns an error result instead of throwing when the registry request fails', async () => {
    cleanup();
    const cachePath = join(TEST_DIR, 'update-check.json');

    const result = await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '3.0.0-beta.56',
      cachePath,
      force: true,
      registryUrl: 'https://registry.example.test',
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });

    expect(result.status).toBe('error');
    if (result.status !== 'error') throw new Error('expected error');
    expect(result.errorMessage).toContain('offline');
    expect(readFileSync(cachePath, 'utf8')).toContain('offline');
  });

  it('does not fail the update result when cache writing fails', async () => {
    cleanup();
    const cachePath = join(TEST_DIR, 'cache-as-directory');
    mkdirSync(cachePath, { recursive: true });

    const result = await checkForCliUpdate({productRuntime: createTestProductRuntime(),
      currentVersion: '3.0.0-beta.56',
      cachePath,
      force: true,
      registryUrl: 'https://registry.example.test',
      fetchImpl: async () => jsonResponse({ 'dist-tags': { latest: '3.0.0-beta.57' } }),
    });

    expect(result.status).toBe('update_available');
  });
});

describe('formatCliUpdateCheckMessage', () => {
  it('formats update notices with the install command', () => {
    const notice = {
      currentVersion: '3.0.0-beta.56',
      latestVersion: '3.0.0-beta.57',
      installCommand: "npm install -g '@robota-sdk/agent-cli@latest'",
    };

    expect(formatCliUpdateNotice(notice)).toContain(notice.installCommand);
    expect(formatCliUpdateCheckMessage({ status: 'update_available', notice })).toContain(
      '3.0.0-beta.57',
    );
  });

  it('formats registry failures without throwing', () => {
    expect(
      formatCliUpdateCheckMessage({
        status: 'error',
        errorMessage: 'registry unavailable',
      }),
    ).toContain('registry unavailable');
  });
});

describe('shouldRunStartupCliUpdateCheck', () => {
  it('runs automatic startup checks for interactive startup', () => {
    expect(
      shouldRunStartupCliUpdateCheck({
        printMode: false,
        disableUpdateCheck: false,
      }),
    ).toBe(true);
  });

  it('does not run automatic startup checks for headless print mode', () => {
    expect(
      shouldRunStartupCliUpdateCheck({
        printMode: true,
        disableUpdateCheck: false,
      }),
    ).toBe(false);
  });

  it('keeps disable-update-check as an interactive startup opt-out', () => {
    expect(
      shouldRunStartupCliUpdateCheck({
        printMode: false,
        disableUpdateCheck: true,
      }),
    ).toBe(false);
  });
});

/**
 * Every writer into `the configured user root` is owner-only, and `update-check.json` was scoped
 * out. That exception left one file the CLI creates in its own store at 0644.
 *
 * The umask is set EXPLICITLY in each case and restored afterwards. A case that inherits a
 * restrictive umask passes whether or not the mode was ever requested — it would be an assertion
 * about the environment that ran it, not about this code.
 */
describe('writeUpdateCheckCache owner-only mode', () => {
  const CACHE: IUpdateCheckCache = {
    packageName: '@robota-sdk/agent-cli',
    checkedAt: '2026-05-01T00:00:00.000Z',
    currentVersion: '3.0.0-beta.56',
    latestVersion: '3.0.0-beta.57',
  };

  function withPermissiveUmask<T>(run: () => T): T {
    const previous = process.umask(0o022);
    try {
      return run();
    } finally {
      process.umask(previous);
    }
  }

  it('writes the cache into a directory it has to make', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-update-check-new-')));
    const cachePath = join(dir, '.test-product', 'update-check.json');

    writeUpdateCheckCache(cachePath, { ...CACHE });

    expect(JSON.parse(readFileSync(cachePath, 'utf8'))).toEqual(CACHE);
    rmSync(dir, { recursive: true, force: true });
  });

  it('replaces the content of a cache an older version left behind', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-update-check-old-')));
    const cachePath = join(dir, '.test-product', 'update-check.json');
    mkdirSync(join(dir, '.test-product'), { recursive: true });
    writeFileSync(cachePath, '{}\n', 'utf8');

    writeUpdateCheckCache(cachePath, { ...CACHE });

    expect(JSON.parse(readFileSync(cachePath, 'utf8'))).toEqual(CACHE);
    rmSync(dir, { recursive: true, force: true });
  });

  // The cache is closed to others by its mode, which Windows does not have.
  it.skipIf(process.platform === 'win32')('writes 0600 into a 0700 directory under a permissive umask', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-update-check-mode-')));
    const cachePath = join(dir, '.test-product', 'update-check.json');

    withPermissiveUmask(() => writeUpdateCheckCache(cachePath, { ...CACHE }));

    expect(statSync(cachePath).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, '.test-product')).mode & 0o777).toBe(0o700);
    rmSync(dir, { recursive: true, force: true });
  });

  // The cache is closed to others by its mode, which Windows does not have.
  it.skipIf(process.platform === 'win32')('repairs a 0644 cache an older version left behind', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-update-check-repair-')));
    const cachePath = join(dir, '.test-product', 'update-check.json');

    withPermissiveUmask(() => {
      mkdirSync(join(dir, '.test-product'), { recursive: true });
      writeFileSync(cachePath, '{}\n', { encoding: 'utf8', mode: 0o644 });
      // The pre-condition is the point of the case: without it a green says nothing about repair.
      expect(statSync(cachePath).mode & 0o777).toBe(0o644);
      writeUpdateCheckCache(cachePath, { ...CACHE });
    });

    // One descriptor for both facts. `statSync(path)` followed by `readFileSync(path)` resolves the
    // path twice, which is the check-then-act shape CodeQL rejects — the same one it caught in
    // `owner-only-store.ts`, where the repository chose to fix rather than suppress.
    const fd = openSync(cachePath, 'r');
    try {
      expect(fstatSync(fd).mode & 0o777).toBe(0o600);
    } finally {
      closeSync(fd);
    }
    rmSync(dir, { recursive: true, force: true });
  });
});
