import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { assertExecutableUnchanged, verifyExecutable } from '../native-executable.js';
import {
  NATIVE_CREDENTIAL_VARIABLE,
  checkedDestination,
  createNativeLauncher,
  killProcessTree,
  nativeEnvironment,
  sandboxProfile,
} from '../native-process.js';
import {
  BRIDGE_FILE,
  BRIDGE_SOURCE,
  INSTALL_LOCK,
  INSTALL_MANIFEST,
  loadNativeRuntime,
  verifyInstallRoot,
} from '../native-root.js';
import { createToolNameMapping } from '../tool-name-mapping.js';
import { FAKE_EXECUTABLE } from './fake-native-runtime.js';

it('keeps the native SDK out of the workspace dependency graph', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
  ) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const names = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
  expect(names.filter((name) => name.startsWith('@anthropic-ai/'))).toEqual([]);
  // The install manifest is the one place the pinned SDK is named.
  expect(INSTALL_MANIFEST).toMatchObject({
    dependencies: { '@anthropic-ai/claude-agent-sdk': '0.3.329' },
  });
});

// The owner-only check reads POSIX permission bits, which Windows does not report, and the provider
// refuses every platform without its process sandbox anyway, so the root is never used there.
describe.skipIf(process.platform === 'win32')('native runtime install root', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'native-root-test-'));
    chmodSync(root, 0o700);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('refuses a missing root with the fact and appends only the entry hint', async () => {
    const hints = { missingRoot: 'name one', notInstalled: (dir: string) => `install ${dir}` };
    await expect(loadNativeRuntime('p', undefined)).rejects.toThrow(
      /^Managed execution is not available for provider p: no native runtime root is configured$/u,
    );
    await expect(loadNativeRuntime('p', undefined, hints)).rejects.toThrow(
      'no native runtime root is configured; name one',
    );
    const absent = join(root, 'absent');
    await expect(loadNativeRuntime('p', absent)).rejects.toThrow(
      new RegExp(`does not exist$`, 'u'),
    );
    await expect(loadNativeRuntime('p', absent, hints)).rejects.toThrow(
      `does not exist; install ${absent}`,
    );
    expect(() => verifyInstallRoot('p', 'relative/root')).toThrow('is not an absolute path');
  });

  it('refuses a root that was not installed from the committed manifest', () => {
    expect(() => verifyInstallRoot('p', root)).toThrow('is not installed');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: {} }));
    expect(() => verifyInstallRoot('p', root)).toThrow('holds a different manifest');
    writeFileSync(join(root, 'package.json'), JSON.stringify(INSTALL_MANIFEST));
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify(INSTALL_LOCK));
    writeFileSync(join(root, BRIDGE_FILE), `${BRIDGE_SOURCE}export const extra = 1;\n`);
    expect(() => verifyInstallRoot('p', root)).toThrow('holds a different bridge module');
    writeFileSync(join(root, BRIDGE_FILE), BRIDGE_SOURCE);
    // npm's own record of what it installed must carry the committed versions and integrity.
    expect(() => verifyInstallRoot('p', root)).toThrow('is not installed');
  });

  it('refuses a root other users can write', () => {
    chmodSync(root, 0o770);
    expect(() => verifyInstallRoot('p', root)).toThrow('is writable by other users');
  });
});

const schema = (name: string) => ({
  name,
  description: name,
  parameters: { type: 'object' as const, properties: {} },
});

