import { copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { createBuiltInBinaryEnvironment } from './helpers/product-runtime.js';
import { endSourceRuns, runSource, SOURCE_CLI } from './helpers/source-run.js';

afterEach(endSourceRuns);

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'direct-program-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const cwd = join(root, 'workspace');
  const bin = join(home, '.local', 'bin');
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  mkdirSync(cwd);
  mkdirSync(bin, { recursive: true });
  const state = join(home, 'state');
  const env = createBuiltInBinaryEnvironment(home, {
    PATH: cwd, USERPROFILE: home,
    PRODUCT_USER_STATE_DIR: state, PRODUCT_HTTP_TOKEN: 'host-only',
    ROBOTA_OBSERVER_TOKEN: 'host-only', CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-credential',
  });
  const run = (args: string[], overrides: NodeJS.ProcessEnv = {}) =>
    runSource(process.execPath, [...SOURCE_CLI, 'native', ...args], { cwd, env: { ...env, ...overrides } });
  return { cwd, name, bin, state, run };
}

it('hands the program literal arguments, its login environment and its own exit status', async () => {
  const { bin, cwd, name, state, run } = fixture();
  copyFileSync(process.execPath, join(bin, name));
  const probe = `
    const env = process.env;
    console.log(JSON.stringify({
      login: env.CLAUDE_CODE_OAUTH_TOKEN === 'synthetic-credential',
      private: !!(env.PRODUCT_HTTP_TOKEN || env.ROBOTA_OBSERVER_TOKEN || env.PRODUCT_USER_STATE_DIR),
      cwd: process.cwd(), args: process.argv.slice(1),
    }));
    process.exitCode = 23;
  `;
  const args = ['--help', '-p', 'a "quoted" prompt $(echo no)', '--continue', '--serve'];
  const result = await run(['-e', probe, '--', ...args]);
  expect(result.status, result.stderr).toBe(23);
  expect(JSON.parse(result.stdout)).toEqual({ login: true, private: false, cwd, args });
  expect(result.stderr).not.toContain('synthetic-credential');
  expect(existsSync(join(state, 'settings.json'))).toBe(false);
});

it('refuses a workspace executable even at the front of PATH', async () => {
  const { cwd, name, run } = fixture();
  copyFileSync(process.execPath, join(cwd, name));
  const result = await run(['--version']);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('native installer');
  expect(result.stdout).toBe('');
});

it('does not open a local program under hosted admission', async () => {
  const { bin, name, run } = fixture();
  copyFileSync(process.execPath, join(bin, name));
  const result = await run(['--version'], { PRODUCT_RUNTIME_POSTURE: 'hosted' });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Hosted runtime admission refused');
  expect(result.stdout).toBe('');
});
