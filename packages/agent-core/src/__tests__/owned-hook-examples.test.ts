import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const cases = [
  ['hook-block-demo.mjs', ['"blocked": true', 'Bash tool blocked: dangerous command detected']],
  [
    'hook-json-response-demo.mjs',
    [
      'Security policy violation',
      '"permissionDecision": "deny"',
      'User has elevated permissions today.',
    ],
  ],
  ['hook-permission-mode-demo.mjs', ['hook stdout: "default"', 'hook stdout: "bypassPermissions"']],
  [
    'hook-timeout-demo.mjs',
    ['DEFAULT_TIMEOUT_SECONDS = 600', '"kind": "timeout"', 'hook completed'],
  ],
] as const;

/** Runs a demo on the source instead of the last build, its hooks in `/bin/sh` and not the login shell. */
function runDemo(script: string, cwd: string): string {
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  return execFileSync(process.execPath, ['--import', tsx, '--conditions=source', script], {
    cwd,
    encoding: 'utf8',
    env: process.platform === 'win32' ? process.env : { ...process.env, SHELL: '/bin/sh' },
    timeout: 15000,
  });
}

describe('owner-local hook commands', () => {
  it.each(cases)(
    '%s preserves actual hook observations from the owner cwd',
    (name, observations) => {
      const output = runDemo(`examples/${name}`, packageRoot);
      for (const observation of observations) expect(output).toContain(observation);
      expect(output).toContain('PASS');
      expect(output).not.toContain('NO ✗');
    },
    20000,
  );

  it('resolves timeout runtime and inspected source independently of caller cwd', () => {
    const script = fileURLToPath(new URL('../../examples/hook-timeout-demo.mjs', import.meta.url));
    const output = runDemo(script, fileURLToPath(new URL('./', import.meta.url)));
    expect(output).toContain('DEFAULT_TIMEOUT_SECONDS = 600');
    expect(output).toContain('"kind": "timeout"');
    expect(output).toContain('PASS');
  }, 20000);
});
