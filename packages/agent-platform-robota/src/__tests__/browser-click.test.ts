import { describe, expect, it, vi } from 'vitest';

import { createAgentRunCapability } from '../agent-run.js';
import { checkedBrowserTargets } from '../contract/browser.js';
import type { IBrowserInteraction, IBrowserPage, IWebUse } from '../index.js';
import { createWebTools } from '../web-tools.js';
import { capture } from './__fixtures__/browser-capture.js';

const url = 'https://news.example.org/';
const point = { x: 0, y: 0 };
const target = { ...point, kind: 'button' as const };
const signal = new AbortController().signal;
const page: IBrowserPage = {
  url,
  title: 'Catalog',
  text: 'More',
  links: [{ name: 'News', url: url + 'news' }],
  capture,
};

function setup(browserVision = true, pages = 2, use?: IWebUse) {
  const release = vi.fn(async () => {});
  const click = vi.fn<IBrowserInteraction['click']>(async () => ({ ...page, text: 'Expanded' }));
  const interaction = { targets: [target], click, release };
  const browser = vi.fn(async (): Promise<IBrowserPage> => ({ ...page, interaction }));
  const spending = vi.fn(async (): Promise<void> => {});
  const web = createWebTools(
    { browser, search: vi.fn(), readPage: vi.fn() },
    {
      bounds: { searches: 0, pages, browser: true, browserVision },
      said: () => [url],
      currentInput: url,
      withhold: ['Secret'],
      spending,
      use,
    },
  );
  const open = () => web.call('browser_open', { url }, signal);
  const tap = (args: Record<string, unknown> = point, stop = signal) =>
    web.call('browser_click', args, stop);
  const offered = () => web.tools.find((tool) => tool.name === 'browser_click');
  return { web, open, tap, offered, spending, browser, click, release, interaction };
}

describe('visual browser interactions', () => {
  it('reports a missing view without assuming the click failed or replaying it', async () => {
    const { open, tap, click, offered } = setup();
    await open();
    click.mockResolvedValueOnce({ refused: 'render-unavailable' });
    const result = await tap();
    expect(result.isError).toBe(true);
    expect(result.capture).toBeUndefined();
    expect(result.text).toMatch(/view.*do not repeat/i);
    expect(result.text).not.toContain('could not be reached');
    expect(offered()).toBeUndefined();
    expect(click).toHaveBeenCalledOnce();
  });

  it('requires explicit operator browser access and reserves the native tool name', () => {
    const normalize = createAgentRunCapability({
      models: ['a'],
      defaultModel: 'a',
      web: 'operator-projects',
    }).normalize;
    const context = { projectId: 'p', connections: [] };
    const request = { input: 'Read', web: { browser: true, browserVision: true } };
    expect(normalize(request, context)).toMatchObject({ web: { ...request.web, pages: 2 } });
    expect(() => normalize({ ...request, web: { browserVision: true } }, context)).toThrow();
    expect(() => normalize({ ...request, web: { ...request.web, pages: 0 } }, context)).toThrow();
    expect(() => normalize(request, { ...context, ownerId: 'member' })).toThrow();
    expect(() => normalize({ ...request, agentProfile: 'profile' }, context)).toThrow();
    const tools = [
      { name: 'browser_click', description: 'custom', parameters: { type: 'object' } },
    ];
    expect(() => normalize({ ...request, tools }, context)).toThrow(/tools:/);
  });

  it('offers only the observed controls, spending before one click and returning the new view', async () => {
    const { open, tap, click, release, spending, browser, web, offered } = setup();
    expect(offered()).toBeUndefined();
    const result = await open();
    expect(browser).toHaveBeenCalledWith(
      new URL(url),
      expect.objectContaining({ interactive: true }),
    );
    expect(result.text).toContain('"targets":[{"x":0,"y":0,"kind":"button"}]');
    expect(result.text).toContain('"viewport":{"width":1,"height":1}');
    expect(JSON.stringify(result)).not.toContain('interaction');
    expect(offered()?.parameters).toMatchObject({
      required: ['x', 'y'],
      additionalProperties: false,
    });
    click.mockImplementationOnce(async () => {
      expect(spending).toHaveBeenCalledTimes(2);
      expect(spending).toHaveBeenLastCalledWith({ webPages: 1, webBrowserPages: 1 });
      return { ...page, text: 'Expanded' };
    });
    const next = await tap();
    expect(next).toMatchObject({ capture, isError: false });
    expect(next.text).toContain('Expanded');
    expect(click).toHaveBeenCalledWith(0, 0, signal);
    expect(browser).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(offered()).toBeUndefined();
    expect((await tap()).isError).toBe(true);
    expect(click).toHaveBeenCalledOnce();
    expect(web.use.pages).toBe(2);
  });
});

