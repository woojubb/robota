import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const repo = new URL('../../../', import.meta.url);
const cli = new URL('packages/agent-cli/', repo);
const provider = new URL('packages/agent-provider/', repo);
const name = JSON.parse(readFileSync(new URL('package.json', provider), 'utf8')).name;
const sourceResolver = fileURLToPath(new URL('scripts/dev/workspace-sdk.mjs', repo));

function resolveForCli(specifier, source) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      ...(source ? ['--import', sourceResolver] : []),
      '--input-type=module',
      '--eval',
      'process.stdout.write(import.meta.resolve(process.argv[1]));',
      specifier,
    ],
    { cwd: cli, encoding: 'utf8', timeout: 10_000 },
  );
  return { status, stdout, stderr };
}

it('resolves SDK subpaths to source only when opted in', () => {
  const specifier = `${name}/anthropic`;
  const published = resolveForCli(specifier, false);
  expect(published.stderr).toBe('');
  expect(published.stdout).toContain('/node_modules/');
  expect(resolveForCli(specifier, true)).toEqual({
    status: 0,
    stdout: new URL('src/anthropic/index.ts', provider).href,
    stderr: '',
  });
});

it('resolves an entry without a source condition to its own file in the checkout', () => {
  const web = new URL('packages/agent-ui-web/', repo);
  const { name: ui } = JSON.parse(readFileSync(new URL('package.json', web), 'utf8'));
  const { stdout } = resolveForCli(`${ui}/styles/theme.css`, true);
  expect(stdout).toBe(new URL('src/styles/theme.css', web).href);
});

it('preserves export restrictions in source mode', () => {
  const result = resolveForCli(`${name}/src/anthropic/index.ts`, true);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('ERR_PACKAGE_PATH_NOT_EXPORTED');
});

it('shares SDK state between ES imports and the CommonJS replay loader', () => {
  const tsx = fileURLToPath(new URL('node_modules/tsx/dist/esm/index.mjs', repo));
  const core = JSON.parse(
    readFileSync(new URL('packages/agent-core/package.json', repo), 'utf8'),
  ).name;
  const replay = JSON.parse(
    readFileSync(new URL('packages/agent-provider-replay/package.json', repo), 'utf8'),
  ).name;
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      tsx,
      '--import',
      sourceResolver,
      '--conditions=product-source',
      '--input-type=module',
      '--eval',
      `
      import assert from 'node:assert/strict';
      import { createRequire } from 'node:module';
      const [core, replay] = process.argv.slice(1);
      const require = createRequire(import.meta.url);
      const { Robota } = await import(core);
      assert.equal(typeof require(replay).createReplayProviderFromNodeLogFile, 'function');
      assert.strictEqual(require(core).Robota, Robota);
    `,
      core,
      replay,
    ],
    { cwd: cli, encoding: 'utf8', timeout: 10_000 },
  );
  expect(result.stderr).toBe('');
  expect(result.status).toBe(0);
});
