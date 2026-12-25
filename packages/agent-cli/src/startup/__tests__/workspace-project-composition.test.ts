import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  WorkspaceTrustService,
  createRestrictedWorkspaceProjectAccess,
  createWorkspaceProjectSettingsWriter,
  getWorkspaceProjectStateStorage,
  listResumableSessionSummaries,
} from '@robota-sdk/agent-framework';
import { EditCheckpointStore } from '@robota-sdk/agent-framework/node';
import { afterEach, describe, expect, it } from 'vitest';

import {
  createCliWorkspaceComposition,
  createCliWorkspaceSources,
} from '../workspace-project-composition.js';
import { overrideProductSecureMode } from '../../product/session-sealing.js';
import { productProjectStateDirectories } from '../../product/project-state-directories.js';
import { listProjectContributionPaths } from '../project-contribution-preview.js';
import { productSkillRoots } from '../../product/skill-roots.js';
import { SkillCommandSource } from '@robota-sdk/agent-framework';

import { createNodeWorkspaceProjectFiles } from '@robota-sdk/agent-framework/node';
import type { IWorkspaceIdentity, IWorkspaceTrustStoreSnapshot } from '@robota-sdk/agent-framework';
const PRODUCT_PROJECT_STATE_DIRECTORIES = productProjectStateDirectories(createTestProductRuntime());
const PRODUCT_SKILL_ROOTS = productSkillRoots(createTestProductRuntime());


const roots: string[] = [];

function tempRoot(prefix: string): string {
  const root = makeCanonicalTempDir(prefix);
  roots.push(root);
  return root;
}

