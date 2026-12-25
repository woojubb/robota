// @runs-on darwin win32 (and Linux): process start, pipes and ownership differ by platform.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect, it, onTestFinished } from 'vitest';

import { createTestBinaryEnvironment } from '../../__tests__/helpers/product-runtime.js';
import { endChild } from '../../__tests__/helpers/real-runtime.js';

it('redacts forwarded reference values from a failing child startup message', async () => {
  const root = realpathSync(mkdtempSync(join(process.platform === 'win32' ? tmpdir() : realpathSync('/tmp'), 'stderr-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const fixture = fileURLToPath(new URL('../../testing/forwarded-stderr-launch.ts', import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const child = spawn(process.execPath, ['--import', tsx, '--conditions=product-source', fixture], { cwd: root, env: createTestBinaryEnvironment(root), stdio: ['ignore', 'ignore', 'pipe', 'ipc', 'pipe'] });
  onTestFinished(() => endChild(child));
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr?.on('data', (part: Buffer) => { stderr += part.toString(); });
  const [message] = await Promise.race([
    once(child, 'message'),
    closed.then(([code]) => { throw new Error(`The launcher ended (${String(code)}) without reporting: ${stderr}`); }),
  ]);
  expect(message).toHaveProperty('error', expect.stringContaining('startup failure'));
  expect(JSON.stringify(message)).not.toContain('synthetic-sensitive-reference-value');
  expect(JSON.stringify(message)).not.toContain('xY');
  await closed;
});
