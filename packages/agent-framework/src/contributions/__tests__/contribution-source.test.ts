import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createWorkspaceProjectContributionSource } from '../index.js';
import { createNodeHostContributionSource } from '../node-host-contribution-source.js';
import { linkDirectory } from '../../testing/directory-link.js';
import { canLinkFiles } from '../../testing/host-capabilities.js';
import { createTrustedProjectAccessFixture } from '../../testing/trusted-project-state-fixture.js';
import { getWorkspaceProjectReader } from '../../workspace-trust/index.js';

describe('contribution sources', () => {
  const scratchDirectories: string[] = [];

  function scratchDirectory(): string {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'contribution-source-')));
    scratchDirectories.push(directory);
    return directory;
  }

  afterEach(() => {
    for (const directory of scratchDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps explicitly named host content distinct from authority-backed project content', async () => {
    const hostRoot = scratchDirectory();
    const projectRoot = scratchDirectory();
    mkdirSync(join(hostRoot, 'docs'));
    mkdirSync(join(projectRoot, 'docs'));
    writeFileSync(join(hostRoot, 'docs', 'source.md'), 'host');
    writeFileSync(join(projectRoot, 'docs', 'source.md'), 'project');

    const access = await createTrustedProjectAccessFixture(projectRoot);
    if (access.status !== 'trusted') throw new Error('Expected trusted fixture access.');
    const host = createNodeHostContributionSource(hostRoot);
    const project = createWorkspaceProjectContributionSource(
      getWorkspaceProjectReader(access.authority),
    );

    expect(host.kind).toBe('host');
    expect(host.readText('docs/source.md', 'test host content')).toBe('host');
    expect(project.kind).toBe('project');
    expect(project.readText('docs/source.md', 'test project content')).toBe('project');
    expect(() => project.readText('../source.md', 'test escape')).toThrowError(/Project reads/);
  });

  it.skipIf(!canLinkFiles())(
    'does not follow a link to a file outside an explicit host root (where the host lets this account link one)',
    () => {
      const hostRoot = scratchDirectory();
      const outsideRoot = scratchDirectory();
      writeFileSync(join(outsideRoot, 'secret.md'), 'outside secret');
      symlinkSync(join(outsideRoot, 'secret.md'), join(hostRoot, 'linked-file.md'));
      const host = createNodeHostContributionSource(hostRoot);

      expect(host.inspectKind('linked-file.md', 'inspect host link')).toBe('link');
      expect(() => host.readText('linked-file.md', 'read host link')).toThrow(/unsafe path entry/i);
    },
  );

  it('does not follow a link to a directory outside an explicit host root', () => {
    const hostRoot = scratchDirectory();
    const outsideRoot = scratchDirectory();
    writeFileSync(join(outsideRoot, 'secret.md'), 'outside secret');
    linkDirectory(outsideRoot, join(hostRoot, 'linked-directory'));
    const host = createNodeHostContributionSource(hostRoot);

    expect(host.inspectKind('linked-directory', 'inspect host link')).toBe('link');
    expect(() => host.readText('linked-directory/secret.md', 'read through host link')).toThrow(
      /unsafe path entry/i,
    );
    // Both refuse a link; Windows lists from a stable handle and words the refusal as that failure.
    expect(() => host.listDirectory('linked-directory', 'list host link')).toThrow(
      process.platform === 'win32' ? /stable handle/i : /links/i,
    );
  });

  it('allows an explicit host root to appear after source composition', () => {
    const hostRoot = join(scratchDirectory(), 'not-created-yet');
    const host = createNodeHostContributionSource(hostRoot);

    expect(host.readText('late.md', 'read absent host root')).toBeUndefined();
    expect(host.listDirectory('', 'list absent host root')).toEqual([]);
    mkdirSync(hostRoot);
    writeFileSync(join(hostRoot, 'late.md'), 'late content');
    expect(host.readText('late.md', 'read late host content')).toBe('late content');
  });

  it('rejects an empty explicit host root instead of deriving process cwd authority', () => {
    expect(() => createNodeHostContributionSource('')).toThrow(/root/i);
    expect(() => createNodeHostContributionSource('   ')).toThrow(/root/i);
  });
});