async function trustedAccess(
  root: string,
  projectStateDirectories = PRODUCT_PROJECT_STATE_DIRECTORIES,
) {
  const identity: IWorkspaceIdentity = {
    repositoryKey: `fixture:${root}`,
    displayPath: root,
    worktreeRoot: root,
  };
  const snapshot: IWorkspaceTrustStoreSnapshot = {
    state: 'trusted',
    generation: 1,
    grantedAt: '2026-08-22T00:00:00.000Z',
  };
  return new WorkspaceTrustService({
    projectFiles: createNodeWorkspaceProjectFiles(),
    identityResolver: { resolve: () => identity },
    projectStateDirectories,
    store: {
      inspect: async () => snapshot,
      grant: async () => snapshot,
      revoke: async () => ({ ...snapshot, state: 'revoked', generation: 2 }),
    },
  }).inspect(root);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('CLI workspace project composition', () => {
  it('keeps project sources and state absent when the initial decision is restricted', () => {
    const cwd = tempRoot('test-product-cli-restricted-project-');
    const userHome = tempRoot('test-product-cli-restricted-user-');
    mkdirSync(join(cwd, '.test-product'), { recursive: true });
    writeFileSync(join(cwd, '.test-product', 'settings.json'), JSON.stringify({ canary: 'project' }));
    mkdirSync(join(cwd, '.test-product', 'skills', 'project-only'), { recursive: true });
    writeFileSync(
      join(cwd, '.test-product', 'skills', 'project-only', 'SKILL.md'),
      '---\nname: project-only\n---\n',
    );

    const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
      cwd,
      userHome,
      projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd),
    });

    expect(composition.projectAccess.status).toBe('restricted');
    expect(composition.contributionSources.map((source) => source.kind)).toEqual(['host']);
    expect(composition.skillRoots).toEqual(PRODUCT_SKILL_ROOTS);
    expect(
      new SkillCommandSource(composition.contributionSources, composition.skillRoots).getCommands(),
    ).toEqual([]);
    expect(composition.settingsSources.map((source) => source.kind)).toEqual(['host', 'host']);
    expect(composition.settingsStores.map((store) => store.kind)).toEqual(['host']);
    expect(composition.memoryStore).toBeUndefined();

    composition.sessionStore.save({
      id: 'restricted-session',
      cwd,
      createdAt: '2026-08-22T00:00:00.000Z',
      updatedAt: '2026-08-22T00:00:00.000Z',
      messages: [],
    });
    expect(readdirSync(join(userHome, '.test-product', 'sessions')).length).toBeGreaterThan(0);
    expect(existsSync(join(cwd, PRODUCT_PROJECT_STATE_DIRECTORIES.sessions))).toBe(false);
  });

  // Project mutation is Linux-only (stable root-anchored host); refused elsewhere.
  it.runIf(process.platform === 'linux')(
    'derives project readers and state only from the supplied trusted authority',
    async () => {
      const cwd = tempRoot('test-product-cli-trusted-project-');
      const userHome = tempRoot('test-product-cli-trusted-user-');
      const access = await trustedAccess(cwd);
      if (access.status !== 'trusted') throw new Error('Expected trusted access.');

      const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),  cwd, userHome, projectAccess: access });

      expect(composition.projectAccess).toBe(access);
      expect(composition.sessionStoreScope).toBe('project');
      expect(composition.contributionSources.map((source) => source.kind)).toEqual([
        'project',
        'host',
      ]);
      expect(composition.settingsSources.map((source) => source.kind)).toEqual([
        'host',
        'host',
        'project',
        'project',
        'project',
        'project',
      ]);
      expect(composition.settingsStores.map((store) => store.kind)).toEqual(['host']);
      expect(composition.memoryStore).toBeDefined();

      composition.sessionStore.save({
        id: 'trusted-session',
        cwd,
        createdAt: '2026-08-22T00:00:00.000Z',
        updatedAt: '2026-08-22T00:00:00.000Z',
        messages: [],
      });
      expect(
        (() => {
          const o = composition.sessionStore.load('trusted-session');
          return o.status === 'valid' ? o.record.cwd : undefined;
        })(),
      ).toBe(cwd);
      const preview = listProjectContributionPaths('', createTestProductRuntime());
      for (const [namespace, relativePath] of Object.entries(PRODUCT_PROJECT_STATE_DIRECTORIES)) {
        expect(preview.find((entry) => entry.id === `state:${namespace}`)?.relativePath).toBe(
          relativePath,
        );
        expect(
          getWorkspaceProjectStateStorage(
            access.authority,
            namespace as keyof typeof PRODUCT_PROJECT_STATE_DIRECTORIES,
          ).rootRelativePath,
        ).toBe(relativePath);
      }
      expect(readdirSync(join(cwd, PRODUCT_PROJECT_STATE_DIRECTORIES.sessions))).toContain(
        'trusted-session.json',
      );
    },
  );

  describe('on a host that cannot prove a project write stays under the root', () => {
    function record(id: string, cwd: string) {
      return {
        id,
        cwd,
        createdAt: '2026-09-26T00:00:00.000Z',
        updatedAt: '2026-09-26T00:00:00.000Z',
        messages: [],
      };
    }

    it('saves a trusted workspace session to the user store and lists it for that workspace', async () => {
      const cwd = tempRoot('test-product-cli-trusted-darwin-project-');
      const userHome = tempRoot('test-product-cli-trusted-darwin-user-');
      const access = await trustedAccess(cwd);
      const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
        cwd,
        userHome,
        projectAccess: access,
        platform: 'darwin',
      });

      expect(composition.projectAccess).toBe(access);
      expect(composition.sessionStoreScope).toBe('user');
      composition.sessionStore.save(record('trusted-darwin-session', cwd));

      expect(
        listResumableSessionSummaries(composition.sessionStore, cwd).map((summary) => summary.id),
      ).toEqual(['trusted-darwin-session']);
      expect(readdirSync(join(userHome, '.test-product', 'sessions'))).toContain(
        'trusted-darwin-session.json',
      );
      expect(readdirSync(cwd)).toEqual([]);
    });

    it("lists only this workspace's sessions from the shared user store", async () => {
      const cwd = tempRoot('test-product-cli-trusted-darwin-own-');
      const otherCwd = tempRoot('test-product-cli-trusted-darwin-other-');
      const userHome = tempRoot('test-product-cli-trusted-darwin-shared-user-');
      const own = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
        cwd,
        userHome,
        projectAccess: await trustedAccess(cwd),
        platform: 'darwin',
      });
      const other = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
        cwd: otherCwd,
        userHome,
        projectAccess: await trustedAccess(otherCwd),
        platform: 'darwin',
      });

      own.sessionStore.save(record('own-session', cwd));
      other.sessionStore.save(record('other-session', otherCwd));

      expect(listResumableSessionSummaries(own.sessionStore, cwd).map((s) => s.id)).toEqual([
        'own-session',
      ]);
      expect(listResumableSessionSummaries(other.sessionStore, otherCwd).map((s) => s.id)).toEqual([
        'other-session',
      ]);
      expect(readdirSync(cwd)).toEqual([]);
      expect(readdirSync(otherCwd)).toEqual([]);
    });
  });

  describe('project memory', () => {
    it.each(['darwin', 'win32'] as const)(
      'is not composed for a trusted workspace on %s, and nothing is written for it',
      async (platform) => {
        const cwd = tempRoot(`test-product-cli-trusted-${platform}-memory-`);
        const userHome = tempRoot(`test-product-cli-trusted-${platform}-memory-user-`);

        const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
          cwd,
          userHome,
          projectAccess: await trustedAccess(cwd),
          platform,
        });

        expect(composition.projectAccess.status).toBe('trusted');
        expect(composition.memoryStore).toBeUndefined();
        expect(readdirSync(cwd)).toEqual([]);
        // Building the session store marks this process present, which is all the state root gets.
        const presence = join(userHome, '.test-product', 'presence');
        expect(readdirSync(join(userHome, '.test-product'))).toEqual(['presence']);
        expect(readdirSync(presence)).toEqual([expect.stringMatching(/^process-\d+-[A-Za-z0-9]{6}$/u)]);
        expect(readdirSync(join(presence, readdirSync(presence)[0] as string)).sort()).toEqual([
          '.owner.json',
          'mode',
        ]);
        expect(existsSync(join(userHome, '.test-product', 'memory'))).toBe(false);
      },
    );

    // Project mutation is Linux-only, so the project store can only be exercised there.
    it.runIf(process.platform === 'linux')(
      "stays in each trusted project on Linux, and one project's memory is not another's",
      async () => {
        const cwd = tempRoot('test-product-cli-trusted-linux-memory-');
        const otherCwd = tempRoot('test-product-cli-trusted-linux-memory-other-');
        const userHome = tempRoot('test-product-cli-trusted-linux-memory-user-');
        const compose = async (root: string) =>
          createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
            cwd: root,
            userHome,
            projectAccess: await trustedAccess(root),
            platform: 'linux',
          }).memoryStore;
        const own = await compose(cwd);
        const other = await compose(otherCwd);

        await own?.append({ type: 'project', topic: 'own-canary', text: 'own canary' });

        expect((await own?.list())?.topics.map((topic) => topic.name)).toEqual(['own-canary']);
        expect((await other?.list())?.topics).toEqual([]);
        expect(existsSync(join(cwd, PRODUCT_PROJECT_STATE_DIRECTORIES.memory))).toBe(true);
        expect(existsSync(join(otherCwd, PRODUCT_PROJECT_STATE_DIRECTORIES.memory))).toBe(false);
        expect(existsSync(join(userHome, '.test-product', 'memory'))).toBe(false);
      },
    );
  });

  describe('edit checkpoints', () => {
    it('are composed for a trusted workspace on Linux, one store per call', async () => {
      const cwd = tempRoot('test-product-cli-trusted-linux-checkpoints-');
      const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: tempRoot('test-product-cli-trusted-linux-checkpoints-user-') }),
        cwd,
        userHome: tempRoot('test-product-cli-trusted-linux-checkpoints-user-'),
        projectAccess: await trustedAccess(cwd),
        platform: 'linux',
      });

      const first = composition.createEditCheckpointStore?.();
      const second = composition.createEditCheckpointStore?.();

      expect(first).toBeInstanceOf(EditCheckpointStore);
      expect(second).toBeInstanceOf(EditCheckpointStore);
      expect(second).not.toBe(first);
      expect(readdirSync(cwd)).toEqual([]);
    });

    it.each(['darwin', 'win32'] as const)(
      'are not composed for a trusted workspace on %s, where a restore could not write back',
      async (platform) => {
        const cwd = tempRoot(`test-product-cli-trusted-${platform}-checkpoints-`);
        const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: tempRoot(`test-product-cli-trusted-${platform}-checkpoints-user-`) }),
          cwd,
          userHome: tempRoot(`test-product-cli-trusted-${platform}-checkpoints-user-`),
          projectAccess: await trustedAccess(cwd),
          platform,
        });

        expect(composition.projectAccess.status).toBe('trusted');
        expect(composition.createEditCheckpointStore).toBeUndefined();
      },
    );

    it('are not composed for a restricted workspace', () => {
      const cwd = tempRoot('test-product-cli-restricted-checkpoints-');
      const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: tempRoot('test-product-cli-restricted-checkpoints-user-') }),
        cwd,
        userHome: tempRoot('test-product-cli-restricted-checkpoints-user-'),
        projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd),
        platform: 'linux',
      });

      expect(composition.createEditCheckpointStore).toBeUndefined();
    });
  });

  it('refuses trusted project access minted for a different CLI workspace root', async () => {
    const trustedRoot = tempRoot('test-product-cli-trusted-root-');
    const cwd = tempRoot('test-product-cli-other-root-');
    const userHome = tempRoot('test-product-cli-other-root-user-');
    const access = await trustedAccess(trustedRoot);

    expect(() => createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),  cwd, userHome, projectAccess: access })).toThrow(
      'Trusted project access does not cover the requested working directory.',
    );
  });

  it('refuses an externally minted authority with state roots that disagree with preview', async () => {
    const cwd = tempRoot('test-product-cli-state-root-mismatch-');
    const userHome = tempRoot('test-product-cli-state-root-user-');
    const access = await trustedAccess(cwd, {
      ...PRODUCT_PROJECT_STATE_DIRECTORIES,
      sessions: join('.other', 'sessions'),
    });

    expect(() => createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),  cwd, userHome, projectAccess: access })).toThrow(
      'Trusted project state directories do not match this CLI product.',
    );
  });

  it('accepts an in-root CLI descendant whose name begins with two dots', async () => {
    const trustedRoot = tempRoot('test-product-cli-descendant-root-');
    const cwd = join(trustedRoot, '..cache');
    mkdirSync(cwd);
    const userHome = tempRoot('test-product-cli-descendant-user-');
    const access = await trustedAccess(trustedRoot);

    expect(
      createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),  cwd, userHome, projectAccess: access }).projectAccess,
    ).toBe(access);
  });

  it('adds a project settings store only with a writer minted for the same authority', async () => {
    const cwd = tempRoot('test-product-cli-project-settings-');
    const userHome = tempRoot('test-product-cli-project-settings-user-');
    const access = await trustedAccess(cwd);
    if (access.status !== 'trusted') throw new Error('Expected trusted access.');
    const writer = createWorkspaceProjectSettingsWriter(access.authority, {
      status: 'approved',
      target: 'project-local',
      relativePath: join('.test-product', 'settings.local.json'),
      purpose: 'CLI provider configuration test',
    });

    const composition = createCliWorkspaceComposition({productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
      cwd,
      userHome,
      projectAccess: access,
      projectSettingsWriter: writer,
    });

    expect(composition.settingsStores.map((store) => store.scope)).toEqual([
      'user',
      'project-local',
    ]);
  });
});

