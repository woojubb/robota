/**
 * Setup file: a writable place for the browser some of these tests start. On Linux Chromium keeps its
 * crash reports and caches under the XDG directories, and exits at once where it cannot write them, as
 * in the read-only home a test run shares.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeAll } from 'vitest';

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), 'personal-agent-browser-'));
  process.env.XDG_CONFIG_HOME = join(root, 'config');
  process.env.XDG_CACHE_HOME = join(root, 'cache');
  return () => rmSync(root, { recursive: true, force: true });
});
