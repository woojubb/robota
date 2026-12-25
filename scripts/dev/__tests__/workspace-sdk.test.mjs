import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { beforeAll, expect, it } from 'vitest';

const execute = promisify(execFile);
const repo = new URL('../../../', import.meta.url);
const cli = new URL('packages/agent-cli/', repo);
const packageName = (dir) =>
  JSON.parse(readFileSync(new URL('package.json', new URL(dir, repo)), 'utf8')).name;
const sourceResolver = fileURLToPath(new URL('scripts/dev/workspace-sdk.mjs', repo));

const provider = `${packageName('packages/agent-provider/')}/anthropic`;
const stylesheet = `${packageName('packages/agent-ui-web/')}/styles/theme.css`;
const unexported = `${packageName('packages/agent-provider/')}/src/anthropic/index.ts`;

/** What one interpreter started in the CLI package resolves each specifier to. */
async function resolveForCli(specifiers, options = []) {
  const { stdout, stderr } = await execute(
    process.execPath,
    [
      ...options,
      '--input-type=module',
      '--eval',
      `
      const resolved = {};
      for (const specifier of process.argv.slice(1)) {
        try {
          resolved[specifier] = import.meta.resolve(specifier);
        } catch (error) {
          resolved[specifier] = error.code;
        }
      }
      process.stdout.write(JSON.stringify(resolved));
    `,
      ...specifiers,
    ],
    { cwd: cli },
  );
  return { resolved: JSON.parse(stdout), stderr };
}

let published;
let source;
beforeAll(async () => {
  published = await resolveForCli([provider]);
  source = await resolveForCli([provider, stylesheet, unexported], ['--import', sourceResolver]);
});

it('resolves SDK subpaths to source only when opted in', () => {
  expect(published.stderr).toBe('');
  expect(published.resolved[provider]).toContain('/node_modules/');
  expect(source.stderr).toBe('');
  expect(source.resolved[provider]).toBe(
    new URL('packages/agent-provider/src/anthropic/index.ts', repo).href,
  );
});

it('resolves an entry without a source condition to its own file in the checkout', () => {
  expect(source.resolved[stylesheet]).toBe(
    new URL('packages/agent-ui-web/src/styles/theme.css', repo).href,
  );
});

it('preserves export restrictions in source mode', () => {
  expect(source.resolved[unexported]).toBe('ERR_PACKAGE_PATH_NOT_EXPORTED');
});

it('shares SDK state between ES imports and CommonJS requires', async () => {
  const tsx = fileURLToPath(new URL('node_modules/tsx/dist/esm/index.mjs', repo));
  // The keyring imports only Node built-ins, so one instance is proved without transpiling a large SDK.
  const { stderr } = await execute(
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
      import { fileURLToPath } from 'node:url';
      const [keyring, replay, replaySource] = process.argv.slice(1);
      const require = createRequire(import.meta.url);
      const { KeyringError } = await import(keyring);
      assert.equal(typeof KeyringError, 'function');
      assert.strictEqual(require(keyring).KeyringError, KeyringError);
      assert.equal(require.resolve(replay), fileURLToPath(replaySource));
    `,
      packageName('packages/agent-keyring/'),
      packageName('packages/agent-provider-replay/'),
      new URL('packages/agent-provider-replay/src/index.ts', repo).href,
    ],
    { cwd: cli },
  );
  expect(stderr).toBe('');
});
