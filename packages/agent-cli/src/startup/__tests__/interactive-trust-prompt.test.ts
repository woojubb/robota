import { cleanupTestProductRuntimes, createTestProductEnvironment, createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { resolveCliRuntimeContext } from '../product-bootstrap.js';
/**
 * An interactive start in an untrusted workspace asks whether to trust it, before the
 * project is composed; a run no one is at, or whose access was decided for it, is not asked.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { createRestrictedWorkspaceProjectAccess } from '@robota-sdk/agent-framework';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { askToTrustWorkspace, startsNewTuiSession, trustQuestionFor } from '../interactive-trust-prompt.js';
import { resolveInitialCliWorkspaceProjectAccess } from '../workspace-project-composition.js';
import { productProviderDefinitions } from '../../product/provider-definitions.js';
import { askServeOpenTrustQuestion } from '../headless-serve-trust-prompt.js';
import { formatHeadlessWorkspaceTrustError } from '../workspace-trust-admission.js';
import { runWorkspaceTrustCommand } from '../workspace-trust-command.js';
import { forTerminal } from '../../terminal-output/for-person.js';
import { approveTestWorkspace } from '../../__tests__/helpers/approve-test-workspace.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { makeCanonicalTempDir } from '../../__tests__/helpers/temporary-directory.js';

import type { ITestBrokerProcess } from '@robota-sdk/agent-local-host/testing';

// `inspectPreTrustProjectPaths` reports every path as `unavailable` unless run on Linux (see
// its own doc comment), which makes the filtering `trustQuestionFor` does deterministic to assert only
// on Linux without a mock. The mock defaults to the real implementation (call-through) so every other
// test in this file, which never varies path state, is unaffected; only the two tests below that need a
// specific mixed/unavailable-only result install a one-shot override.
const { inspectPreTrustProjectPaths } = vi.hoisted(() => ({ inspectPreTrustProjectPaths: vi.fn() }));
vi.mock('@robota-sdk/agent-framework/node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@robota-sdk/agent-framework/node')>();
  inspectPreTrustProjectPaths.mockImplementation(actual.inspectPreTrustProjectPaths);
  return { ...actual, inspectPreTrustProjectPaths };
});

// One HOME and one broker for the file: a trust decision is about one folder, and every test decides
// about a repository of its own.
const runtime = createTestProductRuntime();
let broker: ITestBrokerProcess | undefined;
const scratches: string[] = [];

beforeAll(async () => {
  broker = await startTestRuntimeBroker(runtime);
});

afterAll(async () => {
  await broker?.close();
  cleanupTestProductRuntimes();
});

beforeEach(() => {
  vi.stubEnv('HOME', runtime.userHome);
});

afterEach(() => {
  for (const scratch of scratches.splice(0)) rmSync(scratch, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

/** A Git workspace nobody was asked about yet. */
function untrustedRepository(name = 'repo'): string {
  const scratch = makeCanonicalTempDir('test-product-trust-prompt-');
  scratches.push(scratch);
  const repo = join(scratch, name);
  execFileSync('git', ['init', '--quiet', repo]);
  return repo;
}

/** A folder with no Git identity, so no grant can cover it. */
function folderOutsideGit(name: string): string {
  const scratch = makeCanonicalTempDir('test-product-trust-prompt-');
  scratches.push(scratch);
  const folder = join(scratch, name);
  mkdirSync(folder);
  return folder;
}

/** A folder whose names hold control characters in the 8-bit spelling, which every platform takes. */
function hostileFolder(): string {
  const cwd = join(untrustedRepository('safe\u009d-other'), 'pla\u009b31min');
  mkdirSync(cwd);
  return cwd;
}

describe('a folder whose name holds a control sequence, opened and not closed in one of them', () => {
  it.each([
    [
      'the question before a start',
      async (cwd: string): Promise<unknown> =>
        askToTrustWorkspace(
          await resolveInitialCliWorkspaceProjectAccess(cwd, { productRuntime: runtime }),
          cwd,
          { productRuntime: runtime, interactive: true, accessFixed: false, confirm: async () => false },
        ),
    ],
    [
      '`trust status`',
      (cwd: string): Promise<unknown> =>
        runWorkspaceTrustCommand(['status'], cwd, runtime, productProviderDefinitions()),
    ],
    [
      'the question before a served start',
      async (cwd: string): Promise<unknown> =>
        askServeOpenTrustQuestion(
          await resolveInitialCliWorkspaceProjectAccess(cwd, { productRuntime: runtime }),
          cwd,
          { productRuntime: runtime, ask: async () => 'n' },
        ),
    ],
    [
      'the refusal of a start with no one to ask',
      async (cwd: string): Promise<unknown> => {
        const access = await resolveInitialCliWorkspaceProjectAccess(cwd, { productRuntime: runtime });
        return process.stdout.write(
          forTerminal(formatHeadlessWorkspaceTrustError(access, cwd, 'test-product')),
        );
      },
    ],
  ])('is named whole, with it written out, by %s', async (_what, show) => {
    const cwd = hostileFolder();
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    onTestFinished(() => stdout.mockRestore());

    await show(cwd);

    const shown = stdout.mock.calls.join('');
    expect(shown).toMatch(/safe<U\+009D>-other$/mu);
    expect(shown).not.toMatch(/[\u009b\u009d]/u);
  });

  it('has its sources listed whole, and is named to a program as it is', async () => {
    const cwd = hostileFolder();
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    onTestFinished(() => stdout.mockRestore());
    const definitions = productProviderDefinitions();

    await runWorkspaceTrustCommand(['status'], cwd, runtime, definitions);
    expect(stdout.mock.calls.join('')).toContain(
      `${join('pla<U+009B>31min', '.test-product', 'plugins')} — Project plugins`,
    );
    stdout.mockClear();

    await runWorkspaceTrustCommand(['status', '--json'], cwd, runtime, definitions);
    const json = stdout.mock.calls.join('');
    expect(json).toContain(`"workspace":${JSON.stringify(dirname(cwd))},`);
    expect(json).toContain('safe\u009d-other"');
    expect(json).toBe(`${JSON.stringify(JSON.parse(json))}\n`);
  });
});

describe('askToTrustWorkspace', () => {
  it('asks at an interactive start, and a yes starts it Trusted and records the grant', async () => {
    const repo = untrustedRepository();
    const access = await resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime });
    const written: string[] = [];
    const confirm = vi.fn(async () => true);

    const result = await askToTrustWorkspace(access, repo, { productRuntime: runtime,
      interactive: true,
      accessFixed: false,
      confirm,
      write: (text) => written.push(text),
    });

    expect(access.status).toBe('restricted');
    expect(confirm).toHaveBeenCalledWith('Trust this folder? [y/N] ');
    expect(written.join('')).toContain(`This folder is not trusted: ${repo}`);
    expect(written.join('')).toContain('Project sources');
    expect(result.status).toBe('trusted');
    // Recorded, so the next start is Trusted without asking.
    await expect(resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime })).resolves.toMatchObject({
      status: 'trusted',
    });
  });

  it('starts Restricted on a no, and says how to trust it later', async () => {
    const repo = untrustedRepository();
    const access = await resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime });
    const written: string[] = [];

    const result = await askToTrustWorkspace(access, repo, { productRuntime: runtime,
      interactive: true,
      accessFixed: false,
      confirm: async () => false,
      write: (text) => written.push(text),
    });

    expect(result).toBe(access);
    expect(written.join('')).toContain(
      'Starting Restricted. Trust it later with: test-product trust --yes',
    );
    await expect(resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime })).resolves.toMatchObject({
      status: 'restricted',
    });
  });

  it.each([
    ['a run no one is at', { interactive: false, accessFixed: false }],
    [
      'access decided for the run (safe mode, a Restricted /cd, an embedder)',
      { interactive: true, accessFixed: true },
    ],
  ])('does not ask for %s', async (_case, flags) => {
    const repo = untrustedRepository();
    const access = await resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime });
    const confirm = vi.fn(async () => true);

    const result = await askToTrustWorkspace(access, repo, { productRuntime: runtime,
      ...flags,
      confirm,
      write: () => undefined,
    });

    expect(confirm).not.toHaveBeenCalled();
    expect(result).toBe(access);
  });

  it('does not ask where a grant cannot help: outside Git, or a store it cannot read', async () => {
    const confirm = vi.fn(async () => true);
    for (const state of ['identity-unavailable', 'store-unavailable'] as const) {
      const access = createRestrictedWorkspaceProjectAccess(state, '/nowhere');
      await askToTrustWorkspace(access, '/nowhere', { productRuntime: runtime,
        interactive: true,
        accessFixed: false,
        confirm,
        write: () => undefined,
      });
    }
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('startsNewTuiSession', () => {
  const tui = {
    printMode: false,
    goal: undefined,
    serve: false,
    positional: [] as string[],
    configure: false,
    configureProvider: undefined,
    setCurrent: false,
    continueMode: false,
    resumeId: undefined,
  };

  it('is a new TUI session, with or without an initial prompt', () => {
    expect(startsNewTuiSession(tui)).toBe(true);
    expect(startsNewTuiSession({ ...tui, positional: ['explain the build'] })).toBe(true);
  });

  it.each([
    ['print mode', { printMode: true }],
    ['--goal', { goal: 'ship it' }],
    ['--serve', { serve: true }],
    ['init', { positional: ['init'] }],
    ['mcp serve', { positional: ['mcp', 'serve'] }],
    ['acp', { positional: ['acp'] }],
    ['--configure', { configure: true }],
    ['--configure-provider', { configureProvider: 'anthropic' }],
    ['--set-current', { setCurrent: true }],
    // A resumed session must stay in the store it was saved in; a grant would move it out of reach.
    ['--continue', { continueMode: true }],
    ['--resume <id>', { resumeId: 'abc' }],
    ['--resume (picker)', { resumeId: '' }],
  ])('is not one for %s', (_case, change) => {
    expect(startsNewTuiSession({ ...tui, ...change })).toBe(false);
  });
});

describe('askToTrustWorkspace when the grant fails', () => {
  it('says so and starts Restricted rather than failing the start', async () => {
    const repo = untrustedRepository();
    const access = await resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime });
    const written: string[] = [];

    const result = await askToTrustWorkspace(access, repo, { productRuntime: runtime,
      interactive: true,
      accessFixed: false,
      confirm: async () => true,
      write: (text) => written.push(text),
      grant: async () => {
        throw new Error('store is read-only');
      },
    });

    expect(result).toBe(access);
    expect(written.join('')).toContain(
      'Could not record trust (store is read-only). Starting Restricted.',
    );
  });
});

