import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, it, expect, vi } from 'vitest';
import { embeddedProductIdentity, resolveProductConfig } from '@robota-sdk/product-config';
import { approveAskedTrust } from '../desktop-trust-root.js';
import { heldCall } from './held-call.js';
import { desktopProductEnvironment } from './product-environment.js';

import {
  appendOutputTail,
  buildAppSandboxContentSecurityPolicy,
  buildContentSecurityPolicy,
  buildDaemonStartSpawn,
  buildPickedFiles,
  chooseInitialWorkspace,
  createDaemonAttachment,
  createWorkspaceRecovery,
  describeDaemonStartFailure,
  folderLabel,
  isTrustChoice,
  OUTPUT_TAIL_LIMIT,
  parseDaemonStartOutput,
  sameRunningDaemon,
  parseRecentFolders,
  parseTrustStatusOutput,
  parseTrustedProviderEnvironmentReferences,
  RECENT_FOLDER_LIMIT,
  recentFolderItem,
  rememberRecentFolder,
  resolveOpenPathTarget,
  resolveSidecarCommand,
  selectRendererResponsePolicy,
  windowTitle,
  type TDaemonStart,
} from '../sidecar.js';

/** The Electron-free shell logic: which command, how the daemon is started, and what its answer may be. */

/** The bundled-runtime command resolution (packaged vs dev). */
describe('resolveSidecarCommand', () => {
  const productIdentity = embeddedProductIdentity(resolveProductConfig({ environment: desktopProductEnvironment('cedar') }));

  it('packaged: resolves the bundled binary under resourcesPath (posix)', () => {
    expect(
      resolveSidecarCommand({
        isPackaged: true,
        resourcesPath: '/Applications/Cedar Agent.app/Contents/Resources',
        platform: 'darwin',
        productIdentity,
        env: { PRODUCT_GUI_SIDECAR_CMD: '/ignored/in/prod' },
      }),
    ).toBe('/Applications/Cedar Agent.app/Contents/Resources/cedar-runtime');
  });

  it('packaged on win32: appends the .exe suffix', () => {
    expect(
      resolveSidecarCommand({
        isPackaged: true,
        resourcesPath: 'C:\\Program Files\\Cedar Agent\\resources',
        platform: 'win32',
        productIdentity,
      }),
    ).toContain('cedar-runtime.exe');
  });

  it('dev: honors PRODUCT_GUI_SIDECAR_CMD (the e2e/scripted double)', () => {
    expect(
      resolveSidecarCommand({
        isPackaged: false,
        resourcesPath: '/unused',
        platform: 'linux',
        productIdentity,
        env: { PRODUCT_GUI_SIDECAR_CMD: '/repo/e2e/scripted-sidecar.mjs' },
      }),
    ).toBe('/repo/e2e/scripted-sidecar.mjs');
  });

  it('dev without override: selects the configured CLI from PATH', () => {
    expect(
      resolveSidecarCommand({
        isPackaged: false,
        resourcesPath: '/unused',
        platform: 'linux',
        productIdentity,
        env: {},
      }),
    ).toBe('cedar');
  });
});

describe('buildDaemonStartSpawn', () => {
  it('asks the CLI to start or reuse the daemon, with the base environment and no secret of its own', () => {
    const invocation = buildDaemonStartSpawn('/opt/agent', { PATH: '/usr/bin', UNSET: undefined });
    expect(invocation.command).toBe('/opt/agent');
    expect(invocation.args).toEqual(['daemon', 'start', '--json']);
    expect(invocation.env).toEqual({ PATH: '/usr/bin' });
    expect(invocation.env).not.toHaveProperty('PRODUCT_WS_TOKEN');
  });

  it('starts it Restricted when the person chose that', () => {
    expect(buildDaemonStartSpawn('/opt/agent', {}, { restricted: true }).args).toEqual([
      'daemon',
      'start',
      '--json',
      '--restricted-workspace',
    ]);
  });
});

