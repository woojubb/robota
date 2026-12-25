import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveGuiRoot } from '../../base/server/page.js';
import { findChromium } from '../../testing/browser-driver.js';
import { answered, chatConnected, finishedMessage, openGui } from '../../testing/gui-page.js';
import { startHarness } from '../../testing/harness.js';
import { toolResults } from '../../testing/scripted-model.js';
import { virtualHostFetch } from '../../testing/stand-in-connector.js';
import { SHIPPING_TEXT, startStandInSite } from '../../testing/stand-in-site.js';
import { startStandInWebhook } from '../../testing/stand-in-webhook.js';

import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from 'playwright';
import type { IHarness } from '../../testing/harness.js';

const chromium = findChromium();

let harness: IHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const open = (target: IHarness, viewport?: { width: number; height: number }) =>
  openGui(chromium!, target, viewport);

const tabNames = async (page: Page): Promise<string[]> =>
  page
    .getByRole('navigation', { name: 'Menu' })
    .getByRole('list', { name: 'Tabs' })
    .getByRole('button')
    .allInnerTexts();

describe.skipIf(chromium === undefined || resolveGuiRoot() === undefined)(
  'the menu in a real browser',
  () => {
    it('lists tabs, spaces as tabs in the order the person chose, and keeps that order', async () => {
      harness = await startHarness({ gui: true });
      const { page, close } = await open(harness);
      try {
        const menu = page.getByRole('navigation', { name: 'Menu' });
        const tabs = menu.getByRole('list', { name: 'Tabs' });
        const tab = (name: string) => tabs.getByRole('button', { name, exact: true });
        expect(await tabNames(page)).toEqual([
          'Chat',
          'Feed',
          'Ideas',
          'Goals',
          'Library',
          'Connectors',
          'Browse',
        ]);
        await menu.getByText('Side chats you start appear here.').waitFor();
        await menu.getByText(/drag the tabs above to reorder them/u).waitFor();

        await menu.getByRole('button', { name: 'Create space' }).click();
        const form = page.getByRole('form', { name: 'New space' });
        await form.getByRole('textbox', { name: 'Name' }).fill('Garden');
        await form.getByRole('button', { name: 'Save space' }).click();
        await page.getByRole('heading', { name: 'Garden', level: 1 }).waitFor();
        await tab('Garden').waitFor();
        expect(await tabNames(page)).toEqual([
          'Chat',
          'Feed',
          'Ideas',
          'Goals',
          'Library',
          'Connectors',
          'Browse',
          'Garden',
        ]);

        // Move Library up with the keyboard, and Garden to the top by dragging. Each move is saved
        // before the next, since two saves under way at once may reach the agent in either order.
        const moving = (act: () => Promise<void>) => answered(page, 'POST', 'layout', act);
        await page.locator('[aria-busy="false"]').filter({ has: menu }).waitFor();
        await tab('Library').focus();
        await moving(() => page.keyboard.press('Alt+ArrowUp'));
        await moving(() =>
          tabs
            .getByRole('listitem')
            .filter({ hasText: 'Garden' })
            .dragTo(tabs.getByRole('listitem').filter({ hasText: 'Chat' })),
        );
        expect(await tabNames(page)).toEqual([
          'Garden',
          'Chat',
          'Feed',
          'Ideas',
          'Library',
          'Goals',
          'Connectors',
          'Browse',
        ]);
        // Alt+Down twice in a row: the moved tab keeps focus, so the second press moves it again.
        await tab('Chat').focus();
        await moving(() => page.keyboard.press('Alt+ArrowDown'));
        expect(await tab('Chat').evaluate((moved) => moved === document.activeElement)).toBe(true);
        await moving(() => page.keyboard.press('Alt+ArrowDown'));
        const moved = [
          'Garden',
          'Feed',
          'Ideas',
          'Chat',
          'Library',
          'Goals',
          'Connectors',
          'Browse',
        ];
        expect(await tabNames(page)).toEqual(moved);
        expect(
          JSON.parse(readFileSync(join(harness.stateDir, 'layout', 'layout.json'), 'utf8')).tabs,
        ).toEqual([
          expect.stringMatching(/^space:/u),
          'feed',
          'ideas',
          'chat',
          'library',
          'goals',
          'connectors',
          'browse',
        ]);

        // The order follows the person to a fresh page.
        await page.reload();
        // The access cookie usually survives the reload; the code page appears only if it did not.
        if ((await page.locator('input[name=code]').count()) > 0) {
          await page.fill('input[name=code]', harness.local.gui!.accessCode);
          await page.click('button[type=submit]');
        }
        await chatConnected(page);
        await tab('Garden').waitFor();
        expect(await tabNames(page)).toEqual(moved);

        // Renaming a space renames its tab; deleting it takes it out of the tabs.
        await tab('Garden').click();
        await page.getByRole('button', { name: 'Edit' }).click();
        const edit = page.getByRole('form', { name: 'Edit space' });
        await edit.getByRole('textbox', { name: 'Name' }).fill('Vegetable garden');
        await edit.getByRole('button', { name: 'Save space' }).click();
        await tab('Vegetable garden').waitFor();
        expect(await tabNames(page)).toEqual([
          'Vegetable garden',
          'Feed',
          'Ideas',
          'Chat',
          'Library',
          'Goals',
          'Connectors',
          'Browse',
        ]);
        await page.getByRole('button', { name: 'Delete' }).click();
        await tab('Vegetable garden').waitFor({ state: 'detached' });
        expect(await tabNames(page)).toEqual([
          'Feed',
          'Ideas',
          'Chat',
          'Library',
          'Goals',
          'Connectors',
          'Browse',
        ]);
      } finally {
        await close();
      }
    });

    it('saves a notification address in Settings, sends it a test, and counts waiting questions in the tab title', async () => {
      const hook = await startStandInWebhook();
      // A token the address carries; built from pieces so no scan takes it for one.
      const token = ['tok', 'en-', 'Qx7', 'kd2', 'Lm9'].join('');
      try {
        harness = await startHarness({
          gui: true,
          connectorNetwork: {
            fetch: virtualHostFetch({ 'hook.stand-in.test': hook.port }),
            lookup: async () => ['203.0.113.10'],
          },
        });
        const { page, close } = await open(harness);
        try {
          const menu = page.getByRole('navigation', { name: 'Menu' });
          await menu.getByRole('button', { name: 'Settings' }).click();
          await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor();
          const address = page.getByRole('form', { name: 'Notification address' });
          const field = address.getByLabel('Send notifications to this address');
          await field.fill(`https://hook.stand-in.test/topics/${token}`);
          await address.getByRole('button', { name: 'Save', exact: true }).click();
          await address
            .getByRole('status')
            .filter({ hasText: 'Saved. Notifications go to hook.stand-in.test.' })
            .waitFor();
          // The page keeps nothing of the address: the field is empty and only the host is shown.
          expect(await field.inputValue()).toBe('');
          expect(await page.content()).not.toContain(token);
          await address.getByRole('button', { name: 'Send a test' }).click();
          await address.getByRole('status').filter({ hasText: 'Test sent.' }).waitFor();
          expect(hook.received.map((request) => request.body)).toEqual(['Test from your agent']);
          expect(hook.received[0]!.path).toBe(`/topics/${token}`);

          // A question waiting in the feed is counted in the title, on whichever tab is showing.
          expect(await page.title()).toMatch(/Personal agent$/u);
          const { cases } = harness.capabilities;
          const { case: opened } = await cases.open({
            title: 'New sign-in from Lagos',
            noticed: 'A mail says a new sign-in happened.',
            source: 'mail:1',
          });
          await cases.ask(opened.id, { question: 'Was this you?', options: ['Yes', 'No'] });
          await page.waitForFunction(() => /^\(1\) .*Personal agent$/u.test(document.title));
        } finally {
          await close();
        }
      } finally {
        await hook.close();
      }
    });

    it('opens settings, search and a new chat from the bottom bar', async () => {
      harness = await startHarness({ gui: true });
      harness.model.script({ text: 'First answer.' });
      await harness.capabilities.wiki.remember({
        pageTitle: 'Mina',
        kind: 'person',
        claim: 'Mina drinks green tea.',
        source: { origin: 'owner' },
      });
      const { page, close } = await open(harness);
      try {
        const menu = page.getByRole('navigation', { name: 'Menu' });
        await menu.getByRole('button', { name: 'Settings' }).click();
        await page.getByRole('heading', { name: 'Settings', level: 1 }).waitFor();

        // The person's own delivery limits: a refusal is the agent's words, a save reaches the agent.
        const notifications = page.getByRole('form', { name: 'Notifications' });
        const limit = notifications.getByLabel('Daily limit');
        await limit.fill('25');
        await notifications.getByRole('button', { name: 'Save notifications' }).click();
        await notifications
          .getByRole('status')
          .filter({ hasText: /whole number from 0 to 20/u })
          .waitFor();
        await limit.fill('5');
        await notifications.getByRole('button', { name: 'Save notifications' }).click();
        await notifications.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();
        expect((await harness.capabilities.delivery.status()).settings.dailyLimit).toBe(5);

        await menu.getByRole('searchbox', { name: 'Search' }).fill('green tea');
        await menu.getByRole('searchbox', { name: 'Search' }).press('Enter');
        await page.getByRole('button', { name: /Mina/u }).waitFor();

        await menu.getByRole('button', { name: 'Chat', exact: true }).click();
        await page.locator('main textarea').first().fill('Hello');
        await page.keyboard.press('Enter');
        await finishedMessage(page, 'First answer.').waitFor();
        await menu.getByRole('button', { name: 'New chat' }).click();
        await finishedMessage(page, 'First answer.').waitFor({ state: 'detached' });
      } finally {
        await close();
      }
    });

    it('opens Browse from the menu and shows the page-check task as ready and the other built-in tasks as unavailable, with nothing to start', async () => {
      harness = await startHarness({ gui: true });
      const { page, close } = await open(harness);
      try {
        const menu = page.getByRole('navigation', { name: 'Menu' });
        await menu.getByRole('button', { name: 'Browse' }).click();
        await page.getByRole('heading', { name: 'Browse', level: 1 }).waitFor();
        await page.getByRole('heading', { name: 'Tasks', level: 2 }).waitFor();
        const main = page.getByRole('main');
        expect(await main.getByRole('article').count()).toBe(4);
        const card = main.getByRole('article', { name: 'Catch up on a connected mailbox' });
        await card.getByText('Unavailable').waitFor();
        await card.getByText('no verified binding for mail.search yet').waitFor();
        await card.getByText('Search a connected mailbox').waitFor();
        // Only the task that needs nothing but the agent's own browser can be ready, and this page's
        // browser is the proof that one runs here.
        const pageCheck = main.getByRole('article', { name: 'Check a fact on a page I give you' });
        await pageCheck.getByText('Ready', { exact: true }).waitFor();
        await pageCheck
          .getByRole('list', { name: 'Access' })
          .getByText(
            "https pages the person names, read in the agent's own browser; nothing is submitted",
          )
          .waitFor();
        expect(await main.getByText('Unavailable', { exact: true }).count()).toBe(3);
        expect(await main.getByText('Ready', { exact: true }).count()).toBe(1);
        await main
          .getByRole('region', { name: 'Suggested for you' })
          .getByText('Nothing is suggested right now.')
          .waitFor();
        // Only the ready task has a Start; the others have nothing to press.
        expect(await main.getByRole('button').count()).toBe(1);
        await pageCheck.getByRole('button', { name: 'Start' }).waitFor();
        expect(await main.getByRole('button', { name: 'Start' }).count()).toBe(1);
      } finally {
        await close();
      }
    });

    it('starts the page-check task from its card with a double click: one goal, a verified result with its evidence, a report in the Feed, and a way to open the goal', async () => {
      const shop: Server = createServer((_req, res) => {
        res
          .writeHead(200, { 'content-type': 'text/html' })
          .end('<title>Shipping</title><h1>Free shipping on orders over 20 dollars</h1>');
      });
      await new Promise<void>((resolve) => shop.listen(0, '127.0.0.1', () => resolve()));
      const address = `http://127.0.0.1:${(shop.address() as AddressInfo).port}/shipping`;
      try {
        // The owner names the local site, as the agent's browser takes it; no other local page is accepted.
        harness = await startHarness({
          gui: true,
          browserAllowedHosts: [new URL(address).host],
        });
        // The first run waits until the double click is over, so a second click that a slow machine delivers
        // late still meets a goal that is open, as it does when the machine is fast.
        let release = (): void => undefined;
        const doubleClicked = new Promise<void>((resolve) => {
          release = resolve;
        });
        harness.model.script(
          async () => {
            await doubleClicked;
            return { tool: 'BrowserOpen', args: { url: address } };
          },
          (request) => ({
            text: `Yes. ${
              toolResults(request)
                .at(-1)
                ?.match(/Free shipping[^\n]*/u)?.[0] ?? 'no text'
            }`,
          }),
        );
        const { page, close } = await open(harness);
        try {
          const menu = page.getByRole('navigation', { name: 'Menu' });
          await menu.getByRole('button', { name: 'Browse' }).click();
          const main = page.getByRole('main');
          const card = main.getByRole('article', { name: 'Check a fact on a page I give you' });
          const start = card.getByRole('button', { name: 'Start' });
          // Nothing is sent for a value that is missing; the page says which.
          await start.click();
          await card.getByText('Page address is needed.').waitFor();
          await card.getByLabel(/Page address/u).fill(address);
          await card.getByLabel(/What to check/u).fill('Is shipping free?');
          await start.dblclick();
          await card.getByLabel('Task status').waitFor();
          release();
          await harness.capabilities.runner()!.settled();
          // The agent's own browser read the page that was named, so the result is checked and the card
          // shows what was read.
          await card.getByText('Completed (verified)').waitFor();
          await card.getByText('Report', { exact: true }).waitFor();
          await card
            .getByRole('list', { name: 'Evidence' })
            .getByText(`Opened ${address}`)
            .waitFor();
          const { goals } = harness.capabilities;
          const made = await goals.list();
          expect(made).toHaveLength(1);
          expect(made[0]).toMatchObject({
            title: 'Check a fact on a page',
            status: 'done',
            readOnly: true,
          });
          const [intent] = await harness.capabilities.launches.list(10);
          expect(made[0]!.launch).toEqual({ id: intent!.id });
          expect(intent).toMatchObject({
            status: 'launched',
            goalId: made[0]!.id,
            progress: 'verified',
          });
          expect((await goals.feed()).filter((item) => item.kind === 'report')).toHaveLength(1);

          // The card opens the goal it made.
          await card.getByRole('button', { name: 'Open goal' }).click();
          await page.getByRole('heading', { name: 'Goals', level: 1 }).waitFor();
          await page.getByRole('heading', { name: 'Check a fact on a page', level: 2 }).waitFor();
          await page
            .getByText(/^Yes\. Free shipping on orders over 20 dollars/u)
            .first()
            .waitFor();

          // The same page again, with the first one finished, is a request of its own.
          await menu.getByRole('button', { name: 'Browse' }).click();
          await card.getByLabel(/Page address/u).fill(address);
          await card.getByLabel(/What to check/u).fill('Is shipping free over 20 dollars?');
          await answered(page, 'POST', 'tasks/definitions/check-fact-on-page/start', () =>
            start.click(),
          );
          expect(await goals.list()).toHaveLength(2);
          // The scripted model read nothing this time, so the card calls it unverified, and shows only
          // the newest launch.
          await card.getByText('Unverified', { exact: true }).waitFor();
          expect(await card.getByText('Completed (verified)').count()).toBe(0);
        } finally {
          release();
          await close();
        }
      } finally {
        await new Promise<void>((resolve) => {
          shop.close(() => resolve());
          // The agent's browser keeps its connection alive, and the server would wait for it to end.
          shop.closeAllConnections();
        });
      }
    });

    it('shows the agent’s suggestions in the Feed and in Browse, opens the one pressed, starts one from its card with a double click, and puts another aside and back', async () => {
      const site = await startStandInSite();
      const address = `${site.origin}/shipping`;
      try {
        harness = await startHarness({ gui: true, browserAllowedHosts: [site.host] });
        const { capabilities } = harness;
        // The first goal reads the page the offer suggests; the second reads nothing.
        // The first run waits until the double click is over, so a second click that a slow machine delivers
        // late still meets a goal that is open, as it does when the machine is fast.
        let release = (): void => undefined;
        const doubleClicked = new Promise<void>((resolve) => {
          release = resolve;
        });
        harness.model.script(
          async () => {
            await doubleClicked;
            return { tool: 'BrowserOpen', args: { url: address } };
          },
          { text: `Yes. ${SHIPPING_TEXT}.` },
        );
        for (const pageTitle of ['Returns policy', 'Shipping policy'])
          await capabilities.wiki.remember({
            pageTitle,
            claim: `${pageTitle} is on file.`,
            source: { origin: 'owner' },
          });
        const suggest = async (item: string, why: string): Promise<string> => {
          const answer = await capabilities.offers.proposer().propose({
            definitionId: 'check-fact-on-page',
            definitionRevision: 1,
            source: {
              kind: 'library',
              sourceItemId: item,
              observedAt: new Date(Date.now() - 60_000).toISOString().replace(/\.\d+Z$/u, 'Z'),
            },
            basis: 'The page is in your library.',
            why,
            suggestedInputs: { page: address, question: 'Is shipping free?' },
          });
          if (answer.status !== 'accepted') throw new Error(answer.reason);
          return answer.offerId;
        };
        const FIRST = 'You asked whether shipping is free.';
        const SECOND = 'The shipping page was updated.';
        const first = await suggest('returns-policy', FIRST);
        const second = await suggest('shipping-policy', SECOND);
        const reaction = async (id: string) =>
          (await capabilities.taskCatalog.getOffer(id))?.reactions;
        // The page can show how a launch ended before its offer is told; settling again waits for that.
        const offersTold = async () => {
          for (const { id } of await capabilities.launches.list(10))
            await capabilities.launches.settle({ launch: { id } });
        };

        const { page, close } = await open(harness);
        try {
          const menu = page.getByRole('navigation', { name: 'Menu' });
          const main = page.getByRole('main');
          const entries = main.getByRole('list', { name: 'Suggested tasks' }).getByRole('listitem');

          // The Feed lists both as plain entries, with nothing to start, and nothing has started.
          await menu.getByRole('button', { name: 'Feed' }).click();
          await entries.first().waitFor();
          expect(await entries.count()).toBe(2);
          await entries
            .filter({ hasText: FIRST })
            .getByRole('heading', { name: 'Suggested task: Check a fact on a page I give you' })
            .waitFor();
          expect(await main.getByRole('button', { name: 'Start' }).count()).toBe(0);
          expect(await capabilities.goals.list()).toHaveLength(0);

          // The entry for the first one opens that card in Browse, open and prefilled; only it is told it was opened.
          await answered(page, 'GET', `tasks/offers/${first}`, () =>
            entries
              .filter({ hasText: FIRST })
              .getByRole('button', { name: 'Open suggestion' })
              .click(),
          );
          await page.getByRole('heading', { name: 'Browse', level: 1 }).waitFor();
          const suggested = main.getByRole('region', { name: 'Suggested for you' });
          const cards = suggested.getByRole('article');
          const asked = cards.filter({ hasText: FIRST });
          await asked.getByRole('button', { name: 'Hide details' }).waitFor();
          expect(await asked.getAttribute('aria-current')).toBe('true');
          expect(await asked.getByLabel(/Page address/u).inputValue()).toBe(address);
          expect(await asked.getByLabel(/What to check/u).inputValue()).toBe('Is shipping free?');
          expect((await reaction(first))?.opened).toBeDefined();
          expect((await reaction(second))?.opened).toBeUndefined();
          expect(await capabilities.goals.list()).toHaveLength(0);

          // The other one is dismissed: it moves to the closed Set aside list, and Reopen brings it back.
          const other = cards.filter({ hasText: SECOND });
          await other.getByRole('button', { name: 'Dismiss' }).click();
          await other.waitFor({ state: 'detached' });
          await suggested.getByRole('button', { name: 'Set aside (1)' }).click();
          const setAside = suggested.getByRole('list', { name: 'Set aside' });
          await setAside.getByText(SECOND).waitFor();
          await setAside.getByText('Dismissed').waitFor();
          expect((await capabilities.taskCatalog.getOffer(second))?.decision).toBe('dismissed');
          await setAside.getByRole('button', { name: 'Reopen' }).click();
          await other.waitFor();
          expect(await suggested.getByRole('button', { name: /Set aside/u }).count()).toBe(0);
          // A closed card keeps its form out of sight rather than taking it away.
          expect(await other.locator('form').count()).toBe(1);
          expect(await other.locator('form').isVisible()).toBe(false);
          expect((await capabilities.taskCatalog.getOffer(second))?.decision).toBe('open');

          // Start from the first card with a double click: one goal, checked, with the offer as its origin.
          await asked.getByRole('button', { name: 'Start' }).dblclick();
          await asked.getByLabel('Task status').waitFor();
          release();
          await capabilities.runner()!.settled();
          await asked.getByText('Completed (verified)').waitFor();
          await asked
            .getByRole('list', { name: 'Evidence' })
            .getByText(`Opened ${address}`)
            .waitFor();
          expect(await asked.getByRole('button', { name: 'Start' }).count()).toBe(0);
          expect(await capabilities.goals.list()).toHaveLength(1);
          const [launched] = await capabilities.launches.list(10);
          expect(launched!.origin).toEqual({ kind: 'offer', offerId: first });
          expect(await capabilities.taskCatalog.getOffer(first)).toMatchObject({
            decision: 'accepted',
            launchId: launched!.id,
          });
          await offersTold();
          expect((await reaction(first))?.verified).toBeDefined();

          // A started offer is no longer a suggestion in the Feed; the open one still is, and its entry opens its card.
          await menu.getByRole('button', { name: 'Feed' }).click();
          await entries.first().waitFor();
          expect(await entries.count()).toBe(1);
          await entries.getByText(SECOND).waitFor();
          await entries.getByRole('button', { name: 'Open suggestion' }).click();
          await other.getByRole('button', { name: 'Hide details' }).waitFor();
          expect(await other.getAttribute('aria-current')).toBe('true');
          expect(await capabilities.goals.list()).toHaveLength(1);

          // The second one starts from its card too; the run read nothing, so it is unverified, not completed.
          await other.getByRole('button', { name: 'Start' }).click();
          await other.getByText('Unverified', { exact: true }).waitFor();
          expect(await other.getByText('Completed (verified)').count()).toBe(0);
          expect(await capabilities.goals.list()).toHaveLength(2);
          await offersTold();
          expect((await reaction(second))?.outcome?.state).toBe('unverified');
          expect((await reaction(second))?.verified).toBeUndefined();
        } finally {
          release();
          await close();
        }
      } finally {
        await site.close();
      }
    });

    it('opens the menu as a drawer at phone width', async () => {
      harness = await startHarness({ gui: true });
      const { page, close } = await open(harness, { width: 390, height: 844 });
      try {
        const menu = page.getByRole('navigation', { name: 'Menu' });
        const overlay = page.getByRole('button', { name: 'Close menu' });
        // On screen when its right edge is past the page's left edge, once its slide is over. The page
        // behind the drawer is covered exactly while it is open.
        const shown = async (open: boolean) => {
          await overlay.waitFor({ state: open ? 'attached' : 'detached' });
          await menu.evaluate(async (element) => {
            const slides = element.parentElement!.getAnimations();
            await Promise.all(slides.map((slide) => slide.finished));
          });
          const box = await menu.boundingBox();
          return box !== null && box.x + box.width > 1;
        };
        expect(await shown(false)).toBe(false);
        await page.getByRole('button', { name: 'Open menu' }).click();
        expect(await shown(true)).toBe(true);
        await menu.getByRole('button', { name: 'Feed' }).click();
        await page.getByRole('heading', { name: 'Feed', level: 1 }).waitFor();
        // Choosing a tab closes the drawer, and so does Escape.
        expect(await shown(false)).toBe(false);
        await page.getByRole('button', { name: 'Open menu' }).click();
        expect(await shown(true)).toBe(true);
        await menu.getByRole('button', { name: 'Feed' }).focus();
        await page.keyboard.press('Escape');
        expect(await shown(false)).toBe(false);
      } finally {
        await close();
      }
    });

    it('gives goal and library details the phone width below their lists', async () => {
      harness = await startHarness({ gui: true });
      const { page, close } = await open(harness, { width: 390, height: 844 });
      try {
        const menu = page.getByRole('navigation', { name: 'Menu' });
        await page.getByRole('button', { name: 'Open menu' }).click();
        await menu.getByRole('button', { name: 'Goals' }).click();
        await page.getByRole('button', { name: 'New goal' }).click();
        const goalList = await page.locator('section[aria-label="Goals"] ul').first().boundingBox();
        const goalForm = await page.getByRole('form', { name: 'New goal' }).boundingBox();
        expect(goalList).not.toBeNull();
        expect(goalForm).not.toBeNull();
        expect(goalForm!.width).toBeGreaterThan(320);
        expect(goalForm!.y).toBeGreaterThanOrEqual(goalList!.y + goalList!.height - 1);

        await page.getByRole('button', { name: 'Open menu' }).click();
        await menu.getByRole('button', { name: 'Library' }).click();
        await page.getByRole('button', { name: 'New page' }).click();
        const firstFact = await page.getByRole('textbox', { name: 'First fact' }).boundingBox();
        expect(firstFact).not.toBeNull();
        expect(firstFact!.width).toBeGreaterThan(320);
      } finally {
        await close();
      }
    });
  },
);
