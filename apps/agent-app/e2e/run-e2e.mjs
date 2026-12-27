/**
 * Desktop smoke test — only what the Electron shell itself owns. The GUI's user scenarios run in a plain
 * browser in packages/agent-gui-web (`test:e2e`).
 *
 * Launches the REAL built app (Playwright `_electron`) with the deterministic scripted sidecar as its
 * configured CLI fixture, and checks: the shell starts the workspace daemon and the page connects with its token;
 * a turn round-trips; closing the window leaves the daemon running, and the next launch reattaches
 * to that same daemon and its conversation. Interruptions recover without a user action. A failed
 * start preserves the draft, restricted mode stays restricted and revoked trust requires a new answer.
 * In a folder not trusted yet the window asks first, and starts the daemon
 * Restricted or after the grant, as answered.
 *
 * Run: `pnpm --filter @robota-sdk/agent-app test:e2e` (wraps this in `xvfb-run`; on macOS run it with node).
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import electronPath from 'electron';
import { _electron as electron } from 'playwright';

import { buildProductTestEnvironment, readDesktopTestIdentity } from './product-fixture.mjs';
import { resolveProductConfig } from '@robota-sdk/product-config';
import { createCliRuntimeContext } from '../../../packages/agent-cli/src/product/runtime-context.ts';
import {
  requestWorkspaceRootBroker,
  startWorkspaceRootBroker,
  workspaceRootBrokerEndpoint,
} from '../../../packages/agent-local-host/src/index.ts';


/** One line of output (scripts write to the streams directly). */
const line = (text) => `${text}\n`;

const here = dirname(fileURLToPath(import.meta.url));
const mainJs = join(here, '..', 'dist', 'electron', 'main.js');
const sidecar = join(here, '..', '..', '..', 'packages', 'agent-gui-web', 'e2e', 'scripted-sidecar.mjs');
chmodSync(sidecar, 0o755); // spawnable via its shebang

const stateDir = mkdtempSync(join(tmpdir(), 'agent-app-e2e-'));
const statePath = join(stateDir, 'daemon.json');

let failures = 0;
const check = (label, ok) => {
  process.stdout.write(line(`${ok ? '✓' : '✗'} ${label}`));
  if (!ok) failures += 1;
};

const failFile = join(stateDir, 'fail-next-start');
const home = join(stateDir, 'home');
const productFixture = buildProductTestEnvironment(
  join(stateDir, 'product'),
  readDesktopTestIdentity(dirname(mainJs)),
);
const trustRuntime = createCliRuntimeContext(
  resolveProductConfig({ environment: productFixture.environment }), productFixture.environment,
);
const brokerEndpoint = workspaceRootBrokerEndpoint(trustRuntime.layout.userRoot);
const brokerDirectory = process.platform === 'win32'
  ? join(trustRuntime.layout.userRoot, 'root-broker') : dirname(brokerEndpoint);
mkdirSync(brokerDirectory, { recursive: true, mode: 0o700 });
const trustBroker = await startWorkspaceRootBroker(
  brokerEndpoint, brokerDirectory, trustRuntime.layout.userPaths.workspaceTrust,
);
const inheritedRuntimeEnvironment = Object.fromEntries(
  ['PATH', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'SystemRoot', 'APPDATA', 'TMPDIR', 'TEMP', 'LANG']
    .filter((key) => typeof process.env[key] === 'string')
    .map((key) => [key, process.env[key]]),
);

// Subscribe before interrupting the process. The new document pins its own port before it can work.
async function interrupt(page) {
  const pid = readDaemonPid();
  const loaded = page.waitForEvent('load', { timeout: 20_000 });
  process.kill(pid, 'SIGTERM');
  await loaded;
  return pid;
}

const readDaemon = () => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : undefined);
const readDaemonPid = () => readDaemon()?.pid;
const trustFile = join(stateDir, 'trust');