describe('browser click boundaries', () => {
  it.each([
    [false, 3],
    [true, 1],
  ] as const)('keeps a view read-only for vision=%s and %i page(s)', async (vision, count) => {
    const { open, tap, offered, spending, browser, release, click } = setup(vision, count);
    expect((await open()).text).not.toContain('"targets":[{');
    expect(browser).toHaveBeenCalledWith(new URL(url), { signal, offset: 0, withhold: ['Secret'] });
    expect(offered()).toBeUndefined();
    expect((await tap()).isError).toBe(true);
    expect(click).not.toHaveBeenCalled();
    expect(spending).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  it('rejects the entire set of targets on ambiguity, invalid data or extra fields', async () => {
    for (const raw of [
      null,
      [{}],
      [target, target],
      [{ ...target, x: -1 }],
      [{ ...target, y: 1 }],
      [{ ...target, x: 0.5 }],
      [{ ...target, kind: 'submit' }],
      [{ ...target, label: 'private' }],
    ]) {
      expect(checkedBrowserTargets(raw, capture)).toEqual([]);
    }
    const { open, tap, click, browser, release, interaction, offered } = setup();
    const extra = { ...target, label: 'private' };
    browser.mockResolvedValueOnce({ ...page, interaction: { ...interaction, targets: [extra] } });
    expect((await open()).text).not.toContain('private');
    expect(release).toHaveBeenCalledOnce();
    expect(offered()).toBeUndefined();
    expect((await tap()).isError).toBe(true);
    expect(click).not.toHaveBeenCalled();
  });

  it('discards an invalid selection without sending it or allowing a second guess', async () => {
    for (const args of [
      { x: '0', y: 0 },
      { x: 0, y: 1 },
      { x: 0.5, y: 0 },
      { ...point, url },
      {},
    ]) {
      const { open, tap, spending, release, click, offered } = setup();
      await open();
      expect((await tap(args)).isError).toBe(true);
      expect(offered()).toBeUndefined();
      expect((await tap()).isError).toBe(true);
      expect(release).toHaveBeenCalledOnce();
      expect(click).not.toHaveBeenCalled();
      expect(spending).toHaveBeenCalledOnce();
    }
  });

  it('claims a control once before any await and never restores it after waiting', async () => {
    const { open, tap, web, click, release, spending } = setup(true, 3);
    await open();
    const saved = structuredClone(web.use);
    expect(JSON.stringify(saved)).not.toMatch(/targets|interaction|jpeg/);
    const resumed = setup(true, 3, saved);
    expect(resumed.offered()).toBeUndefined();
    expect((await resumed.tap()).isError).toBe(true);
    expect(resumed.spending).not.toHaveBeenCalled();

    const [first, second] = await Promise.all([tap(), tap()]);
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(true);
    expect(click).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(spending).toHaveBeenCalledTimes(2);
  });

  it('uses the successor control on a fresh same-origin link view', async () => {
    const { open, tap, browser, interaction, click, release, offered, web } = setup(true, 3);
    const successor = setup().interaction;
    const nextPage = { ...page, url: url + 'news' };
    browser.mockResolvedValueOnce({
      ...page,
      interaction: { ...interaction, targets: [{ ...point, kind: 'link' }] },
    });
    click.mockResolvedValueOnce({ ...nextPage, interaction: successor });
    successor.click.mockResolvedValueOnce(nextPage);
    await open();
    expect((await tap()).isError).toBe(false);
    expect(release).toHaveBeenCalledOnce();
    expect(successor.release).not.toHaveBeenCalled();
    expect(offered()).toBeDefined();
    expect((await tap()).isError).toBe(false);
    expect(successor.click).toHaveBeenCalledOnce();
    expect(successor.release).toHaveBeenCalledOnce();
    expect(click).toHaveBeenCalledOnce();
    expect(web.use.pages).toBe(3);
    expect(offered()).toBeUndefined();
  });

  it('releases on another action or explicit close even if cleanup fails', async () => {
    const { open, tap, release, web, offered } = setup(true, 3);
    await open();
    release.mockRejectedValueOnce(new Error('unavailable'));
    await Promise.all([web.close(), web.close()]);
    expect(release).toHaveBeenCalledOnce();
    expect((await tap()).isError).toBe(true);
    await open();
    expect(offered()).toBeDefined();
    await web.call('browser_follow', { mark: 999 }, signal);
    expect(release).toHaveBeenCalledTimes(2);
    expect(offered()).toBeUndefined();
  });

  it('denies unsafe or invalid views and drops their controls', async () => {
    for (const invalid of [
      { url: url + 'news' },
      { url: url + 'login' },
      { url: url + '?secret=1' },
      { url: 'https://other.example.org/' },
      { capture: { ...capture, width: 2 } },
    ]) {
      const { open, tap, click, release, offered } = setup(true, 3);
      const successor = setup().interaction;
      await open();
      click.mockResolvedValueOnce({ ...page, ...invalid, interaction: successor });
      expect(await tap()).toMatchObject({ isError: true });
      expect(offered()).toBeUndefined();
      expect(release).toHaveBeenCalledOnce();
      expect(successor.release).toHaveBeenCalledOnce();
    }
  });

  it('charges once and never re-opens or retries a failed click', async () => {
    for (const refused of [true, false]) {
      const { open, tap, click, release, offered, spending, browser } = setup(true, 3);
      await open();
      if (refused) click.mockResolvedValueOnce({ refused: 'not-allowed' });
      else click.mockRejectedValueOnce(new Error('private'));
      const result = await tap();
      expect(result.isError).toBe(true);
      expect(result.text).not.toContain('private');
      expect(offered()).toBeUndefined();
      expect((await tap()).isError).toBe(true);
      expect(release).toHaveBeenCalledOnce();
      expect(spending).toHaveBeenCalledTimes(2);
      expect(browser).toHaveBeenCalledOnce();
      expect(click).toHaveBeenCalledOnce();
    }
  });

  it('releases on reservation failure before dispatch', async () => {
    const { open, tap, spending, click, release, offered } = setup();
    await open();
    spending.mockRejectedValueOnce(new Error('quota'));
    await expect(tap()).rejects.toThrow('quota');
    expect(offered()).toBeUndefined();
    expect(click).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases both controls if cancelled during the click', async () => {
    const { open, tap, click, release, offered } = setup(true, 3);
    const successor = setup().interaction;
    const stop = new AbortController();
    await open();
    click.mockImplementationOnce(async () => {
      stop.abort();
      return { ...page, interaction: successor };
    });
    await expect(tap(point, stop.signal)).rejects.toThrow(/cancelled/);
    expect(offered()).toBeUndefined();
    expect(release).toHaveBeenCalledOnce();
    expect(successor.release).toHaveBeenCalledOnce();
  });
});

describe('browser control validation', () => {
  it('ignores malformed controls without sending coordinates', async () => {
    const { open, tap, browser, click, interaction, release, offered } = setup();
    browser.mockResolvedValueOnce({
      ...page,
      interaction: { ...interaction, click: null } as unknown as IBrowserInteraction,
    });
    expect((await open()).text).not.toContain('"targets":[{');
    expect(offered()).toBeUndefined();
    expect((await tap()).isError).toBe(true);
    expect(click).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });

  it('never reactivates a spent control returned as its own successor', async () => {
    const { open, tap, click, interaction, release, offered } = setup(true, 3);
    await open();
    click.mockResolvedValueOnce({ ...page, interaction });
    expect((await tap()).text).not.toContain('"targets":[{');
    expect(offered()).toBeUndefined();
    expect((await tap()).isError).toBe(true);
    expect(click).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });
});
