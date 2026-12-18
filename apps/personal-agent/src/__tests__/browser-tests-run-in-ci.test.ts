/**
 * The browser tests skip themselves on a machine with no Chromium or no built page, which is right on a
 * developer machine and wrong in CI, where a skip lets a broken test look green. In CI both must exist.
 */
import { describe, expect, it } from 'vitest';

import { findChromiumExecutable } from '../browser/playwright-browser.js';
import { resolveGuiRoot } from '../gui-server.js';

describe.runIf(process.env['CI'] === 'true')('the browser tests in CI', () => {
  it('have a Chromium to drive the page with', () => {
    expect(findChromiumExecutable()).toBeDefined();
  });

  it('have the built page to drive', () => {
    expect(resolveGuiRoot()).toBeDefined();
  });
});
