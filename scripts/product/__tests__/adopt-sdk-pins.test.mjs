import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { expect, it } from 'vitest';

import { releasedSdkVersions, updateSdkAliases } from '../adopt-sdk-pins.mjs';

it('updates only compatible exact aliases for packages bumped in the selected release', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'sdk-pin-plan-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const put = (leaf, version, privatePackage = false) => {
    const dir = path.join(root, 'packages', leaf);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: '@robota-sdk/' + leaf,
        version,
        private: privatePackage,
      }),
    );
  };
  const commit = () => {
    git('add', 'packages');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      'commit',
      '-qm',
      'Fixture release',
    );
    return git('rev-parse', 'HEAD');
  };

  try {
    git('init', '-q');
    put('agent-core', '3.1.0');
    put('agent-provider', '3.0.0');
    put('agent-private', '3.0.0', true);
    put('agent-cli', '5.0.0');
    const before = commit();
    put('agent-core', '3.1.1');
    put('agent-private', '3.1.0', true);
    put('agent-cli', '5.0.1');
    const after = commit();

    const versions = releasedSdkVersions(root, before, after);
    expect([...versions]).toEqual([['@robota-sdk/agent-core', '3.1.1']]);
    const manifest = {
      dependencies: {
        core: 'npm:@robota-sdk/agent-core@3.1.0',
        newer: 'npm:@robota-sdk/agent-core@3.2.0',
        range: 'npm:@robota-sdk/agent-core@^3.0.0',
        workspace: 'workspace:^',
        provider: 'npm:@robota-sdk/agent-provider@3.0.0',
      },
    };
    expect(updateSdkAliases(manifest, versions)).toEqual([
      {
        name: 'core',
        from: 'npm:@robota-sdk/agent-core@3.1.0',
        to: 'npm:@robota-sdk/agent-core@3.1.1',
      },
    ]);
    expect(manifest.dependencies).toMatchObject({
      core: 'npm:@robota-sdk/agent-core@3.1.1',
      newer: 'npm:@robota-sdk/agent-core@3.2.0',
      range: 'npm:@robota-sdk/agent-core@^3.0.0',
      workspace: 'workspace:^',
      provider: 'npm:@robota-sdk/agent-provider@3.0.0',
    });
    expect(updateSdkAliases(manifest, versions)).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
