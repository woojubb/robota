import { expect, it } from 'vitest';

import { presentation } from './index.js';

it('names the browser workspace separately from the platform client identity', async () => {
  const api = presentation();
  const browser = presentation({});
  expect(api.assets).toBeUndefined();
  expect(api.clientName).toBe('Robota Platform');
  expect(browser.clientName).toBe(api.clientName);
  for (const path of ['/', '/console']) {
    const response = await browser.assets?.(path);
    expect(await response?.text()).toContain('<title>Robota Console</title>');
  }
});