describe('trustQuestionFor — rows with an unknown state are omitted', () => {
  it('lists only rows whose kind is known, in the same order', async () => {
    const repo = untrustedRepository();
    const access = await resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime });
    // Deliberately mixed and out of the candidate list's own order, so a passing test cannot be an
    // accident of "everything happens to line up".
    inspectPreTrustProjectPaths.mockImplementationOnce((_identity: unknown, paths: readonly string[]) =>
      paths.map((_path, index) =>
        index % 3 === 0 ? { kind: 'unavailable' } : { kind: index % 3 === 1 ? 'absent' : 'directory' },
      ),
    );

    const question = trustQuestionFor(access, repo, runtime);

    expect(question?.loads.length).toBeGreaterThan(0);
    expect(question?.loads.every((line) => !line.startsWith('  [unavailable]'))).toBe(true);
    expect(question?.loads.some((line) => line.startsWith('  [absent]'))).toBe(true);
    expect(question?.loads.some((line) => line.startsWith('  [directory]'))).toBe(true);
  });

  it('every row unknown leaves no rows — no "[unavailable]" noise', async () => {
    const repo = untrustedRepository();
    const access = await resolveInitialCliWorkspaceProjectAccess(repo, { productRuntime: runtime });
    inspectPreTrustProjectPaths.mockImplementationOnce((_identity: unknown, paths: readonly string[]) =>
      paths.map(() => ({ kind: 'unavailable' })),
    );

    const question = trustQuestionFor(access, repo, runtime);

    expect(question?.loads).toEqual([]);
  });
});

