import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { assertExecutableUnchanged, verifyExecutable } from '../native-executable.js';
import {
  NATIVE_CREDENTIAL_VARIABLE,
  checkedDestination,
  createNativeLauncher,
  nativeEnvironment,
  sandboxProfile,
} from '../native-process.js';
import { createToolNameMapping } from '../tool-name-mapping.js';
import { FAKE_EXECUTABLE } from './fake-native-runtime.js';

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
        HOME: '/scratch/home',
        CLAUDE_CONFIG_DIR: '/scratch/config',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
        ENABLE_TOOL_SEARCH: 'false',
      });
    } finally {
      delete process.env['NATIVE_BOUNDARY_PROBE'];
    }
  });

  it('sends the credential only over HTTPS or to this machine', () => {
    expect(checkedDestination('p', undefined)).toBeUndefined();
    expect(checkedDestination('p', 'https://models.example')?.host).toBe('models.example');
    expect(checkedDestination('p', 'http://127.0.0.1:8080')?.port).toBe('8080');
    expect(() => checkedDestination('p', 'http://models.example')).toThrow(
      'only over HTTPS or to this machine',
    );
    expect(() => checkedDestination('p', 'https://user:secret@models.example')).toThrow(
      'must not carry credentials',
    );
  });

  it('confines the native process to itself, its scratch directory and the chosen network', () => {
    const profile = sandboxProfile({
      executable: '/opt/native',
      scratch: '/scratch',
      home: '/Users/owner',
      network: 'loopback',
    });
    expect(profile).toContain('(deny file-read* (subpath "/Users/owner"))');
    expect(profile).toContain('(allow process-exec (literal "/opt/native"))');
    expect(profile).toContain('(deny network*)');
    expect(profile).not.toContain('*:443');
    expect(
      sandboxProfile({
        executable: '/opt/native',
        scratch: '/scratch',
        home: '/Users/owner',
        network: 'model-service',
      }),
    ).toContain('(allow network-outbound (remote tcp "*:443"))');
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
      });
      expect(() =>
        launch({ command: '/bin/sh', args: [], env: {}, signal: new AbortController().signal }),
      ).toThrow('a program other than the verified executable');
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
        }),
      ).toThrow('no supported process sandbox');
    },
  );
});