describe('tool name mapping', () => {
  it('maps host names to native names one to one and back', () => {
    const mapping = createToolNameMapping('p', [
      schema('Read'),
      schema('mcp__docs__search'),
      schema('web.fetch'),
    ]);
    expect(mapping.entries.map((entry) => entry.native)).toEqual([
      'mcp__host__Read',
      'mcp__host__mcp__docs__search',
      'mcp__host__web_fetch',
    ]);
    expect(mapping.byNative('mcp__host__web_fetch')?.host).toBe('web.fetch');
    expect(mapping.byServer('web_fetch')?.host).toBe('web.fetch');
    expect(mapping.byNative('Read')).toBeUndefined();
  });

  it('refuses collisions, duplicates and names beyond the model limit', () => {
    expect(() => createToolNameMapping('p', [schema('a.b'), schema('a_b')])).toThrow(
      'map to one native name',
    );
    expect(() => createToolNameMapping('p', [schema('Tool'), schema('tool')])).toThrow(
      'map to one native name',
    );
    expect(() => createToolNameMapping('p', [schema('x'), schema('x')])).toThrow('offered twice');
    expect(() => createToolNameMapping('p', [schema('n'.repeat(60))])).toThrow(
      "within the model's limit",
    );
  });
});

describe('native executable verification', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'native-executable-test-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  it('accepts only the pinned checksum and refuses a file changed after verification', async () => {
    const path = join(directory, 'native');
    writeFileSync(path, 'pinned bytes');
    const sha256 = createHash('sha256').update('pinned bytes').digest('hex');
    await expect(
      verifyExecutable('p', path, { version: '1', sha256: '0'.repeat(64) }, 'test'),
    ).rejects.toThrow('does not match the pinned 1 checksum');
    const verified = await verifyExecutable('p', path, { version: '1', sha256 }, 'test');
    expect(() => assertExecutableUnchanged('p', verified)).not.toThrow();
    writeFileSync(path, 'replaced bytes, longer');
    expect(() => assertExecutableUnchanged('p', verified)).toThrow('changed after it was verified');
  });
});