/** The window asks about a folder not trusted yet before a daemon starts there. */
describe('parseTrustStatusOutput', () => {
  const status = (fields: Record<string, unknown>): string =>
    `${JSON.stringify({ state: 'untrusted', workspace: '/work/repo', folder: '/work/repo', askable: true, loads: [], ...fields })}\n`;

  it('asks when the CLI says a person can be asked, naming the folder and what trust would load', () => {
    expect(
      parseTrustStatusOutput(status({ loads: ['  [file] AGENTS.md — Agent instructions'] })),
    ).toEqual({
      askable: true,
      question: { folder: '/work/repo', loads: ['  [file] AGENTS.md — Agent instructions'] },
      workspace: '/work/repo',
    });
  });

  it('shows the folder as the CLI writes it out, and has the exact path approved', async () => {
    const workspace = '/work/\u202egnp.repo';
    const asked = parseTrustStatusOutput(status({ workspace, folder: '/work/<U+202E>gnp.repo' }));
    expect(asked?.question.folder).toBe('/work/<U+202E>gnp.repo');

    const approve = vi.fn(async (_workspace: string, _candidate: string) => true);
    await expect(approveAskedTrust(asked!, 'candidate', approve)).resolves.toBe(true);
    expect(approve.mock.calls).toEqual([[workspace, 'candidate']]);
  });

  it.each(['identity-unavailable', 'store-unavailable'])(
    'keeps both names of a folder that no grant can cover: %s',
    (state) => {
      const workspace = '/work/\u202egnp.repo';
      const folder = '/work/<U+202E>gnp.repo';
      expect(parseTrustStatusOutput(status({ state, askable: false, workspace, folder }))).toEqual({
        askable: false,
        question: { folder, loads: [] },
        workspace,
      });
    },
  );

  it('has no one to ask about a trusted folder', () => {
    expect(parseTrustStatusOutput(status({ state: 'trusted', askable: false }))?.askable).toBe(false);
    expect(parseTrustStatusOutput(status({ state: 'trusted', askable: undefined }))?.askable).toBe(false);
  });

  it('reads no status from an unexpected answer, or from one that lacks a name of the folder', () => {
    expect(parseTrustStatusOutput('')).toBeUndefined();
    expect(parseTrustStatusOutput('Workspace trust: untrusted\n')).toBeUndefined();
    expect(parseTrustStatusOutput(`${status({})}${status({})}`)).toBeUndefined();
    expect(parseTrustStatusOutput(status({ workspace: '' }))).toBeUndefined();
    expect(parseTrustStatusOutput(status({ folder: undefined }))).toBeUndefined();
    expect(parseTrustStatusOutput(status({ askable: false, folder: undefined }))).toBeUndefined();
  });

  it('keeps the rows it can show and counts the rest', () => {
    const loads = Array.from({ length: 70 }, (_, index) => `  [absent] source-${index}`);
    const question = parseTrustStatusOutput(status({ loads: [...loads, 42] }))?.question;
    expect(question?.loads).toHaveLength(65);
    expect(question?.loads.at(-1)).toBe('  … 6 more');
  });

  it('accepts only the three answers', () => {
    expect(['trust', 'restricted', 'quit'].every(isTrustChoice)).toBe(true);
    expect(isTrustChoice('yes')).toBe(false);
    expect(isTrustChoice(undefined)).toBe(false);
  });
});

describe('parseTrustedProviderEnvironmentReferences', () => {
  it('accepts only variable names from a trusted CLI status and deduplicates them', () => {
    expect(parseTrustedProviderEnvironmentReferences(JSON.stringify({
      state: 'trusted',
      providerEnvRefs: ['CUSTOM_PROVIDER_KEY', 'HTTPS_PROXY', 'CUSTOM_PROVIDER_KEY', 'bad=value', 4],
    }))).toEqual(['CUSTOM_PROVIDER_KEY', 'HTTPS_PROXY']);
  });

  it('does not expose references for untrusted, malformed, or multi-line status output', () => {
    expect(parseTrustedProviderEnvironmentReferences(JSON.stringify({
      state: 'untrusted',
      providerEnvRefs: ['CUSTOM_PROVIDER_KEY'],
    }))).toBeUndefined();
    expect(parseTrustedProviderEnvironmentReferences('{')).toBeUndefined();
    expect(parseTrustedProviderEnvironmentReferences('{"state":"trusted"}\n{}')).toBeUndefined();
  });

  it('returns an empty trusted reference set when the older CLI omits the optional field', () => {
    expect(parseTrustedProviderEnvironmentReferences(JSON.stringify({ state: 'trusted' }))).toEqual([]);
  });
});

