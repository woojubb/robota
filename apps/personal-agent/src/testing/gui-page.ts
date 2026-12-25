/**
 * The web UI in a real Chromium, reached the way a person reaches it. A wait on a page signed in here has
 * no time limit of its own: it ends when what it waits for happens, and only the test runner gives up.
 */
import type { Locator, Page } from 'playwright';
import type { IBrowserLauncher } from './browser-driver.js';
import type { IHarness } from './harness.js';

/** Signs in with the access code; resolves once the chat is connected, since it drops a message before that. */
export async function signIn(page: Page, url: string, accessCode: string): Promise<void> {
  page.setDefaultTimeout(0);
  await page.goto(url);
  await page.fill('input[name=code]', accessCode);
  await page.click('button[type=submit]');
  await chatConnected(page);
}

/** Resolves once the open chat takes a message; its welcome is on the page before its connection is up. */
export async function chatConnected(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Attach files', disabled: false }).waitFor();
}

/** A browser of its own on the agent's page, signed in, saying yes to what the page asks. */
export async function openGui(
  chromium: IBrowserLauncher,
  target: IHarness,
  viewport = { width: 1400, height: 820 },
): Promise<{ page: Page; close: () => Promise<void> }> {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport });
  page.on('dialog', (dialog) => void dialog.accept());
  const gui = target.local.gui!;
  await signIn(page, gui.url, gui.accessCode);
  return { page, close: () => browser.close() };
}

/** Does `act` and resolves once the agent has answered the request it makes the page send. */
export async function answered(
  page: Page,
  method: 'GET' | 'POST',
  path: string,
  act: () => Promise<void>,
): Promise<void> {
  const answer = page.waitForResponse(
    (response) =>
      response.request().method() === method &&
      new URL(response.url()).pathname.endsWith(`/api/${path}`),
  );
  await Promise.all([answer, act()]);
}

/** The agent's message holding `text` once its turn is over: one still arriving cannot be copied yet. */
export function finishedMessage(page: Page, text: string): Locator {
  return page
    .locator('.gui-prose')
    .filter({ hasText: text, has: page.getByRole('button', { name: 'Copy message' }) });
}
