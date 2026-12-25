import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ownerOnlyGuarantee } from '@robota-sdk/agent-core/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceTrustService } from './index.js';
import {
  createNodeWorkspaceIdentityResolver,
  createNodeWorkspaceTrustStore,
  recordsBirthTimes,
  repositoryKey,
} from './node-host-workspace-trust.js';
import { createNodeWorkspaceProjectFiles } from './node-project-files.js';
import { linkDirectory } from '../testing/directory-link.js';

import type { IRepositoryKeySource } from './node-host-workspace-trust.js';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, execFileSync: vi.fn(actual.execFileSync) };
});

const roots: string[] = [];

function tempRoot(prefix: string): string {
  // The native form, as the resolver reports it: a Windows temp directory is spelled with an 8.3
  // short name (`RUNNER~1`) until it is resolved.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

function gitInit(root: string): void {
  execFileSync('git', ['init', '--quiet', root], { stdio: 'ignore' });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Node host workspace trust', () => {
  it('resolves a relative Git environment from the requested working directory', () => {
    const root = tempRoot('agent-workspace-relative-git-');
    gitInit(root);
    const nested = join(root, 'nested');
    mkdirSync(nested);
    const oldDir = process.env['GIT_DIR'];
    const oldWorkTree = process.env['GIT_WORK_TREE'];
    process.env['GIT_DIR'] = join('..', '.git');
    process.env['GIT_WORK_TREE'] = '..';
    try {
      const identity = createNodeWorkspaceIdentityResolver().resolve(nested);
      expect(identity.worktreeRoot).toBe(realpathSync.native(root));
    } finally {
      if (oldDir === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = oldDir;
      if (oldWorkTree === undefined) delete process.env['GIT_WORK_TREE'];
      else process.env['GIT_WORK_TREE'] = oldWorkTree;
    }
  });

  it('does not apply a trust grant to another relative Git directory', async () => {
    const root = tempRoot('agent-workspace-separate-git-');
    const nested = join(root, 'nested');
    mkdirSync(nested);
    execFileSync('git', ['init', '--bare', '--quiet', join(root, 'relgit')]);
    execFileSync('git', ['init', '--bare', '--quiet', join(nested, 'relgit')]);
    const store = createNodeWorkspaceTrustStore(
      join(tempRoot('agent-workspace-separate-store-'), 'trust.json'),
    );
    const service = new WorkspaceTrustService({
      identityResolver: createNodeWorkspaceIdentityResolver(),
      store,
      projectFiles: createNodeWorkspaceProjectFiles(),
    });
    const oldDir = process.env['GIT_DIR'];
    const oldWorkTree = process.env['GIT_WORK_TREE'];
    process.env['GIT_DIR'] = 'relgit';
    process.env['GIT_WORK_TREE'] = root;
    try {
      expect(await service.grant(root)).toMatchObject({ status: 'trusted' });
      expect(await service.inspect(nested)).toMatchObject({ status: 'restricted' });
    } finally {
      if (oldDir === undefined) delete process.env['GIT_DIR'];
      else process.env['GIT_DIR'] = oldDir;
      if (oldWorkTree === undefined) delete process.env['GIT_WORK_TREE'];
      else process.env['GIT_WORK_TREE'] = oldWorkTree;
    }
  });

  it('keeps the same trusted identity when Git returns another spelling for the worktree root', async () => {
    const root = tempRoot('agent-workspace-canonical-');
    gitInit(root);
    const resolver = createNodeWorkspaceIdentityResolver();
    const identity = resolver.resolve(root);
    const canonicalIdentity = resolver.resolve(identity.worktreeRoot);
    expect(canonicalIdentity).toEqual(identity);

    const store = createNodeWorkspaceTrustStore(
      join(tempRoot('agent-workspace-grant-'), 'trust.json'),
    );
    const service = new WorkspaceTrustService({
      identityResolver: resolver,
      store,
      projectFiles: createNodeWorkspaceProjectFiles(),
    });
    expect(await service.grant(root)).toMatchObject({ status: 'trusted', identity });
    expect(await service.inspect(identity.worktreeRoot)).toMatchObject({
      status: 'trusted',
      identity,
    });
  });

  it('asks git once for an identity', () => {
    const root = tempRoot('agent-workspace-one-git-');
    gitInit(root);
    vi.mocked(execFileSync).mockClear();
    expect(createNodeWorkspaceIdentityResolver().resolve(root).worktreeRoot).toBe(root);
    expect(execFileSync).toHaveBeenCalledOnce();
  });

  // Windows drops a space at the end of a name.
  it.skipIf(process.platform === 'win32')(
    'does not take a folder whose name ends in a space for the one beside it',
    () => {
      const root = tempRoot('agent-workspace-space-');
      for (const name of ['one', 'one ']) {
        mkdirSync(join(root, name));
        gitInit(join(root, name));
      }
      const resolver = createNodeWorkspaceIdentityResolver();
      expect(resolver.resolve(join(root, 'one ')).worktreeRoot).toBe(join(root, 'one '));
      expect(resolver.resolve(join(root, 'one ')).repositoryKey).not.toBe(
        resolver.resolve(join(root, 'one')).repositoryKey,
      );
    },
  );

  // Windows has no name with a line break.
  it.skipIf(process.platform === 'win32')(
    'names no identity for a path with a line break, whose end git does not tell',
    () => {
      const root = join(tempRoot('agent-workspace-line-break-'), 'one\ntwo');
      mkdirSync(root);
      gitInit(root);
      expect(() => createNodeWorkspaceIdentityResolver().resolve(root)).toThrow(
        /Git workspace identity is unavailable/u,
      );
    },
  );

  it('resolves the same repository identity from a nested working directory', () => {
    const root = tempRoot('agent-workspace-nested-cwd-');
    gitInit(root);
    const nested = join(root, 'packages', 'example');
    mkdirSync(nested, { recursive: true });
    const resolver = createNodeWorkspaceIdentityResolver();

    expect(resolver.resolve(nested)).toEqual(resolver.resolve(root));
  });

  it('uses the canonical Git identity for aliases and grants only the current generation', async () => {
    const root = tempRoot('agent-workspace-trust-');
    gitInit(root);
    const alias = join(tempRoot('agent-workspace-alias-'), 'repo');
    linkDirectory(root, alias);
    const storePath = join(tempRoot('agent-workspace-store-'), 'workspace-trust.json');
    const resolver = createNodeWorkspaceIdentityResolver();
    const store = createNodeWorkspaceTrustStore(storePath);
    const service = new WorkspaceTrustService({
      identityResolver: resolver,
      store,
      projectFiles: createNodeWorkspaceProjectFiles(),
    });

    const identity = resolver.resolve(root);
    expect(resolver.resolve(alias)).toEqual(identity);
    await expect(service.inspect(root)).resolves.toMatchObject({
      status: 'restricted',
      trustState: 'untrusted',
      displayPath: root,
    });

    const granted = await service.grant(alias);
    expect(granted).toMatchObject({ status: 'trusted', identity });
    await expect(service.inspect(root)).resolves.toMatchObject({
      status: 'trusted',
      identity,
    });

    const revoked = await service.revoke(root);
    expect(revoked).toMatchObject({ status: 'restricted', trustState: 'revoked' });
    await expect(service.inspect(alias)).resolves.toMatchObject({
      status: 'restricted',
      trustState: 'revoked',
    });
  });

  it('does not inherit a grant when the repository at the same path is replaced', async () => {
    const root = tempRoot('agent-workspace-replacement-');
    gitInit(root);
    const store = createNodeWorkspaceTrustStore(
      join(tempRoot('agent-workspace-store-'), 'trust.json'),
    );
    const service = new WorkspaceTrustService({
      identityResolver: createNodeWorkspaceIdentityResolver(),
      projectFiles: createNodeWorkspaceProjectFiles(),
      store,
    });

    await service.grant(root);
    const originalKey = createNodeWorkspaceIdentityResolver().resolve(root).repositoryKey;
    rmSync(join(root, '.git'), { recursive: true, force: true });
    gitInit(root);

    const replacement = await service.inspect(root);
    expect(replacement).toMatchObject({ status: 'restricted', trustState: 'untrusted' });
    expect(createNodeWorkspaceIdentityResolver().resolve(root).repositoryKey).not.toBe(originalKey);
  });

  /**
   * The host's own times with the birth time of `commonDir` given: `at-its-change` is a directory made
   * and last changed in one tick of the file system's clock when it is first looked at.
   */
  function keySource(commonDir: string, born: 'at-its-change' | 'none'): IRepositoryKeySource {
    let made: bigint | undefined;
    return {
      recordsBirthTimes: true,
      stat: (path) => {
        const { ino, birthtimeNs, ctimeNs } = statSync(path, { bigint: true });
        if (path !== commonDir) return { ino, birthtimeNs, ctimeNs };
        made ??= ctimeNs;
        return { ino, birthtimeNs: born === 'none' ? 0n : made, ctimeNs };
      },
    };
  }

  it.each([
    ['a birth time', 'at-its-change', /^git:born:/u, { status: 'trusted' }],
    ['no birth time', 'none', /^git:(?!born:)/u, { status: 'restricted', trustState: 'untrusted' }],
  ] as const)(
    'with %s, keys a repository looked at right after it was made as it does later',
    async (_label, born, form, afterwards) => {
      const root = tempRoot('agent-workspace-config-');
      gitInit(root);
      const resolver = createNodeWorkspaceIdentityResolver(
        undefined,
        keySource(join(root, '.git'), born),
      );
      const service = new WorkspaceTrustService({
        identityResolver: resolver,
        projectFiles: createNodeWorkspaceProjectFiles(),
        store: createNodeWorkspaceTrustStore(
          join(tempRoot('agent-workspace-store-'), 'trust.json'),
        ),
      });
      await expect(service.grant(root)).resolves.toMatchObject({ status: 'trusted' });
      expect(resolver.resolve(root).repositoryKey).toMatch(form);

      // git writes a new file and puts it in the place of `.git/config`; `.git` changes with it.
      execFileSync('git', ['-C', root, 'config', 'agent.probe', 'one'], { stdio: 'ignore' });

      expect(resolver.resolve(root).repositoryKey).toMatch(form);
      await expect(service.inspect(root)).resolves.toMatchObject(afterwards);
    },
  );

  it('keys a repository without the device number, which macOS renumbers', () => {
    const root = tempRoot('agent-workspace-device-');
    gitInit(root);
    const key = createNodeWorkspaceIdentityResolver().resolve(root).repositoryKey;
    const device = statSync(join(root, '.git'), { bigint: true }).dev.toString(16);

    expect(key.split(':')).not.toContain(device);
  });

  it('a new grant retires a record left for the same worktree under an earlier key', async () => {
    const root = tempRoot('agent-workspace-rekey-');
    gitInit(root);
    const storePath = join(tempRoot('agent-workspace-store-'), 'trust.json');
    // A grant recorded under the previous key format, which no longer matches this repository.
    writeFileSync(
      storePath,
      JSON.stringify({
        version: 1,
        grants: [
          {
            repositoryKey: `git:100000e:2fa610c:100000e:c311bd0:18d8f41edb880a6d:${join(root, '.git')}`,
            worktreeRoot: root,
            state: 'trusted',
            generation: 1,
          },
        ],
      }),
    );
    const store = createNodeWorkspaceTrustStore(storePath);
    const service = new WorkspaceTrustService({
      identityResolver: createNodeWorkspaceIdentityResolver(),
      projectFiles: createNodeWorkspaceProjectFiles(),
      store,
    });
    await expect(service.inspect(root)).resolves.toMatchObject({ trustState: 'untrusted' });

    await service.grant(root);

    const persisted = JSON.parse(readFileSync(storePath, 'utf8')) as {
      grants: { repositoryKey: string; worktreeRoot: string; state: string }[];
    };
    const trusted = persisted.grants.filter(
      (grant) => grant.worktreeRoot === root && grant.state === 'trusted',
    );
    expect(trusted).toHaveLength(1);
    expect(trusted[0]?.repositoryKey).toBe(
      createNodeWorkspaceIdentityResolver().resolve(root).repositoryKey,
    );
  });

  it('never hands a repository back a generation, when another held its root in between', async () => {
    // Approvals (project MCP servers) match on the generation, so one revoked must never recur.
    const storePath = join(tempRoot('agent-workspace-store-'), 'trust.json');
    const store = createNodeWorkspaceTrustStore(storePath);
    const root = tempRoot('agent-workspace-shared-root-');
    const first = { repositoryKey: 'git:born:1:1:first', worktreeRoot: root, displayPath: root };
    const second = { repositoryKey: 'git:born:2:2:second', worktreeRoot: root, displayPath: root };

    await store.grant(first, 0); // generation 1: an approval recorded here
    await store.revoke(first, 1); // generation 2: that approval is dead
    await store.grant(second, 0); // another repository takes the root
    const back = await store.grant(first, (await store.inspect(first)).generation);

    expect(back.generation).toBeGreaterThan(2);
  });

  it('retires a trusted record at the root when another repository is granted there', async () => {
    const storePath = join(tempRoot('agent-workspace-store-'), 'trust.json');
    const store = createNodeWorkspaceTrustStore(storePath);
    const root = tempRoot('agent-workspace-shared-root-');
    const first = { repositoryKey: 'git:born:1:1:first', worktreeRoot: root, displayPath: root };
    const second = { repositoryKey: 'git:born:2:2:second', worktreeRoot: root, displayPath: root };

    await store.grant(first, 0);
    await store.grant(second, 0);

    await expect(store.inspect(first)).resolves.toMatchObject({ state: 'revoked', generation: 2 });
    await expect(store.inspect(second)).resolves.toMatchObject({ state: 'trusted', generation: 1 });
  });

  it('resolves nested repositories independently and distinguishes linked worktrees', () => {
    const outer = tempRoot('agent-workspace-outer-');
    const nested = join(outer, 'nested');
    mkdirSync(nested);
    gitInit(outer);
    gitInit(nested);
    const resolver = createNodeWorkspaceIdentityResolver();
    const outerIdentity = resolver.resolve(outer);
    const nestedIdentity = resolver.resolve(nested);
    expect(nestedIdentity.worktreeRoot).toBe(nested);
    expect(nestedIdentity.repositoryKey).not.toBe(outerIdentity.repositoryKey);

    const parent = tempRoot('agent-workspace-worktrees-');
    const main = join(parent, 'main');
    const linked = join(parent, 'linked');
    mkdirSync(main);
    gitInit(main);
    writeFileSync(join(main, 'README.md'), 'worktree fixture', 'utf8');
    execFileSync('git', ['-C', main, 'add', 'README.md'], { stdio: 'ignore' });
    execFileSync(
      'git',
      [
        '-C',
        main,
        '-c',
        'user.name=ConversationAgent Test',
        '-c',
        'user.email=test@example.invalid',
        'commit',
        '--quiet',
        '-m',
        'fixture',
      ],
      { stdio: 'ignore' },
    );
    execFileSync('git', ['-C', main, 'worktree', 'add', '--quiet', linked], { stdio: 'ignore' });
    const mainIdentity = resolver.resolve(main);
    const linkedIdentity = resolver.resolve(linked);
    expect(linkedIdentity.repositoryKey).toBe(mainIdentity.repositoryKey);
    expect(linkedIdentity.worktreeRoot).not.toBe(mainIdentity.worktreeRoot);
  });

  it('rejects non-Git paths and corrupt or group-readable trust stores', async () => {
    const root = tempRoot('agent-workspace-non-git-');
    const resolver = createNodeWorkspaceIdentityResolver();
    expect(() => resolver.resolve(root)).toThrow(/Git workspace identity/i);

    const storeRoot = tempRoot('agent-workspace-store-');
    const storePath = join(storeRoot, 'trust.json');
    writeFileSync(storePath, '{not-json', 'utf8');
    chmodSync(storePath, 0o644);
    const store = createNodeWorkspaceTrustStore(storePath);
    const identity = {
      repositoryKey: 'git:fixture',
      displayPath: root,
      worktreeRoot: root,
    };
    await expect(store.inspect(identity)).rejects.toThrow(/corrupt|invalid/i);
    expect(readFileSync(storePath, 'utf8')).toContain('not-json');
  });

  it('keeps the persistent store owner-only and supports a clean restart', async () => {
    const root = tempRoot('agent-workspace-persist-');
    gitInit(root);
    const storeRoot = tempRoot('agent-workspace-store-');
    const storePath = join(storeRoot, 'trust.json');
    const resolver = createNodeWorkspaceIdentityResolver();
    const identity = resolver.resolve(root);
    await expect(
      new WorkspaceTrustService({
        identityResolver: resolver,
        projectFiles: createNodeWorkspaceProjectFiles(),
        store: createNodeWorkspaceTrustStore(storePath),
      }).grant(root),
    ).resolves.toMatchObject({ status: 'trusted' });

    expect(readFileSync(storePath, 'utf8')).toContain('"version": 1');
    // Mode bits are the owner-only claim on POSIX; Windows keeps the store private through the
    // inherited ACL of the user's profile and `chmod` cannot express it.
    if (ownerOnlyGuarantee() === 'posix-mode') expect(statSync(storePath).mode & 0o777).toBe(0o600);
    else expect(ownerOnlyGuarantee()).toBe('windows-acl');
    await expect(createNodeWorkspaceTrustStore(storePath).inspect(identity)).resolves.toMatchObject(
      {
        state: 'trusted',
        generation: 1,
      },
    );
  });

  it.skipIf(process.platform === 'win32')(
    'reads a group-readable store as it is when told not to tighten it, and tightens it otherwise',
    async () => {
      const root = tempRoot('agent-workspace-readonly-');
      gitInit(root);
      const storeRoot = tempRoot('agent-workspace-store-');
      const storePath = join(storeRoot, 'trust.json');
      const resolver = createNodeWorkspaceIdentityResolver();
      await new WorkspaceTrustService({
        identityResolver: resolver,
        projectFiles: createNodeWorkspaceProjectFiles(),
        store: createNodeWorkspaceTrustStore(storePath),
      }).grant(root);
      chmodSync(storePath, 0o644);

      const readOnly = createNodeWorkspaceTrustStore(storePath, { tightenOnRead: false });
      await expect(readOnly.inspect(resolver.resolve(root))).resolves.toMatchObject({
        state: 'trusted',
      });
      await expect(readOnly.listGrants?.()).resolves.toHaveLength(1);
      expect(statSync(storePath).mode & 0o777).toBe(0o644);

      await createNodeWorkspaceTrustStore(storePath).listGrants?.();
      expect(statSync(storePath).mode & 0o777).toBe(0o600);
    },
  );
});

describe('repository key', () => {
  const COMMON = '/w/.git';
  const config = { ino: 0x51n, birthtimeNs: 0x10n, ctimeNs: 0x900n };
  const key = (
    { born, changed = 0x800n, ino = 0x2an }: { born: bigint; changed?: bigint; ino?: bigint },
    { recorded = true, configNow = config } = {},
  ): string =>
    repositoryKey(COMMON, {
      recordsBirthTimes: recorded,
      stat: (path) => (path === COMMON ? { ino, birthtimeNs: born, ctimeNs: changed } : configNow),
    });

  it('uses the directory birth time when the file system records one', () => {
    expect(key({ born: 0x700n })).toBe('git:born:2a:700:/w/.git');
  });

  it('is the same before and after the first change of a directory made in one clock tick', () => {
    const inItsTick = key({ born: 0x700n, changed: 0x700n });
    expect(inItsTick).toBe('git:born:2a:700:/w/.git');
    expect(key({ born: 0x700n, changed: 0x800n })).toBe(inItsTick);
  });

  it.each([
    ['zero', 0n],
    ['negative', -1_000_000_000n],
  ])('falls back to the config file when the birth time is %s', (_label, born) => {
    expect(key({ born })).toBe('git:2a:51:900:/w/.git');
  });

  it('takes a birth time that may be the change time only when it is earlier than the change', () => {
    const substitutes = { recorded: false };
    expect(key({ born: 0x800n }, substitutes)).toBe('git:2a:51:900:/w/.git');
    expect(key({ born: 0x700n }, substitutes)).toBe('git:born:2a:700:/w/.git');
  });

  it.each([
    ['recorded', { born: 0x700n }, { born: 0xa00n, changed: 0xa00n }],
    ['not recorded', { born: 0n }, { born: 0n, changed: 0xa00n }],
  ])(
    'never passes to a repository recreated at the path with the same inode, birth times %s',
    (_label, first, second) => {
      const recreatedConfig = { ino: 0x51n, birthtimeNs: 0xa00n, ctimeNs: 0xa00n };
      expect(key(second, { configNow: recreatedConfig })).not.toBe(key(first));
    },
  );

  it('names no device in the fallback', () => {
    expect(key({ born: 0n }).split(':')).toHaveLength(5);
  });
});

describe('whether a process reports recorded birth times', () => {
  const procfs = (birthtimeNs: bigint) => (path: string) => {
    if (path !== '/proc/self') throw new Error(`unexpected look at ${path}`);
    return { birthtimeNs };
  };
  const noLook = (): never => {
    throw new Error('ENOENT');
  };

  it('is told on Linux from procfs, which keeps none', () => {
    expect(recordsBirthTimes('linux', procfs(0n))).toBe(true);
    // What libuv reports in a process that is refused statx: the change time, for procfs as well.
    expect(recordsBirthTimes('linux', procfs(1_798_180_204_432_857_752n))).toBe(false);
    expect(recordsBirthTimes('linux', noLook)).toBe(false);
  });

  it('is known on macOS and Windows, and nowhere else', () => {
    expect(recordsBirthTimes('darwin', noLook)).toBe(true);
    expect(recordsBirthTimes('win32', noLook)).toBe(true);
    expect(recordsBirthTimes('freebsd', noLook)).toBe(false);
  });
});