it('requires a running daemon with the original id and endpoint even if the port is reused', () => {
  const endpoint = { id: 'original', url: 'ws://127.0.0.1:9?token=one', port: 9 };
  const started = { ok: true as const, endpoint };
  const running = { ...endpoint, running: true };
  expect(sameRunningDaemon(started, JSON.stringify(running))).toBe(true);
  for (const reply of [
    undefined, 'not json', JSON.stringify(endpoint), JSON.stringify({ ...running, running: false }),
    JSON.stringify({ ...running, id: 'different' }),
    JSON.stringify({ ...running, url: 'ws://127.0.0.1:9?token=two' }),
  ]) expect(sameRunningDaemon(started, reply)).toBe(false);
});

describe('parseDaemonStartOutput', () => {
  const url = 'ws://127.0.0.1:51234?token=0123abcd';

  it('reads the one JSON line into the id, URL and port', () => {
    expect(parseDaemonStartOutput(`${JSON.stringify({ id: 'd-1', url })}\n`)).toEqual({
      id: 'd-1',
      url,
      port: 51234,
    });
  });

  it('accepts a root path before the query', () => {
    expect(
      parseDaemonStartOutput(JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:9/?token=t' }))?.port,
    ).toBe(9);
  });

  it.each([
    ['empty output', ''],
    ['not JSON', 'daemon started'],
    ['two lines', `${JSON.stringify({ id: 'd', url })}\n${JSON.stringify({ id: 'd', url })}`],
    ['missing id', JSON.stringify({ url })],
    ['empty id', JSON.stringify({ id: ' ', url })],
    ['a JSON array', JSON.stringify([url])],
    ['a non-loopback host', JSON.stringify({ id: 'd', url: 'ws://10.0.0.1:51234?token=t' })],
    ['localhost by name', JSON.stringify({ id: 'd', url: 'ws://localhost:51234?token=t' })],
    ['a lookalike host', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1.evil.test:51234?token=t' })],
    ['credentials in the URL', JSON.stringify({ id: 'd', url: 'ws://u@127.0.0.1:51234?token=t' })],
    ['wss', JSON.stringify({ id: 'd', url: 'wss://127.0.0.1:51234?token=t' })],
    ['no port', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1?token=t' })],
    ['port 0', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:0?token=t' })],
    ['port above 65535', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:65536?token=t' })],
    ['an empty token', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:51234?token=' })],
    ['no token', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:51234' })],
    ['a path', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:51234/x?token=t' })],
    ['extra query', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:51234?token=t&x=1' })],
    ['a fragment', JSON.stringify({ id: 'd', url: 'ws://127.0.0.1:51234?token=t#x' })],
  ])('refuses %s', (_label, stdout) => {
    expect(parseDaemonStartOutput(stdout)).toBeUndefined();
  });
});

describe('describeDaemonStartFailure', () => {
  it('shows what the CLI said, which names the fix', () => {
    expect(
      describeDaemonStartFailure({
        exitCode: 1,
        stderr: 'Workspace is not trusted. Run: cedar trust --yes\n',
        stdout: '',
      }, 'cedar'),
    ).toBe('Workspace is not trusted. Run: cedar trust --yes');
  });

  it('describes an unexpected answer on a successful exit', () => {
    expect(describeDaemonStartFailure({ exitCode: 0, stderr: '', stdout: 'hello' }, 'cedar')).toContain(
      'unexpected result:\nhello',
    );
  });

  it('names the exit code when the CLI said nothing', () => {
    expect(describeDaemonStartFailure({ exitCode: 3, stderr: '', stdout: '' }, 'cedar')).toContain('exit 3');
  });
});

describe('why the daemon could not start', () => {
  it('keeps only the tail of the CLI error output, so the fatal screen can say why', () => {
    let tail = '';
    tail = appendOutputTail(tail, 'x'.repeat(OUTPUT_TAIL_LIMIT));
    tail = appendOutputTail(tail, 'Workspace trust is required.\nGrant access with: cedar trust --yes\n');
    expect(tail.length).toBe(OUTPUT_TAIL_LIMIT);
    expect(tail.endsWith('Grant access with: cedar trust --yes\n')).toBe(true);
  });
});

/** A daemon that stops while the window is open is reattached by starting again. */
describe('createDaemonAttachment', () => {
  const at = (port: number): TDaemonStart => ({
    ok: true,
    endpoint: { id: 'd', url: `ws://127.0.0.1:${port}?token=t`, port },
  });

  it('has no answer and no port before the first start', () => {
    const attachment = createDaemonAttachment(async () => at(1));
    expect(attachment.current()).toBeNull();
    expect(attachment.port()).toBeUndefined();
  });

  it('answers with the latest start, whose port may differ from the one before', async () => {
    const answers = [at(4001), at(4002)];
    const attachment = createDaemonAttachment(async () => answers.shift() ?? at(0));
    await attachment.start();
    expect(attachment.port()).toBe(4001);
    await attachment.start();
    expect(attachment.port()).toBe(4002);
    await expect(attachment.current()).resolves.toEqual(at(4002));
  });

  it('a failed restart leaves no port to reach, and carries the reason', async () => {
    const answers: TDaemonStart[] = [at(4001), { ok: false, detail: 'Run: cedar trust --yes' }];
    const attachment = createDaemonAttachment(async () => answers.shift() ?? at(0));
    await attachment.start();
    await attachment.start();
    expect(attachment.port()).toBeUndefined();
    await expect(attachment.current()).resolves.toEqual({ ok: false, detail: 'Run: cedar trust --yes' });
  });

  it('allows a new start after the launcher rejects without retaining the previous port', async () => {
    const run = vi.fn(async () => at(4001));
    const attachment = createDaemonAttachment(run);
    await attachment.start();
    run.mockRejectedValueOnce(new Error('Launcher refused'));
    await expect(attachment.start()).resolves.toMatchObject({ ok: false });
    expect(attachment.port()).toBeUndefined();
    await expect(attachment.start()).resolves.toEqual(at(4001));
  });

  it('a start asked for while one runs joins it instead of running the CLI again', async () => {
    let runs = 0;
    let finish: (value: TDaemonStart) => void = () => {};
    const attachment = createDaemonAttachment(() => {
      runs += 1;
      return new Promise<TDaemonStart>((resolve) => {
        finish = resolve;
      });
    });
    const first = attachment.start();
    const second = attachment.start();
    expect(second).toBe(first);
    expect(runs).toBe(1);
    finish(at(4003));
    await first;
    void attachment.start();
    expect(runs).toBe(2);
  });
});

describe('ordinary desktop workspace recovery', () => {
  const running: TDaemonStart = {
    ok: true, endpoint: { id: 'one', port: 4000, url: 'ws://127.0.0.1:4000?token=a' },
  };
  const replacement: TDaemonStart = {
    ok: true, endpoint: { id: 'two', port: 4001, url: 'ws://127.0.0.1:4001?token=b' },
  };
  const failed: TDaemonStart = { ok: false, detail: 'Could not start' };
  async function fixture(initial: TDaemonStart = running) {
    const launch = vi.fn(async () => replacement).mockResolvedValueOnce(initial);
    const daemon = createDaemonAttachment(launch);
    await daemon.start();
    const trust = vi.fn(async () => false);
    const forget = vi.fn();
    const restricted = vi.fn(() => false);
    const isPlain = vi.fn(async () => true);
    const now = vi.fn(() => 0);
    const recovery = createWorkspaceRecovery({
      daemon, now, restricted, isPlain, forgetProviderReferences: forget, askTrust: trust,
      inFolderOrder: (work) => work(),
    });
    const page = { current: vi.fn(() => true), reload: vi.fn(), explain: vi.fn() };
    const document = recovery.open();
    const recover = () => recovery.request(page, document);
    return { recovery, page, recover, launch, trust, forget, restricted, isPlain, now };
  }

  it('recovers a failed launch, retaining the retry budget across document reloads', async () => {
    const { recovery, page, recover, launch, now } = await fixture(failed);
    launch.mockResolvedValueOnce(failed);
    expect(await recover()).toBe('retry');
    expect(page.explain).toHaveBeenCalledWith('Could not start');
    expect(page.reload).not.toHaveBeenCalled();
    now.mockReturnValue(5000);
    expect(await recover()).toBe('reloading');
    expect(page.reload).toHaveBeenCalledTimes(1);
    const next = recovery.open();
    expect(await recovery.request(page, next)).toBe('retry');
    expect(launch).toHaveBeenCalledTimes(3);
    expect(await recover()).toBe('unavailable');
  });

  it('lets the socket retry a live endpoint, while explicit reconnect still reloads', async () => {
    const { recovery, page, recover, launch } = await fixture();
    launch.mockResolvedValue(running);
    expect(await recover()).toBe('retry');
    expect(page.explain).not.toHaveBeenCalled();
    expect(page.reload).not.toHaveBeenCalled();
    expect(await recovery.request(page)).toBe('reloading');
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('asks for revoked trust instead of starting and preserves Restricted on recovery', async () => {
    const { recover, page, launch, trust } = await fixture();
    trust.mockResolvedValue(true);
    expect(await recover()).toBe('reloading');
    expect(launch).toHaveBeenCalledTimes(1);
    expect(page.reload).toHaveBeenCalledTimes(1);
    const other = await fixture();
    other.restricted.mockReturnValue(true);
    expect(await other.recover()).toBe('reloading');
    expect(other.trust).not.toHaveBeenCalled();
    expect(other.forget).toHaveBeenCalledOnce();
  });

  it('checks the current conversation mode before a previously plain window can ask for trust', async () => {
    const { recover, isPlain, trust, launch } = await fixture();
    isPlain.mockResolvedValue(false);
    expect(await recover()).toBe('unavailable');
    expect(trust).not.toHaveBeenCalled();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('starts once for two simultaneous losses and retires the document before the new one loads', async () => {
    const { recover, page, launch, trust } = await fixture();
    expect(await Promise.all([recover(), recover()])).toEqual(['reloading', 'reloading']);
    expect(await recover()).toBe('unavailable');
    expect(trust).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(page.reload).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent requests and drops both when switching folders during trust review', async () => {
    const { recover, recovery, page, launch, trust } = await fixture();
    const question = heldCall<boolean>();
    trust.mockImplementation(question.call);
    const first = recover();
    const second = recover();
    await question.made;
    recovery.invalidate();
    question.resolve(false);
    expect(await Promise.all([first, second])).toEqual(['unavailable', 'unavailable']);
    expect(trust).toHaveBeenCalledTimes(1);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(page.reload).not.toHaveBeenCalled();
  });

  it('ignores an ineligible document before trust and a closed window after launch', async () => {
    const { recover, page, launch, trust } = await fixture();
    page.current.mockReturnValue(false);
    expect(await recover()).toBe('unavailable');
    expect(trust).not.toHaveBeenCalled();
    page.current.mockReturnValue(true);
    const start = heldCall<TDaemonStart>();
    launch.mockImplementation(start.call);
    const request = recover();
    await start.made;
    page.current.mockReturnValue(false);
    start.resolve(replacement);
    expect(await request).toBe('unavailable');
    expect(page.reload).not.toHaveBeenCalled();
  });
});

describe('buildPickedFiles (the composer attach dialog)', () => {
  it('pairs each chosen path with its basename and injected size', () => {
    const sizes: Record<string, number> = {
      '/repo/src/a.ts': 120,
      '/repo/README.md': 4096,
    };
    expect(buildPickedFiles(Object.keys(sizes), (path) => sizes[path])).toEqual([
      { path: '/repo/src/a.ts', name: 'a.ts', size: 120 },
      { path: '/repo/README.md', name: 'README.md', size: 4096 },
    ]);
  });

  it('drops a path whose size cannot be read, instead of throwing', () => {
    const files = buildPickedFiles(['/repo/gone.txt', '/repo/here.txt'], (path) =>
      path.endsWith('here.txt') ? 10 : undefined,
    );
    expect(files).toEqual([{ path: '/repo/here.txt', name: 'here.txt', size: 10 }]);
  });

  it('answers an empty list for no paths', () => {
    expect(buildPickedFiles([], () => 0)).toEqual([]);
  });
});

describe('resolveOpenPathTarget (the Project panel Memory "Open in editor")', () => {
  const cwd = `${sep}repo`;

  it('resolves a workspace-relative path against cwd', () => {
    expect(resolveOpenPathTarget(cwd, `.cedar${sep}memory${sep}MEMORY.md`)).toBe(
      `${sep}repo${sep}.cedar${sep}memory${sep}MEMORY.md`,
    );
  });

  it('accepts an absolute path already inside the workspace', () => {
    expect(resolveOpenPathTarget(cwd, `${sep}repo${sep}notes.md`)).toBe(`${sep}repo${sep}notes.md`);
  });

  it('refuses a path that escapes the workspace with ..', () => {
    expect(resolveOpenPathTarget(cwd, `..${sep}outside.md`)).toBeUndefined();
  });

  it('refuses an absolute path outside the workspace', () => {
    expect(resolveOpenPathTarget(cwd, `${sep}etc${sep}passwd`)).toBeUndefined();
  });

  it('refuses an empty path', () => {
    expect(resolveOpenPathTarget(cwd, '')).toBeUndefined();
  });

  it('accepts the workspace root itself', () => {
    expect(resolveOpenPathTarget(cwd, '.')).toBe(cwd);
  });
});

describe('buildContentSecurityPolicy', () => {
  it("lets the page reach only the daemon's loopback port", () => {
    expect(buildContentSecurityPolicy(4321)).toContain('connect-src ws://127.0.0.1:4321;');
  });

  it('lets the page reach nothing when there is no daemon', () => {
    expect(buildContentSecurityPolicy(undefined)).toContain("connect-src 'none';");
  });

  it('frames only its own origin and keeps running only its own scripts', () => {
    for (const port of [4321, undefined]) {
      const policy = buildContentSecurityPolicy(port);
      expect(policy).toContain("frame-src 'self'");
      expect(policy).toContain("script-src 'self'");
    }
  });
});

describe('the app sandbox page policy', () => {
  const pagePolicy = () => {
    const html = readFileSync(
      join(__dirname, '../../../../packages/agent-gui-web/public/app-sandbox.html'),
      'utf8',
    );
    return /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/u.exec(html)?.[1];
  };

  it('equals the policy the page declares itself: no connection, only its inline script, no frame', () => {
    const policy = buildAppSandboxContentSecurityPolicy();
    expect(policy).toBe(pagePolicy());
    expect(policy).toContain("connect-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline'");
    expect(policy).toContain("frame-src 'none'");
  });
});

describe('selectRendererResponsePolicy', () => {
  const sandboxPath = join(tmpdir(), 'Cedar Agent', 'Résumé app', 'renderer', 'app-sandbox.html');
  const sandboxUrl = pathToFileURL(sandboxPath).href;
  const hostPolicy = { 'Content-Security-Policy': [buildContentSecurityPolicy(4321)] };
  const select = (url: string, resourceType = 'subFrame') =>
    selectRendererResponsePolicy({ url, resourceType, sandboxPath, port: 4321 });

  it.each([
    ['the exact page', sandboxUrl],
    ['the page with a query and fragment', `${sandboxUrl}?q=1#h`],
    ['a packaged path with spaces and non-ASCII characters, percent-encoded', sandboxUrl],
  ])('gives %s its own policy and an empty connection allowlist', (_name, url) => {
    expect(sandboxUrl).toContain('%20');
    expect(select(url)).toEqual({
      'Content-Security-Policy': [buildAppSandboxContentSecurityPolicy()],
      'Connection-Allowlist': ['()'],
    });
  });

  it.each([
    ['the page loaded as the main frame', sandboxUrl, 'mainFrame'],
    ['the renderer page', pathToFileURL(join(dirname(sandboxPath), 'index.html')).href, 'subFrame'],
    [
      'the same name in assets',
      pathToFileURL(join(dirname(sandboxPath), 'assets', 'app-sandbox.html')).href,
      'subFrame',
    ],
    [
      'the same name in another folder',
      pathToFileURL(join(tmpdir(), 'app-sandbox.html')).href,
      'subFrame',
    ],
    ['a backup copy', `${sandboxUrl}.bak`, 'subFrame'],
    ['a loopback http page', 'http://127.0.0.1:4321/app-sandbox.html', 'subFrame'],
  ])('gives %s the renderer policy only', (_name, url, resourceType) => {
    expect(select(url, resourceType)).toEqual(hostPolicy);
  });
});

describe('which folder the app works on', () => {
  const folders = new Set(['/work/alpha', '/work/beta']);
  const isDirectory = (path: string) => folders.has(path);

  it('keeps a dev or e2e run on the folder it was started from', () => {
    expect(
      chooseInitialWorkspace({ isPackaged: false, launchCwd: '/repo', recentFolders: ['/work/alpha'], isDirectory }),
    ).toBe('/repo');
  });

  it('never opens a packaged app on its launch folder, such as / from Finder or the Dock', () => {
    expect(chooseInitialWorkspace({ isPackaged: true, launchCwd: '/', recentFolders: [], isDirectory: () => true })).toBeUndefined();
  });

  it('reopens the most recent folder that still exists in a packaged app', () => {
    expect(
      chooseInitialWorkspace({
        isPackaged: true,
        launchCwd: '/',
        recentFolders: ['/work/removed', 'relative/path', '/work/beta', '/work/alpha'],
        isDirectory,
      }),
    ).toBe('/work/beta');
  });

  it('moves an opened folder to the front of the recent list once, within the limit', () => {
    expect(rememberRecentFolder(['/a', '/b', '/c'], '/b')).toEqual(['/b', '/a', '/c']);
    const full = Array.from({ length: RECENT_FOLDER_LIMIT }, (_, index) => `/f${index}`);
    const next = rememberRecentFolder(full, '/new');
    expect(next).toHaveLength(RECENT_FOLDER_LIMIT);
    expect(next[0]).toBe('/new');
    expect(next).not.toContain(`/f${RECENT_FOLDER_LIMIT - 1}`);
  });

  it('reads a damaged or foreign recent list as empty and keeps only absolute paths', () => {
    expect(parseRecentFolders(undefined)).toEqual([]);
    expect(parseRecentFolders('not json')).toEqual([]);
    expect(parseRecentFolders('{"folders":[]}')).toEqual([]);
    expect(parseRecentFolders('["/a", 3, "rel", "/b"]')).toEqual(['/a', '/b']);
  });

  it('shows invisible characters in folder labels and keeps the chosen path for actions', () => {
    const folder = '/work/a\u202eb\n<U+000A>\u200b';
    const label = 'a<U+202E>b<U+000A><U+003C>U+000A><U+200B>';
    const stored = rememberRecentFolder([], folder);
    expect(windowTitle('Robota', folder)).toBe(`${label} — Robota`);
    expect(windowTitle('Robota', '/work/\u{1f469}\u200d\u{1f4bb}')).toBe(
      '\u{1f469}\u200d\u{1f4bb} — Robota',
    );
    const [recent] = parseRecentFolders(JSON.stringify(stored));
    const opened: string[] = [];
    const item = recentFolderItem(recent!, (path) => opened.push(path));
    expect(item.label).toBe(`/work/${label}`);
    expect(folderLabel(folder)).toBe(item.label);
    item.click();
    expect(opened).toEqual([folder]);
  });

  it('names the open folder in the window title', () => {
    expect(windowTitle('Robota', '/work/alpha')).toBe('alpha — Robota');
    expect(windowTitle('Robota', '/')).toBe('/ — Robota');
    expect(windowTitle('Robota', undefined)).toBe('Robota');
  });
});
