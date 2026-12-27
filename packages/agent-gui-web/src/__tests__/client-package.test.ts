import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const checkout = fileURLToPath(new URL('../../../../', import.meta.url));
let root: string;
let producer: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'client-package-'));
  producer = join(root, 'packages/agent-gui-web');
  for (const file of ['products/distributions.mjs', 'packages/agent-gui-web/scripts/package-client.mjs'])
    cpSync(join(checkout, file), join(root, file));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function stage(workspace: string) {
  const cwd = join(root, workspace);
  mkdirSync(cwd, { recursive: true });
  return spawnSync(process.execPath, [join(producer, 'scripts/package-client.mjs')], { cwd, encoding: 'utf8' });
}

function build(target: string, host = target): void {
  const out = join(producer, 'dist', target);
  mkdirSync(join(out, 'assets'), { recursive: true });
  writeFileSync(join(out, 'index.html'), `<html data-agent-host="${host}">`);
  writeFileSync(join(out, 'app-sandbox.html'), 'sandbox');
  writeFileSync(join(out, 'assets', 'app.js'), host);
}

it.each([
  ['packages/agent-cli', 'cli-browser', 'web'],
  ['apps/agent-app', 'desktop', 'renderer'],
])('packages only the renderer built for %s without requiring the other build', (workspace, target, folder) => {
  const out = join(root, workspace, 'dist', folder);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'old.js'), 'stale');
  build(target);
  const result = stage(workspace);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(out, 'assets/app.js'), 'utf8')).toBe(target);
  expect(readFileSync(join(out, 'app-sandbox.html'), 'utf8')).toBe('sandbox');
  expect(existsSync(join(out, 'old.js'))).toBe(false);
});

it('refuses mixed and incomplete builds before replacing a working renderer', () => {
  const out = join(root, 'apps/agent-app/dist/renderer');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'index.html'), 'working');
  build('desktop', 'cli-browser');
  expect(stage('apps/agent-app').status).toBe(1);
  build('desktop');
  rmSync(join(producer, 'dist/desktop/app-sandbox.html'));
  expect(stage('apps/agent-app').status).toBe(1);
  expect(readFileSync(join(out, 'index.html'), 'utf8')).toBe('working');
});

it.each(['apps/assistant', 'apps/agent-desk', 'apps/agent-web', 'apps/personal-agent'])(
  'does not ship the local clients in %s',
  (workspace) => {
    build('desktop');
    build('cli-browser');
    expect(stage(workspace).status).toBe(1);
    expect(existsSync(join(root, workspace, 'dist'))).toBe(false);
  },
);