describe('CLI workspace composition without a session store', () => {
  const REFUSAL = /sealing key holder is unavailable; no conversation store may open/u;

  function secureRuntime() {
    const userHome = tempRoot('test-product-cli-sources-user-');
    const runtime = createTestProductRuntime('test-product', { HOME: userHome });
    overrideProductSecureMode(runtime, true);
    return { runtime, userHome };
  }

  it('holds the sources of a Restricted workspace with no key holder, where the stores refuse', () => {
    const cwd = tempRoot('test-product-cli-sources-restricted-');
    const { runtime, userHome } = secureRuntime();
    const access = createRestrictedWorkspaceProjectAccess('untrusted', cwd);
    const options = { productRuntime: runtime, cwd, userHome, projectAccess: access };

    const sources = createCliWorkspaceSources(options);

    expect(sources.projectAccess).toBe(access);
    expect(sources.settingsSources.length).toBeGreaterThan(0);
    expect(Object.keys(sources).sort()).toEqual([
      'contributionSources',
      'projectAccess',
      'settingsSources',
      'settingsStores',
      'skillRoots',
    ]);
    expect(() => createCliWorkspaceComposition(options)).toThrow(REFUSAL);
  });

  it('holds the sources of a trusted workspace with no key holder, where the stores refuse', async () => {
    const cwd = tempRoot('test-product-cli-sources-trusted-');
    const { runtime, userHome } = secureRuntime();
    const access = await trustedAccess(cwd);
    const options = { productRuntime: runtime, cwd, userHome, projectAccess: access };

    const sources = createCliWorkspaceSources(options);

    expect(sources.projectAccess).toBe(access);
    expect(sources.settingsSources.length).toBeGreaterThan(1);
    expect('sessionStore' in sources).toBe(false);
    expect(() => createCliWorkspaceComposition(options)).toThrow(REFUSAL);
  });

  it('keeps the checks a composition makes: a working directory outside the trusted root is refused', async () => {
    const trustedRoot = tempRoot('test-product-cli-sources-root-');
    const outside = tempRoot('test-product-cli-sources-outside-');
    const { runtime, userHome } = secureRuntime();
    const access = await trustedAccess(trustedRoot);

    expect(() =>
      createCliWorkspaceSources({
        productRuntime: runtime,
        cwd: outside,
        userHome,
        projectAccess: access,
      }),
    ).toThrow('Trusted project access does not cover the requested working directory.');
  });

  it('is the same sources the full composition holds, in plain mode', () => {
    const cwd = tempRoot('test-product-cli-sources-plain-');
    const userHome = tempRoot('test-product-cli-sources-plain-user-');
    const options = {
      productRuntime: createTestProductRuntime('test-product', { HOME: userHome }),
      cwd,
      userHome,
      projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd),
    };

    const sources = createCliWorkspaceSources(options);
    const composition = createCliWorkspaceComposition(options);

    expect(composition.projectAccess).toBe(sources.projectAccess);
    expect(composition.settingsSources.map((source) => source.kind)).toEqual(
      sources.settingsSources.map((source) => source.kind),
    );
    expect(composition.skillRoots).toEqual(sources.skillRoots);
    expect(composition.contributionSources.length).toBe(sources.contributionSources.length);
    expect(composition.settingsStores.map((store) => store.scope)).toEqual(
      sources.settingsStores.map((store) => store.scope),
    );
    expect(composition.sessionStoreScope).toBe('user');
  });
});