const isAlive = (pid) => {
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const launch = async (extraEnv = {}, { cwd } = {}) => {
  const application = await electron.launch({
    executablePath: electronPath,
    ...(cwd === undefined ? {} : { cwd }),
    args: ['--no-sandbox', '--disable-gpu', mainJs],
    // The shell runs the deterministic CLI fixture; state and trust are isolated to this test.
    env: {
      ...inheritedRuntimeEnvironment,
      HOME: home,
      USERPROFILE: home,
      ...productFixture.environment,
      PRODUCT_GUI_SIDECAR_CMD: sidecar,
      PRODUCT_E2E_DAEMON_STATE: statePath,
      ...extraEnv,
    },
  });
  // A detached daemon can retain Electron's output pipes after the window's process exits.
  // Playwright waits for those pipes to close; only the shell process owns this launch's lifetime.
  const shell = application.process();
  shell.once('exit', () => {
    for (const stream of shell.stdio) stream?.destroy();
  });
  return application;
};

async function closeApplication(application) {
  const closed = application.waitForEvent('close', { timeout: 10_000 });
  // Return the debugger reply before quitting; the detached daemon may retain its socket too.
  await application.evaluate(({ app }) => { setImmediate(() => app.quit()); });
  await closed;
}

const connected = (page) =>
  page.locator('.agent-gui-status[data-status="connected"]').waitFor({ timeout: 20_000 });

let firstPid;
try {
  const app = await launch();
  try {
    const page = await app.firstWindow();
    const policyMessages = [];
    page.on('console', (message) => {
      if (/Content Security Policy|Refused to/u.test(message.text())) policyMessages.push(message.text());
    });
    await connected(page);
    firstPid = readDaemonPid();
    check('the window connects to the token-gated daemon it started', isAlive(firstPid));
    await page.getByLabel('message').fill('hi there');
    await page.getByLabel('message').press('Enter');
    await page.getByText('Hello from the scripted agent.').waitFor({ timeout: 10_000 });
    check('a turn round-trips through the desktop shell', true);

    // The App menu's "Settings…" (id `open-settings`, ⌘,/Ctrl+,) — clicked through the
    // main process rather than a synthetic key event, the reliable path in headless/CI Linux.
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById('open-settings')?.click(),
    );
    await page.getByRole('dialog', { name: 'Settings' }).waitFor({ timeout: 10_000 });
    check('the Settings… menu item opens the Settings screen', true);
    await page.getByRole('button', { name: 'Close Settings' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).waitFor({ state: 'detached' });

    // Setting an application menu at all replaces Electron's built-in one; confirm Edit's Copy role
    // is still there, so the composer keeps its normal cut/copy/paste shortcuts.
    const hasCopyRole = await app.evaluate(({ Menu }) => {
      const walk = (items) =>
        items.some((item) => item.role === 'copy' || (item.submenu && walk(item.submenu.items)));
      const menu = Menu.getApplicationMenu();
      return menu ? walk(menu.items) : false;
    });
    check('the Edit menu still offers Copy (composer shortcuts keep working)', hasCopyRole);

    // The meta policy in the page allows any loopback port; only the response header pins the daemon's
    // exact port. A violation here therefore proves the header policy is enforced on the file:// renderer.
    const daemonUrl = readDaemon()?.url;
    const blockedSocket = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const timer = setTimeout(() => resolve(undefined), 5_000);
          document.addEventListener(
            'securitypolicyviolation',
            (event) => {
              clearTimeout(timer);
              resolve({ directive: event.violatedDirective, blocked: event.blockedURI });
            },
            { once: true },
          );
          try {
            new WebSocket('ws://127.0.0.1:9/');
          } catch {
            // a thrown error is not a policy report
          }
        }),
    );
    console.log(`port-pin probe: daemon=${daemonUrl} violation=${JSON.stringify(blockedSocket)}`);
    check(
      'the header policy pins the renderer to the daemon port (a socket to another loopback port is blocked)',
      blockedSocket?.directive?.startsWith('connect-src') === true,
    );

    // The bundled app sandbox page is the only page the renderer frames. On an engine without native
    // network isolation it must say so (and run nothing); an engine that has it needs this check updated.
    const versions = await app.evaluate(() => ({
      electron: process.versions.electron,
      chrome: process.versions.chrome,
    }));
    console.log(`engine: electron ${versions.electron}, chrome ${versions.chrome}`);
    const chromeMajor = Number.parseInt(versions.chrome, 10);
    check(
      `the engine (chrome ${versions.chrome}) lacks native app-view isolation; update the sandbox frame check for an engine that has it`,
      chromeMajor < 158,
    );
    await page.getByLabel('message').fill('show app view');
    await page.getByLabel('message').press('Enter');
    const sandboxFrame = page.locator('iframe[title^="App from"]');
    await sandboxFrame.waitFor({ timeout: 20_000 });
    check('the app view frame is sandboxed to scripts only', (await sandboxFrame.getAttribute('sandbox')) === 'allow-scripts');
    const frameSource = new URL((await sandboxFrame.getAttribute('src')) ?? 'about:blank');
    const bundledSandbox = realpathSync(join(here, '..', 'dist', 'renderer', 'app-sandbox.html'));
    check(
      'the app view frame loads the bundled app sandbox page',
      frameSource.protocol === 'file:' && realpathSync(decodeURIComponent(frameSource.pathname)) === bundledSandbox,
    );
    await page
      .frameLocator('iframe[title^="App from"]')
      .getByText('App views are unavailable because this browser cannot enforce their network isolation.', {
        exact: true,
      })
      .waitFor({ timeout: 20_000 });
    check('the sandbox page runs its script and refuses the app view with its reason', true);
    check(
      'the sandbox frame holds no nested frame',
      (await page.frameLocator('iframe[title^="App from"]').locator('iframe').count()) === 0,
    );
    check(
      'no policy refusal of the sandbox frame or its inline script',
      !policyMessages.some((message) => /Refused to frame|Refused to execute inline script/u.test(message)),
    );
  } catch (err) {
    check(`first launch threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(app);
  }
  check('closing the window leaves the daemon running', isAlive(firstPid));

  const again = await launch();
  try {
    const page = await again.firstWindow();
    await connected(page);
    check('the next launch reattaches to the same daemon', readDaemonPid() === firstPid);
    await page.getByText('Hello from the scripted agent.').waitFor({ timeout: 10_000 });
    check('the conversation from the first launch is still there', true);
  } catch (err) {
    check(`second launch threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(again);
  }

  const stopped = await launch();
  try {
    const page = await stopped.firstWindow();
    await connected(page);
    const input = page.getByLabel('message');
    await input.fill('Keep this unsent draft.');
    const stoppedPid = await interrupt(page);
    await connected(page);
    const restartedPid = readDaemonPid();
    check('an open workspace replaces its stopped runtime without a click',
      restartedPid !== stoppedPid && isAlive(restartedPid));
    await page.locator('textarea[aria-label="message"]:not([readonly])').waitFor();
    check('the unfinished message returns to the same chat', await input.inputValue() === 'Keep this unsent draft.');
    await input.press('Enter');
    await page.getByText('Hello from the scripted agent.').waitFor({ timeout: 10_000 });
    check('a recovered workspace submits once', await page.getByText('Keep this unsent draft.', { exact: true }).count() === 1);
  } catch (err) {
    check(`workspace recovery check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(stopped);
  }

  const interrupted = await launch({ PRODUCT_E2E_DAEMON_FAIL_FILE: failFile });
  try {
    const page = await interrupted.firstWindow();
    await connected(page);
    const draft = page.getByLabel('message');
    await draft.fill('Finish this after access returns.');
    writeFileSync(failFile, 'needs action');
    const pid = readDaemonPid();
    process.kill(pid, 'SIGTERM');
    const instructions = page.getByText(new RegExp(`${productFixture.identity.identity.cliName} trust`));
    await instructions.waitFor({ timeout: 20_000 });
    check('a workspace needing action keeps the draft and explains what to do',
      await draft.inputValue() === 'Finish this after access returns.' && !await draft.isEditable());
    const loaded = page.waitForEvent('load', { timeout: 20_000 });
    rmSync(failFile);
    await loaded;
    await connected(page);
    check('restored access clears the instructions and releases the correct draft',
      !await instructions.isVisible() && await draft.isEditable() &&
      await draft.inputValue() === 'Finish this after access returns.');
    check('a failed restart recovers without opening a second window or resending a turn',
      !existsSync(failFile) && pid !== readDaemonPid() && interrupted.windows().length === 1 &&
      await page.getByText('Hello from the scripted agent.').count() === 0);
  } catch (err) {
    check(`interruption check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(interrupted);
    rmSync(failFile, { force: true });
  }

  // A folder not trusted yet. Nothing starts until the person answers.
  const stopRecordedDaemon = () => {
    const pid = readDaemonPid();
    if (isAlive(pid)) process.kill(pid, 'SIGTERM');
    rmSync(statePath, { force: true });
  };
  stopRecordedDaemon();
  const askedRestricted = await launch({
    PRODUCT_E2E_TRUST_FILE: trustFile,
    CUSTOM_PROVIDER_KEY: 'must-not-reach-restricted-daemon',
    PROVIDER_DESTINATION_URL: 'https://provider.example.test/api',
    HTTPS_PROXY: 'https://proxy.example.test:8443',
    AMBIENT_PRIVATE_SENTINEL: 'must-not-reach-cli',
  });
  try {
    const page = await askedRestricted.firstWindow();
    const dialog = page.getByRole('dialog', { name: 'Do you trust this folder?' });
    await dialog.waitFor({ timeout: 20_000 });
    check('an untrusted folder asks first, and nothing has started', readDaemon() === undefined);
    await dialog.getByRole('button', { name: 'Start Restricted' }).click();
    await connected(page);
    check('Start Restricted starts the daemon Restricted and connects', readDaemon()?.restricted === true);
    check(
      'Restricted daemon receives no provider or transport environment references',
      JSON.stringify(readDaemon()?.providerEnvironment) === '{}',
    );
    check('Start Restricted leaves the folder untrusted', !existsSync(trustFile));
    await interrupt(page);
    await connected(page);
    check('automatic recovery stays Restricted without importing provider credentials',
      readDaemon()?.restricted === true && JSON.stringify(readDaemon()?.providerEnvironment) === '{}');
  } catch (err) {
    check(`restricted-answer check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(askedRestricted);
  }

  stopRecordedDaemon();
  const askedTrust = await launch({
    PRODUCT_E2E_TRUST_FILE: trustFile,
    CUSTOM_PROVIDER_KEY: 'synthetic-provider-reference',
    PROVIDER_DESTINATION_URL: 'https://provider.example.test/api',
    HTTPS_PROXY: 'https://proxy.example.test:8443',
    AMBIENT_PRIVATE_SENTINEL: 'must-not-reach-cli',
  });
  try {
    const page = await askedTrust.firstWindow();
    const dialog = page.getByRole('dialog', { name: 'Do you trust this folder?' });
    await dialog.waitFor({ timeout: 20_000 });
    await dialog.getByRole('button', { name: 'Trust folder' }).click();
    await connected(page);
    check(
      'Trust folder records the grant, then starts the daemon with the project configuration',
      readFileSync(trustFile, 'utf8') === 'trusted' && readDaemon()?.restricted === false,
    );
    check(
      'daemon receives trusted named provider/destination/proxy refs and excludes unrelated ambient secrets',
      JSON.stringify(readDaemon()?.providerEnvironment) === JSON.stringify({
        customProviderKey: 'synthetic-provider-reference',
        destination: 'https://provider.example.test/api',
        proxy: 'https://proxy.example.test:8443',
      }),
    );
    rmSync(trustFile, { force: true });
    const pid = await interrupt(page);
    await page.getByRole('dialog', { name: 'Do you trust this folder?' }).waitFor({ timeout: 20_000 });
    check('recovery asks for revoked trust before a new daemon can start', readDaemonPid() === pid);
  } catch (err) {
    const screen = await askedTrust.windows()[0]?.locator('body').innerText().catch(() => 'unavailable');
    check(`trust-answer check threw: ${err?.message ?? err}; screen=${screen?.slice(0, 500)}`, false);
  } finally {
    await closeApplication(askedTrust);
  }

  // The CLI prepares the repository root even when the desktop opens one of its subdirectories.
  // The answer must approve the exact root the question is about: not the selected child path, and not the
  // name in the question, where the character that turns the text around is written out.
  stopRecordedDaemon();
  const nestedRoot = realpathSync(mkdtempSync(join(tmpdir(), 'agent-app-e2e-nested-\u202eroot-')));
  const nestedFolder = join(nestedRoot, 'subdir');
  const nestedTrustFile = join(stateDir, 'trust-nested');
  mkdirSync(nestedFolder);
  execFileSync('git', ['init', '--quiet', nestedRoot]);
  const nested = await launch({ PRODUCT_E2E_TRUST_FILE: nestedTrustFile }, { cwd: nestedFolder });
  try {
    const page = await nested.firstWindow();
    const question = page.getByRole('dialog', { name: 'Do you trust this folder?' });
    await question.waitFor({ timeout: 20_000 });
    const asked = await question.textContent();
    check('nested folder: the question names the repository root as a person is to read it',
      asked?.includes(nestedRoot.replace('\u202e', '<U+202E>')) === true && !asked.includes('\u202e'));
    await question.getByRole('button', { name: 'Trust folder' }).click();
    await connected(page);
    check('nested folder: the exact root is granted and its daemon starts',
      existsSync(nestedTrustFile) && readDaemon()?.workspace === nestedFolder && readDaemon()?.restricted === false);
  } catch (err) {
    const screen = await nested.windows()[0]?.locator('body').innerText().catch(() => 'unavailable');
    check(`nested-folder trust check threw: ${err?.message ?? err}; screen=${screen?.slice(0, 500)}`, false);
  } finally {
    await closeApplication(nested);
    rmSync(nestedRoot, { recursive: true, force: true });
  }

  // The composer's attach button through the REAL Electron bridge — preload -> IPC ->
  // `dialog.showOpenDialog` -> `fs.statSync`. Stubs only the dialog (via `evaluate`, in the main
  // process); everything downstream of the picked path is the real preload/main/gui-host/Composer
  // code. A fresh daemon reports a real temp directory as its workspace so the picked file resolves
  // as "inside the workspace" the same way a real project would.
  stopRecordedDaemon();
  const attachDir = mkdtempSync(join(tmpdir(), 'agent-app-e2e-attach-'));
  const attachFilePath = join(attachDir, 'notes.txt');
  writeFileSync(attachFilePath, 'scripted attachment contents');
  const attach = await launch({ PRODUCT_E2E_WORKSPACE_CWD: attachDir });
  try {
    const page = await attach.firstWindow();
    await connected(page);
    await attach.evaluate(({ dialog: electronDialog }, filePath) => {
      electronDialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] });
    }, attachFilePath);
    await page.getByRole('button', { name: 'Attach files' }).click();
    await page
      .getByRole('list', { name: 'attachments' })
      .getByText('notes.txt')
      .waitFor({ timeout: 10_000 });
    check('the attach button opens the native dialog and adds a chip for the picked file', true);
  } catch (err) {
    check(`attach check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(attach);
    rmSync(attachDir, { recursive: true, force: true });
  }

  // The app works on the folder the person chose, not the one its process was started in. The
  // shell starts in an unrelated folder; File → Open Folder… (the native dialog stubbed in the main
  // process) switches to the project, whose own daemon the window then attaches to, while the first
  // folder's daemon keeps running.
  stopRecordedDaemon();
  const launchedIn = realpathSync(mkdtempSync(join(tmpdir(), 'agent-app-e2e-launched-')));
  const chosenProject = realpathSync(mkdtempSync(join(tmpdir(), 'agent-app-e2e-project-')));
  const folders = await launch({}, { cwd: launchedIn });
  let launchedPid;
  try {
    const page = await folders.firstWindow();
    await connected(page);
    launchedPid = readDaemonPid();
    check('a dev launch serves the folder it started in', readDaemon()?.workspace === launchedIn);
    await folders.evaluate(({ dialog: electronDialog }, folder) => {
      electronDialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, chosenProject);
    await folders.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('open-folder')?.click());
    await page.waitForEvent('load', { timeout: 20_000 });
    await connected(page);
    check('Open Folder… starts the chosen folder\'s daemon and attaches to it', readDaemon()?.workspace === chosenProject);
    check('the first folder\'s daemon keeps running after the switch', launchedPid !== readDaemonPid() && isAlive(launchedPid));
    const title = await folders.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle());
    check('the window title names the chosen folder', title?.startsWith(`${basename(chosenProject)} — `) === true);
    const recent = await folders.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById('open-recent')?.submenu?.items.map((item) => item.label),
    );
    check('Open Recent lists the chosen folder first', recent?.[0] === chosenProject);

    if (process.platform === 'darwin') {
      // The app outlives its last window on macOS; the Dock's `activate` opens a new one on the same folder.
      await folders.evaluate(({ BrowserWindow }) => new Promise((resolve) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) return resolve(undefined);
        win.once('closed', () => resolve(undefined));
        win.close();
      }));
      const windowsLeft = await folders.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
      check('closing the last window keeps the app running on macOS', windowsLeft === 0);
      const reopened = folders.waitForEvent('window', { timeout: 20_000 });
      await folders.evaluate(({ app }) => app.emit('activate'));
      const second = await reopened;
      await connected(second);
      check('clicking the Dock icon reopens a window attached to the open folder', readDaemon()?.workspace === chosenProject);
    }
  } catch (err) {
    check(`open-folder check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(folders);
    if (isAlive(launchedPid)) process.kill(launchedPid, 'SIGTERM');
    rmSync(launchedIn, { recursive: true, force: true });
    rmSync(chosenProject, { recursive: true, force: true });
  }

  // Switching folders drops every answer about the previous folder. Trust lives per folder here,
  // as the real CLI's grants do: A is untrusted (answered Restricted), B was trusted beforehand, and C
  // and D are untrusted. A trust click given while a switch is under way applies to no folder.
  stopRecordedDaemon();
  const trustDir = mkdtempSync(join(tmpdir(), 'agent-app-e2e-trust-'));
  const trustFor = (folder) => join(trustDir, createHash('sha256').update(folder).digest('hex'));
  const [folderA, folderB, folderC, folderD] = ['a', 'b', 'c', 'd'].map((name) =>
    realpathSync(mkdtempSync(join(tmpdir(), `agent-app-e2e-folder-${name}-`))),
  );
  for (const folder of [folderA, folderB, folderC, folderD]) execFileSync('git', ['init', '--quiet', folder]);
  const preapproved = await requestWorkspaceRootBroker(brokerEndpoint, { op: 'prepare', root: folderB });
  if (preapproved.status !== 'prepared') throw new Error('Could not prepare the preapproved test folder.');
  const granted = await requestWorkspaceRootBroker(brokerEndpoint, {
    op: 'approve', candidate: preapproved.candidate, root: folderB,
  });
  if (granted.status !== 'trusted') throw new Error('Could not preapprove the test folder.');
  writeFileSync(trustFor(folderB), 'trusted');
  const startedPids = [];
  const switching = await launch(
    {
      PRODUCT_E2E_TRUST_DIR: trustDir,
      CUSTOM_PROVIDER_KEY: 'synthetic-provider-reference',
      PROVIDER_DESTINATION_URL: 'https://provider.example.test/api',
      HTTPS_PROXY: 'https://proxy.example.test:8443',
      // Every trust read takes a moment, so the test can click while a folder switch waits on one.
      PRODUCT_E2E_TRUST_STATUS_DELAY_MS: '1500',
    },
    { cwd: folderA },
  );
  const chooseFolder = async (folder) => {
    await switching.evaluate(({ dialog: electronDialog }, picked) => {
      electronDialog.showOpenDialog = async () => ({ canceled: false, filePaths: [picked] });
    }, folder);
    await switching.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('open-folder')?.click());
  };
  try {
    const page = await switching.firstWindow();
    const question = page.getByRole('dialog', { name: 'Do you trust this folder?' });
    await question.waitFor({ timeout: 20_000 });
    await question.getByRole('button', { name: 'Start Restricted' }).click();
    await connected(page);
    startedPids.push(readDaemonPid());
    check('folder A starts Restricted as answered', readDaemon()?.workspace === folderA && readDaemon()?.restricted === true);

    let loaded = page.waitForEvent('load', { timeout: 20_000 });
    await chooseFolder(folderB);
    await loaded;
    await connected(page);
    startedPids.push(readDaemonPid());
    check(
      'a trusted folder opened after a Restricted one starts unrestricted, with its own provider references',
      readDaemon()?.workspace === folderB &&
        readDaemon()?.restricted === false &&
        readDaemon()?.providerEnvironment?.customProviderKey === 'synthetic-provider-reference',
    );

    loaded = page.waitForEvent('load', { timeout: 20_000 });
    await chooseFolder(folderC);
    await loaded;
    await question.waitFor({ timeout: 20_000 });
    check(
      'an untrusted folder opened after a trusted one is asked about, by name, before anything starts',
      (await question.textContent())?.includes(folderC) === true && readDaemon()?.workspace === folderB,
    );

    // Switch to D, then click Trust on C's question while the switch waits on D's trust read: the
    // answer was about C, which is being left, so it applies to neither C nor D (whose question was
    // not shown yet).
    loaded = page.waitForEvent('load', { timeout: 20_000 });
    await chooseFolder(folderD);
    await question.getByRole('button', { name: 'Trust folder' }).click();
    await loaded;
    await question.waitFor({ timeout: 20_000 });
    await page.waitForFunction((folder) => document.body.textContent?.includes(folder), folderD, { timeout: 20_000 });
    check(
      'a trust answer given during a folder switch is not applied to either folder',
      !existsSync(trustFor(folderC)) && !existsSync(trustFor(folderD)) && readDaemon()?.workspace === folderB,
    );
  } catch (err) {
    check(`folder-switch trust check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(switching);
    for (const pid of startedPids) if (isAlive(pid)) process.kill(pid, 'SIGTERM');
    rmSync(statePath, { force: true });
    for (const folder of [trustDir, folderA, folderB, folderC, folderD]) rmSync(folder, { recursive: true, force: true });
  }

  const refused = await launch({ PRODUCT_E2E_DAEMON_FAIL: '1' });
  try {
    const page = await refused.firstWindow();
    await page.getByText(new RegExp(`${productFixture.identity.identity.cliName} trust`)).waitFor({ timeout: 20_000 });
    check(
      'a persistent startup failure explains the required action without keeping the window animating',
      await page.evaluate(() => document.getAnimations().every((animation) => animation.effect?.getTiming().iterations !== Infinity)),
    );
  } catch (err) {
    check(`fatal-state check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(refused);
  }

  stopRecordedDaemon();
  writeFileSync(failFile, 'once');
  const neverStarted = await launch({ PRODUCT_E2E_DAEMON_FAIL_FILE: failFile });
  try {
    const page = await neverStarted.firstWindow();
    await connected(page);
    check('the first launch recovers from a transient failure without any user action',
      !existsSync(failFile) && isAlive(readDaemonPid()));
  } catch (err) {
    check(`automatic startup check threw: ${err?.message ?? err}`, false);
  } finally {
    await closeApplication(neverStarted);
    rmSync(failFile, { force: true });
  }
} finally {
  const pid = readDaemonPid();
  if (isAlive(pid)) process.kill(pid, 'SIGTERM');
  await trustBroker.close();
  rmSync(stateDir, { recursive: true, force: true });
}

process.stdout.write(line(failures === 0 ? '\nE2E PASSED' : `\nE2E FAILED (${failures})`));
process.exit(failures === 0 ? 0 : 1);
