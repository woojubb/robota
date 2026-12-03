import { describe, expect, it, vi } from 'vitest';

import { createPlaywrightBrowser } from '../browser/playwright-browser.js';
import { watchBrowser } from '../browser/watched-browser.js';

import type { BrowserContext, Page, Route } from 'playwright';

function fakeContext() {
  const page = {
    evaluate: vi.fn(async () => ({ text: 'page', marks: [] })),
    goto: vi.fn(async () => {}),
    waitForLoadState: vi.fn(async () => {}),
    waitForTimeout: vi.fn(async () => {}),
    locator: vi.fn(() => ({ click: vi.fn(async () => {}) })),
    title: vi.fn(async () => 'Title'),
    url: vi.fn(() => 'about:blank'),
  } as unknown as Page;
  const close = vi.fn(async () => {});
  const context = {
    route: vi.fn(async () => {}),
    routeWebSocket: vi.fn(async () => {}),
    pages: () => [page],
    close,
  } as unknown as BrowserContext;
  return { context, close, page };
}

describe('browser lifecycle', () => {
  it('waits for a pending launch, closes it once, and opens a fresh context afterwards', async () => {
    const launch = Promise.withResolvers<BrowserContext>();
    const first = fakeContext();
    const second = fakeContext();
    const launchContext = vi
      .fn()
      .mockReturnValueOnce(launch.promise)
      .mockResolvedValueOnce(second.context);
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext },
    );

    const pendingView = browser.view();
    const stoppedView = expect(pendingView).rejects.toThrow('the browser was stopped');
    const close = browser.close();
    const anotherClose = browser.close();
    let closed = false;
    void close.then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    const nextView = browser.view();
    expect(launchContext).toHaveBeenCalledTimes(1);

    launch.resolve(first.context);
    await stoppedView;
    await Promise.all([close, anotherClose]);
    expect(first.close).toHaveBeenCalledTimes(1);
    await expect(nextView).resolves.toMatchObject({ title: 'Title' });
    expect(launchContext).toHaveBeenCalledTimes(2);
    await browser.close();
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('reports a failed close, blocks reuse until retry, and keeps process uncertainty sticky', async () => {
    const first = fakeContext();
    first.close.mockRejectedValueOnce(new Error('close failed'));
    const launchContext = vi.fn().mockResolvedValue(first.context);
    const inner = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext },
    );
    const browser = watchBrowser(inner, undefined, { enter: () => () => {} });

    await browser.port.view();
    await expect(browser.stop()).rejects.toThrow('close failed');
    expect(browser.hasUnverifiedProcess()).toBe(true);
    await expect(browser.port.view()).rejects.toThrow('the browser could not be closed');
    expect(launchContext).toHaveBeenCalledTimes(1);
    await browser.stop();
    expect(first.close).toHaveBeenCalledTimes(2);
    expect(browser.hasUnverifiedProcess()).toBe(true);
  });

  it('closes a context even when setup fails during a pending close', async () => {
    const launch = Promise.withResolvers<BrowserContext>();
    const first = fakeContext();
    vi.mocked(first.context.route).mockRejectedValueOnce(new Error('route setup failed'));
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext: vi.fn().mockReturnValue(launch.promise) },
    );
    const pendingView = browser.view();
    const failedView = expect(pendingView).rejects.toThrow('route setup failed');
    const close = browser.close();
    launch.resolve(first.context);
    await failedView;
    await close;
    expect(first.close).toHaveBeenCalledTimes(1);
  });

  it('cancels an open delayed in address resolution before launching', async () => {
    const resolution = Promise.withResolvers<readonly string[]>();
    const first = fakeContext();
    const launchContext = vi.fn().mockResolvedValue(first.context);
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused', resolveHost: () => resolution.promise },
      { launchContext },
    );
    const open = browser.open('https://example.test/');
    const stopped = expect(open).rejects.toThrow('the browser was stopped');
    const close = browser.close();
    let closed = false;
    void close.then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    resolution.resolve(['93.184.216.34']);
    await stopped;
    await close;
    expect(launchContext).not.toHaveBeenCalled();
    expect(first.close).not.toHaveBeenCalled();
  });

  it('waits for the last view of an in-flight action before closing', async () => {
    const click = Promise.withResolvers<void>();
    const first = fakeContext();
    vi.mocked(first.page.locator).mockReturnValue({
      click: () => click.promise,
    } as ReturnType<Page['locator']>);
    const launchContext = vi.fn().mockResolvedValue(first.context);
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext },
    );
    await browser.view();
    const action = browser.click(1);
    const stopped = expect(action).rejects.toThrow('the browser was stopped');
    await Promise.resolve();
    const close = browser.close();
    click.resolve();
    await stopped;
    await close;
    expect(launchContext).toHaveBeenCalledTimes(1);
    expect(first.close).toHaveBeenCalledTimes(1);
  });

  it('cancels a held submission after delayed address revalidation', async () => {
    const resolution = Promise.withResolvers<readonly string[]>();
    const first = fakeContext();
    let handler: ((route: Route) => Promise<void>) | undefined;
    vi.mocked(first.context.route).mockImplementation(async (_url, routeHandler) => {
      handler = async (route) => {
        await routeHandler(route, route.request());
      };
      return { dispose: async () => {}, [Symbol.asyncDispose]: async () => {} };
    });
    const request = {
      url: () => 'https://example.test/send',
      method: () => 'POST',
      isNavigationRequest: () => true,
      headers: () => ({}),
      postData: () => null,
      frame: () => ({ url: () => 'https://example.test/' }),
    };
    const fetch = vi.fn(async () => {});
    const route = {
      request: () => request,
      fulfill: vi.fn(async () => {}),
      fetch,
    } as unknown as Route;
    vi.mocked(first.page.locator).mockReturnValue({
      click: async () => {
        await handler?.(route);
      },
    } as ReturnType<Page['locator']>);
    let resolving = false;
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const browser = createPlaywrightBrowser(
      {
        profileDir: '/unused',
        executablePath: '/unused',
        resolveHost: async () => (resolving ? resolution.promise : ['93.184.216.34']),
      },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    try {
      const result = await browser.click(1);
      expect(result.held).toHaveLength(1);
      now.mockReturnValue(61_000);
      resolving = true;
      const submit = browser.submitHeld(result.held![0]!.id, {
        method: 'POST',
        url: 'https://example.test/send',
      });
      const stopped = expect(submit).rejects.toThrow('the browser was stopped');
      const close = browser.close();
      resolution.resolve(['93.184.216.34']);
      await stopped;
      await close;
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });

  it('retains and retries a context if cleanup after setup fails', async () => {
    const first = fakeContext();
    vi.mocked(first.context.route).mockRejectedValueOnce(new Error('route setup failed'));
    first.close.mockRejectedValueOnce(new Error('cleanup failed'));
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    await expect(browser.view()).rejects.toThrow('browser setup and cleanup failed');
    await expect(browser.view()).rejects.toThrow('the browser could not be closed');
    await browser.close();
    expect(first.close).toHaveBeenCalledTimes(2);
  });

  it('cancels a page request delayed in address resolution after stop', async () => {
    const resolution = Promise.withResolvers<readonly string[]>();
    const first = fakeContext();
    let handler: ((route: Route) => Promise<void>) | undefined;
    vi.mocked(first.context.route).mockImplementation(async (_url, routeHandler) => {
      handler = async (route) => {
        await routeHandler(route, route.request());
      };
      return { dispose: async () => {}, [Symbol.asyncDispose]: async () => {} };
    });
    const fetch = vi.fn(async () => {});
    const abort = vi.fn(async () => {});
    const route = {
      request: () => ({ url: () => 'https://example.test/' }),
      fetch,
      abort,
    } as unknown as Route;
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused', resolveHost: () => resolution.promise },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    await browser.view();
    expect(handler).toBeDefined();
    const request = handler!(route);
    await browser.close();
    resolution.resolve(['93.184.216.34']);
    await request;
    await handler!(route);
    expect(fetch).not.toHaveBeenCalled();
    expect(abort).toHaveBeenCalledTimes(2);
  });

  it('reports a timed-out stop and prevents late launch until the operation settles', async () => {
    const resolution = Promise.withResolvers<readonly string[]>();
    const launchContext = vi.fn();
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused', resolveHost: () => resolution.promise },
      { launchContext, stopTimeoutMs: 1 },
    );
    const open = browser.open('https://example.test/');
    const stopped = expect(open).rejects.toThrow('the browser was stopped');
    await expect(browser.close()).rejects.toThrow('browser stop timed out; its state is unverified');
    await expect(browser.view()).rejects.toThrow('the browser could not be closed');
    resolution.resolve(['93.184.216.34']);
    await stopped;
    await browser.close();
    expect(launchContext).not.toHaveBeenCalled();
  });

  it('retries a timed-out context close without launching another close', async () => {
    const stopped = Promise.withResolvers<void>();
    const first = fakeContext();
    first.close.mockReturnValueOnce(stopped.promise);
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext: vi.fn().mockResolvedValue(first.context), stopTimeoutMs: 1 },
    );
    await browser.view();
    await expect(browser.close()).rejects.toThrow('browser stop timed out; its state is unverified');
    await expect(browser.view()).rejects.toThrow('the browser could not be closed');
    stopped.resolve();
    await browser.close();
    expect(first.close).toHaveBeenCalledTimes(1);
  });
});