describe('native process boundary', () => {
  it('builds the native environment from nothing and leaves the credential out of it', () => {
    process.env['NATIVE_BOUNDARY_PROBE'] = 'host-only';
    try {
      const environment = nativeEnvironment({
        scratch: '/scratch',
        destination: new URL('http://127.0.0.1:9/'),
      });
      expect(environment).not.toHaveProperty('NATIVE_BOUNDARY_PROBE');
      expect(environment).not.toHaveProperty(NATIVE_CREDENTIAL_VARIABLE);
      expect(environment).toMatchObject({
        HOME: join('/scratch', 'home'),
        CLAUDE_CONFIG_DIR: join('/scratch', 'config'),
        TMPDIR: join('/scratch', 'tmp'),
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
        ENABLE_TOOL_SEARCH: 'false',
      });
    } finally {
      delete process.env['NATIVE_BOUNDARY_PROBE'];
    }
  });

  it('binds the model service credential to the official HTTPS root', () => {
    expect(checkedDestination('p', undefined)).toBeUndefined();
    for (const endpoint of ['https://api.anthropic.com', 'https://api.anthropic.com/'])
      expect(checkedDestination('p', endpoint)?.href).toBe('https://api.anthropic.com/');
  });

  it.each([
    'https://models.example/',
    'https://api.anthropic.com:443/',
    'https://API.anthropic.com/',
    'https://api.anthropic.com./',
    'https://api.anthropic.com/v1',
    'https://api.anthropic.com/?region=other',
    'https://api.anthropic.com/#',
    'https://user:fixture@api.anthropic.com/',
    'https://api.anthropic.com@models.example/',
    'http://api.anthropic.com/',
    'http://127.0.0.1:8080',
  ])('refuses the model service destination %s', (endpoint) => {
    expect(() => checkedDestination('p', endpoint)).toThrow(
      'the native model service requires https://api.anthropic.com/ or no base URL',
    );
  });

  it('binds the trusted constructor loopback mode to an explicit local HTTP root', () => {
    expect(checkedDestination('p', 'http://127.0.0.1:8080', 'loopback')?.port).toBe('8080');
    expect(checkedDestination('p', 'http://[::1]:8080/', 'loopback')?.hostname).toBe('[::1]');
  });

  it.each([
    undefined,
    'http://localhost:8080/',
    'http://127.1:8080/',
    'http://2130706433:8080/',
    'http://127.0.0.1/',
    'http://127.0.0.1:80/',
    'http://127.0.0.1:0/',
    'http://127.0.0.1:8080/v1',
    'http://127.0.0.1:8080/?',
    'http://127.0.0.1:8080/#',
    'http://user:fixture@127.0.0.1:8080/',
    ' http://127.0.0.1:8080/',
    'https://127.0.0.1:8080/',
    'https://api.anthropic.com/',
  ])('refuses the loopback destination %s', (endpoint) => {
    expect(() => checkedDestination('p', endpoint, 'loopback')).toThrow(
      'use an HTTP loopback IP root with an explicit test port',
    );
  });

  it('confines the native process to itself, its scratch directory and the chosen network', () => {
    const input = {
      executable: '/opt/native',
      scratch: '/tmp-user/scratch',
      home: '/Users/owner',
      temporary: '/tmp-user',
    };
    const profile = sandboxProfile({ ...input, network: 'loopback' });
    expect(profile).toContain('(deny file-read* (subpath "/Users/owner") (subpath "/tmp-user"))');
    expect(profile).toContain(
      '(allow file-read* (literal "/opt/native") (subpath "/tmp-user/scratch"))',
    );
    expect(profile).toContain('(allow process-exec (literal "/opt/native"))');
    for (const service of [
      'com.apple.SecurityServer',
      'com.apple.coreservices.launchservicesd',
      'com.apple.coreservices.appleevents',
      String.raw`^com\.apple\.lsd\.`,
      String.raw`^com\.apple\.pasteboard\.`,
    ])
      expect(profile).toContain(service);
    expect(profile).toContain('(deny network*)');
    expect(profile).not.toContain('*:443');
    expect(sandboxProfile({ ...input, network: 'model-service' })).toContain(
      '(allow network-outbound (remote tcp "*:443"))',
    );
  });

  it.skipIf(process.platform !== 'darwin')(
    'refuses to start any program but the verified executable',
    () => {
      const launch = createNativeLauncher({
        provider: 'p',
        executable: FAKE_EXECUTABLE,
        scratch: tmpdir(),
        network: 'loopback',
        credential: 'synthetic',
        terminate: new AbortController().signal,
      });
      expect(() =>
        launch({ command: '/bin/sh', args: [], env: {}, signal: new AbortController().signal }),
      ).toThrow('a program other than the verified executable');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'kills a process and everything it started at once',
    async () => {
      // A process that starts one of its own and reports that one's pid.
      const parent = spawn(
        process.execPath,
        [
          '-e',
          [
            "const { spawn } = require('node:child_process');",
            "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
            "process.stdout.write(child.pid + '\\n');",
            'setInterval(() => {}, 1000);',
          ].join('\n'),
        ],
        { stdio: ['ignore', 'pipe', 'ignore'] },
      );
      const descendant = Number(
        await new Promise<string>((resolve) =>
          parent.stdout.once('data', (chunk) => resolve(String(chunk))),
        ),
      );
      const exited = new Promise((resolve) =>
        parent.once('exit', (_code, signal) => resolve(signal)),
      );
      killProcessTree(parent);
      expect(await exited).toBe('SIGKILL');
      // Gone, or a zombie its new parent has yet to reap.
      const running = (): boolean => {
        const state = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(descendant)], {
          encoding: 'utf8',
        });
        return state.status === 0 && !state.stdout.trim().startsWith('Z');
      };
      for (let attempt = 0; attempt < 50 && running(); attempt += 1)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(running()).toBe(false);
    },
  );

  it.skipIf(process.platform === 'darwin')(
    'refuses to start where no process sandbox is supported',
    () => {
      expect(() =>
        createNativeLauncher({
          provider: 'p',
          executable: FAKE_EXECUTABLE,
          scratch: tmpdir(),
          network: 'loopback',
          credential: 'x',
          terminate: new AbortController().signal,
        }),
      ).toThrow('no supported process sandbox');
    },
  );
});
