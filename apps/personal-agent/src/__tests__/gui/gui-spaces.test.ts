import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { resolveGuiRoot } from '../../base/server/page.js';
import { findChromium } from '../../testing/browser-driver.js';
import { finishedMessage, openGui } from '../../testing/gui-page.js';
import { startHarness } from '../../testing/harness.js';

import type { IHarness } from '../../testing/harness.js';

const chromium = findChromium();

let harness: IHarness | undefined;
afterEach(async () => {
  await harness?.close();
  harness = undefined;
});

const open = (target: IHarness) => openGui(chromium!, target);

const userMessages = (target: IHarness): string[] =>
  target.model.requests.map((request) => {
    const users = request.messages.filter((message) => message.role === 'user');
    return String(users.at(-1)?.content ?? '');
  });

describe.skipIf(chromium === undefined || resolveGuiRoot() === undefined)(
  'spaces and side chats in a real browser',
  () => {
    it('starts a chat in a space with the own instructions of the person as its first message', async () => {
      harness = await startHarness({ gui: true });
      harness.model.script(
        { text: 'Hello there.' },
        { text: 'Happy to plan the garden organically.' },
      );
      await harness.capabilities.wiki.remember({
        pageTitle: 'Tomato beds',
        kind: 'topic',
        claim: 'Tomatoes get the south bed.',
        source: { origin: 'owner' },
      });
      const { page, close } = await open(harness);
      try {
        // The current chat is in use, so the space opens a new one.
        await page.locator('main textarea').first().fill('Hi');
        await page.keyboard.press('Enter');
        await finishedMessage(page, 'Hello there.').waitFor();
        const menu = page.getByRole('navigation', { name: 'Menu' });
        await menu.getByRole('button', { name: 'Create space' }).click();
        const form = page.getByRole('form', { name: 'New space' });
        await form.getByRole('textbox', { name: 'Name' }).fill('Garden');
        await form
          .getByRole('textbox', { name: /How should your agent work/u })
          .fill('Organic only. No pesticides.');
        await form.getByRole('button', { name: 'Save space' }).click();
        // The space is a tab now, and open.
        await menu
          .getByRole('list', { name: 'Tabs' })
          .getByRole('button', { name: 'Garden' })
          .and(page.locator('[aria-current="page"]'))
          .waitFor();
        await page
          .getByRole('combobox', { name: 'Pin a library page to Garden' })
          .selectOption({ label: 'Tomato beds' });
        await page.getByRole('button', { name: 'Unpin Tomato beds' }).waitFor();
        await page.getByRole('button', { name: 'New chat in this space' }).click();
        await finishedMessage(page, 'Happy to plan the garden organically.').waitFor();
        expect(userMessages(harness).at(-1)).toBe(
          `Let's work in my space "Garden".\n\nOrganic only. No pesticides.\n\n` +
            'Read these pages from my library first:\n- Tomato beds (tomato-beds)',
        );
        // It is a new chat: the earlier exchange is not part of it.
        expect(JSON.stringify(harness.model.requests.at(-1)!.messages)).not.toContain(
          'Hello there.',
        );
      } finally {
        await close();
      }
    });

    it('starts a side chat from the main chat, lists it, and brings its answer back', async () => {
      harness = await startHarness({ gui: true });
      harness.model.script(
        { text: 'Main chat answer.' },
        { text: 'Side answer: 42 guests.' },
        { text: 'Noted the guest count.' },
      );
      const { page, close } = await open(harness);
      try {
        await page.locator('main textarea').first().fill('Plan the party');
        await page.keyboard.press('Enter');
        // Only a finished answer is among the turns a side chat can start from.
        await finishedMessage(page, 'Main chat answer.').waitFor();

        const menu = page.getByRole('navigation', { name: 'Menu' });
        await expect(menu.getByText('Side chats you start appear here.').count()).resolves.toBe(1);
        await page
          .getByRole('main')
          .getByRole('button', { name: 'Side chat', exact: true })
          .click();
        const side = page.getByRole('complementary', { name: 'Side chat' });
        const starter = side.getByRole('form', { name: 'Start a side chat' });
        expect(
          await starter.getByRole('checkbox', { name: /main chat's latest turns/u }).isChecked(),
        ).toBe(true);
        await starter
          .getByRole('textbox', { name: 'Ask on the side' })
          .fill('How many guests did we invite?');
        await starter.getByRole('button', { name: 'Ask' }).click();
        await finishedMessage(page, 'Side answer: 42 guests.').waitFor();
        // The side chat is its own conversation that starts from the quoted latest turns.
        const sideRequest = harness.model.requests[1]!;
        expect(sideRequest.messages.filter((message) => message.role === 'user')).toHaveLength(1);
        expect(userMessages(harness)[1]).toBe(
          'For context, the latest turns of my main chat:\n\nMe: Plan the party\n\nYou: Main chat answer.\n\nMy question: How many guests did we invite?',
        );

        // It is listed in the menu, linked to the chat it was started beside.
        const listed = page
          .getByRole('region', { name: 'Side chats' })
          .getByRole('button', { name: 'How many guests did we invite?', exact: true });
        await listed.waitFor();
        const [record] = JSON.parse(
          readFileSync(join(harness.stateDir, 'side-chats', 'side-chats.json'), 'utf8'),
        );
        // The parent is the main chat: the session whose transcript holds the main exchange and not
        // the side question.
        const sessions = join(harness.stateDir, 'sessions');
        const files = readdirSync(sessions, { recursive: true, encoding: 'utf8' }).filter((file) =>
          statSync(join(sessions, file)).isFile(),
        );
        const transcript = (file: string) => readFileSync(join(sessions, file), 'utf8');
        const mainChat = files.find(
          (file) =>
            transcript(file).includes('Main chat answer.') &&
            !transcript(file).includes('My question:'),
        );
        expect(mainChat).toBeDefined();
        expect(mainChat).toContain(record.parentId);
        expect(record.parentId).not.toBe(record.id);

        await side.getByRole('button', { name: 'Bring back' }).click();
        await finishedMessage(page, 'Noted the guest count.').waitFor();
        expect(userMessages(harness).at(-1)).toBe('From my side chat:\n\nSide answer: 42 guests.');
        expect(JSON.stringify(harness.model.requests[2]!.messages)).toContain('Plan the party');

        // Its session is named after the question, so the chat list tells it apart.
        await page
          .getByRole('complementary', { name: 'Side chat' })
          .getByText('Side: How many guests did we invite?')
          .first()
          .waitFor();

        // Closed and reopened from the menu, it is the same conversation.
        await side.getByRole('button', { name: 'Close' }).click();
        await listed.click();
        await page
          .getByRole('complementary', { name: 'Side chat' })
          .getByText('Side answer: 42 guests.')
          .waitFor();
      } finally {
        await close();
      }
    });

    it('does not name a side chat after a question that looks like a secret', async () => {
      harness = await startHarness({ gui: true });
      harness.model.script({ text: 'I will not keep that.' }, { text: 'Still not kept.' });
      const { page, close } = await open(harness);
      try {
        await page
          .getByRole('main')
          .getByRole('button', { name: 'Side chat', exact: true })
          .click();
        const starter = page.getByRole('form', { name: 'Start a side chat' });
        await starter
          .getByRole('textbox', { name: 'Ask on the side' })
          .fill('password: hunter2-very-secret');
        await starter.getByRole('button', { name: 'Ask' }).click();
        // A rename is asked for once the chat is listed and its first turn is over.
        await page
          .getByRole('region', { name: 'Side chats' })
          .getByRole('button', { name: 'Side chat', exact: true })
          .waitFor();
        await finishedMessage(page, 'I will not keep that.').waitFor();
        // It would have reached the page before the answer to a later question on the same connection.
        await page
          .getByRole('complementary', { name: 'Side chat' })
          .getByRole('textbox', { name: 'message' })
          .fill('Did you keep it?');
        await page.keyboard.press('Enter');
        await finishedMessage(page, 'Still not kept.').waitFor();
        expect(await page.locator('body').innerText()).not.toContain('Side: password');
      } finally {
        await close();
      }
    });
  },
);