describe('test-product trust status --json', () => {
  it('reveals only admitted provider environment names, including selected-file references', async () => {
    const repo = untrustedRepository();
    const home = runtime.userHome!;
    const selectedFile = join(home, 'selected.env');
    writeFileSync(selectedFile, Object.entries({
      ...createTestProductEnvironment('test-product'),
      PRODUCT_USER_STATE_DIR: join(home, '.test-product'),
      PRODUCT_CACHE_DIR: join(home, '.test-product', 'cache'),
      PRODUCT_LOG_DIR: join(home, '.test-product', 'logs'),
      SYNTHETIC_PROJECT_KEY: 'synthetic-key-value',
      SYNTHETIC_USER_KEY: 'synthetic-user-value',
      SYNTHETIC_DEFAULT_KEY: 'synthetic-default-value',
      SYNTHETIC_DESTINATION: 'https://fixture.invalid',
      UNRELATED_PRIVATE_TOKEN: 'unrelated-secret-value',
    }).map(([key, value]) => `${key}=${value}`).join('\n'));
    const selected = resolveCliRuntimeContext({
      environment: { HOME: home, PRODUCT_CONFIG_FILE: selectedFile },
      brokerTimeoutMs: runtime.brokerTimeoutMs,
    });
    const projectSettings = join(repo, selected.layout.projectDirectory, 'settings.json');
    mkdirSync(join(repo, selected.layout.projectDirectory));
    writeFileSync(projectSettings, '{ malformed until trusted }');
    const definitions = [{
      type: 'openai',
      defaults: { model: 'fixture-model', apiKey: '$ENV:SYNTHETIC_DEFAULT_KEY' },
      destinationEnvironment: ['SYNTHETIC_DESTINATION'],
      createProvider: () => { throw new Error('provider must not be created by trust status'); },
    }];
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(await runWorkspaceTrustCommand(['status', '--json'], repo, selected, definitions)).toBe(0);
      expect(JSON.parse(stdout.mock.calls.map(([text]) => String(text)).join(''))).not.toHaveProperty('providerEnvRefs');

      writeFileSync(projectSettings, JSON.stringify({
        currentProvider: 'project',
        providers: { project: { type: 'openai', model: 'fixture-model', apiKey: '$ENV:SYNTHETIC_PROJECT_KEY' } },
      }));
      mkdirSync(selected.layout.userRoot, { recursive: true });
      writeFileSync(selected.layout.userPaths.settings, JSON.stringify({
        providers: { user: { type: 'openai', model: 'fixture-model', apiKey: '$ENV:SYNTHETIC_USER_KEY' } },
      }));
      stdout.mockClear();
      expect(await approveTestWorkspace(repo, selected)).toBe(0);
      stdout.mockClear();
      expect(await runWorkspaceTrustCommand(['status', '--json'], repo, selected, definitions)).toBe(0);
      const output = stdout.mock.calls.map(([text]) => String(text)).join('');
      const report = JSON.parse(output) as { state: string; providerEnvRefs: string[] };
      expect(report.state).toBe('trusted');
      expect(report.providerEnvRefs).toEqual(expect.arrayContaining([
        'SYNTHETIC_PROJECT_KEY', 'SYNTHETIC_USER_KEY', 'SYNTHETIC_DEFAULT_KEY',
        'SYNTHETIC_DESTINATION', 'HTTPS_PROXY',
      ]));
      expect(report.providerEnvRefs).not.toContain('UNRELATED_PRIVATE_TOKEN');
      expect(output).not.toContain('synthetic-key-value');
      expect(output).not.toContain('synthetic-user-value');
      expect(output).not.toContain('synthetic-default-value');
      expect(output).not.toContain('unrelated-secret-value');
    } finally {
      stdout.mockRestore();
      // The selected product keeps its state in the shared root; its provider settings end with this test.
      rmSync(selected.layout.userPaths.settings, { force: true });
    }
  });

  it('reports what a client needs to ask a person: state, folder, askable, what trust loads', async () => {
    const repo = untrustedRepository();
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(await runWorkspaceTrustCommand(['status', '--json'], repo, runtime, productProviderDefinitions())).toBe(0);
      const report = JSON.parse(stdout.mock.calls.map(([text]) => String(text)).join('')) as {
        state: string;
        workspace: string;
        askable: boolean;
        loads: string[];
      };
      expect(report).toMatchObject({ state: 'untrusted', workspace: repo, folder: repo, askable: true });
      // A row appears only when its state is known. Only Linux's pinned handle-walk can
      // tell a not-yet-created `the configured project directory/settings.json` apart from one it cannot describe safely, so
      // elsewhere every candidate is unknown before trust and `loads` reports none of them — no
      // `[unavailable]` noise, rather than a claim about every path this platform cannot verify.
      if (process.platform === 'linux') {
        expect(report.loads.some((line) => line.includes('.test-product/settings.json'))).toBe(true);
      } else {
        expect(report.loads).toEqual([]);
      }

      stdout.mockClear();
      expect(await approveTestWorkspace(repo, runtime)).toBe(0);
      stdout.mockClear();
      await runWorkspaceTrustCommand(['status', '--json'], repo, runtime, productProviderDefinitions());
      const trusted = JSON.parse(stdout.mock.calls.map(([text]) => String(text)).join(''));
      expect(trusted).toMatchObject({ state: 'trusted', workspace: repo, folder: repo, askable: false, loads: [] });
    } finally {
      stdout.mockRestore();
    }
  });

  it.each([
    ['a folder a person can be asked about', 'untrusted', true, untrustedRepository],
    ['a folder outside Git, which no grant can cover', 'identity-unavailable', false, folderOutsideGit],
  ])('gives a client the exact path, and beside it the name to read, of %s', async (_what, state, askable, make) => {
    const folder = make('a\u202eb');
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      expect(await runWorkspaceTrustCommand(['status', '--json'], folder, runtime, productProviderDefinitions())).toBe(0);
      const report: unknown = JSON.parse(stdout.mock.calls.map(([text]) => String(text)).join(''));
      expect(report).toMatchObject({
        state, askable, workspace: folder, folder: join(dirname(folder), 'a<U+202E>b'),
      });
    } finally {
      stdout.mockRestore();
    }
  });
});
