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
  it('keeps concurrent actions and their held requests separate', async () => {
    const first = fakeContext();
    let handler: ((route: Route) => Promise<void>) | undefined;
    vi.mocked(first.context.route).mockImplementation(async (_url, routeHandler) => {
      handler = async (route) => routeHandler(route, route.request());
      return { dispose: async () => {}, [Symbol.asyncDispose]: async () => {} };
    });
    const firstStarted = Promise.withResolvers<void>();
    const finishFirst = Promise.withResolvers<void>();
    const secondClick = vi.fn(async () => {});
    const route = (name: string) =>
      ({
        request: () => ({
          url: () => `https://example.test/${name}`,
          method: () => 'POST',
          isNavigationRequest: () => false,
          headers: () => ({}),
          postData: () => null,
          frame: () => ({ url: () => 'https://example.test/' }),
        }),
        abort: vi.fn(async () => {}),
      }) as unknown as Route;
    vi.mocked(first.page.locator).mockImplementation((selector) => {
      const click = selector.includes('"1"')
        ? async () => {
            await handler?.(route('first'));
            firstStarted.resolve();
            await finishFirst.promise;
          }
        : async () => {
            await handler?.(route('second'));
            await secondClick();
          };
      return { click } as ReturnType<Page['locator']>;
    });
    const browser = createPlaywrightBrowser(
      {
        profileDir: '/unused',
        executablePath: '/unused',
        resolveHost: async () => ['93.184.216.34'],
      },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    await browser.view();
    const firstAction = browser.click(1);
    await firstStarted.promise;
    const secondAction = browser.click(2);
    await Promise.resolve();
    expect(secondClick).not.toHaveBeenCalled();
    finishFirst.resolve();
    const [firstResult, secondResult] = await Promise.all([firstAction, secondAction]);
    expect(firstResult.held?.map((entry) => entry.url)).toEqual(['https://example.test/first']);
    expect(secondResult.held?.map((entry) => entry.url)).toEqual(['https://example.test/second']);
    await browser.close();
  });

  it('sends a held request only once when approval is repeated concurrently', async () => {
    const first = fakeContext();
    let handler: ((route: Route) => Promise<void>) | undefined;
    vi.mocked(first.context.route).mockImplementation(async (_url, routeHandler) => {
      handler = async (route) => routeHandler(route, route.request());
      return { dispose: async () => {}, [Symbol.asyncDispose]: async () => {} };
    });
    const route = {
      request: () => ({
        url: () => 'https://example.test/send',
        method: () => 'POST',
        isNavigationRequest: () => false,
        headers: () => ({}),
        postData: () => null,
        frame: () => ({ url: () => 'https://example.test/' }),
      }),
      abort: vi.fn(async () => {}),
    } as unknown as Route;
    vi.mocked(first.page.locator).mockReturnValue({
      click: async () => handler?.(route),
    } as ReturnType<Page['locator']>);
    const send = vi.fn(async () => {});
    Object.assign(first.context, { request: { fetch: send } });
    const resolution = Promise.withResolvers<readonly string[]>();
    const revalidationStarted = Promise.withResolvers<void>();
    let delayed = false;
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    const browser = createPlaywrightBrowser(
      {
        profileDir: '/unused',
        executablePath: '/unused',
        resolveHost: async () => {
          if (!delayed) return ['93.184.216.34'];
          revalidationStarted.resolve();
          return resolution.promise;
        },
      },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    try {
      const action = await browser.click(1);
      const id = action.held![0]!.id;
      const expected = { method: 'POST', url: 'https://example.test/send' };
      now.mockReturnValue(61_000);
      delayed = true;
      const submit = browser.submitHeld(id, expected);
      await revalidationStarted.promise;
      const again = browser.submitHeld(id, expected);
      const rejected = expect(again).rejects.toThrow('no such held submission');
      resolution.resolve(['93.184.216.34']);
      await submit;
      await rejected;
      expect(send).toHaveBeenCalledTimes(1);
      await browser.close();
    } finally {
      now.mockRestore();
    }
  });

  it('does not attribute a delayed request from an earlier action to a later action', async () => {
    const first = fakeContext();
    let handler: ((route: Route) => Promise<void>) | undefined;
    vi.mocked(first.context.route).mockImplementation(async (_url, routeHandler) => {
      handler = async (route) => routeHandler(route, route.request());
      return { dispose: async () => {}, [Symbol.asyncDispose]: async () => {} };
    });
    const resolution = Promise.withResolvers<readonly string[]>();
    const resolving = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<void>();
    const finishSecond = Promise.withResolvers<void>();
    const abort = vi.fn(async () => {});
    const route = {
      request: () => ({
        url: () => 'https://late.example.test/send',
        method: () => 'POST',
        isNavigationRequest: () => false,
        headers: () => ({}),
        postData: () => null,
        frame: () => ({ url: () => 'https://late.example.test/' }),
      }),
      abort,
    } as unknown as Route;
    let pendingRoute: Promise<void> | undefined;
    vi.mocked(first.page.locator).mockImplementation(
      (selector) =>
        ({
          click: selector.includes('"1"')
            ? async () => {
                pendingRoute = handler?.(route);
                await resolving.promise;
              }
            : async () => {
                secondStarted.resolve();
                await finishSecond.promise;
              },
        }) as ReturnType<Page['locator']>,
    );
    const browser = createPlaywrightBrowser(
      {
        profileDir: '/unused',
        executablePath: '/unused',
        resolveHost: async () => {
          resolving.resolve();
          return resolution.promise;
        },
      },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    await browser.view();
    expect((await browser.click(1)).held).toBeUndefined();
    const second = browser.click(2);
    await secondStarted.promise;
    resolution.resolve(['93.184.216.34']);
    await pendingRoute;
    finishSecond.resolve();
    expect((await second).held).toBeUndefined();
    expect(abort).toHaveBeenCalledTimes(1);
    await browser.close();
  });

  it('cancels an action queued before close without executing it', async () => {
    const first = fakeContext();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const secondClick = vi.fn(async () => {});
    vi.mocked(first.page.locator).mockImplementation(
      (selector) =>
        ({
          click: selector.includes('"1"')
            ? async () => {
                started.resolve();
                await finish.promise;
              }
            : secondClick,
        }) as ReturnType<Page['locator']>,
    );
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext: vi.fn().mockResolvedValue(first.context) },
    );
    await browser.view();
    const action = browser.click(1);
    const stopped = expect(action).rejects.toThrow('the browser was stopped');
    await started.promise;
    const queued = browser.click(2);
    const queuedStopped = expect(queued).rejects.toThrow('the browser was stopped');
    const close = browser.close();
    finish.resolve();
    await Promise.all([stopped, queuedStopped, close]);
    expect(secondClick).not.toHaveBeenCalled();
    expect(first.close).toHaveBeenCalledTimes(1);
  });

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
    await expect(browser.view()).rejects.toThrow(
      'the browser is stopping; try again when it has stopped',
    );
    expect(launchContext).toHaveBeenCalledTimes(1);

    launch.resolve(first.context);
    await stoppedView;
    await Promise.all([close, anotherClose]);
    expect(first.close).toHaveBeenCalledTimes(1);
    await expect(browser.view()).resolves.toMatchObject({ title: 'Title' });
    expect(launchContext).toHaveBeenCalledTimes(2);
    await browser.close();
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it('reports a failed close and blocks reuse until a retried close succeeds', async () => {
    const first = fakeContext();
    first.close.mockRejectedValueOnce(new Error('close failed'));
    const launchContext = vi.fn().mockResolvedValue(first.context);
    const browser = watchBrowser(
      createPlaywrightBrowser(
        { profileDir: '/unused', executablePath: '/unused' },
        { launchContext },
      ),
    );

    await browser.port.view();
    await expect(browser.stop()).rejects.toThrow('close failed');
    await expect(browser.port.view()).rejects.toThrow('the browser could not be closed');
    expect(launchContext).toHaveBeenCalledTimes(1);
    await browser.stop();
    expect(first.close).toHaveBeenCalledTimes(2);
    await expect(browser.port.view()).resolves.toMatchObject({ title: 'Title' });
    expect(launchContext).toHaveBeenCalledTimes(2);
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
    await expect(browser.close()).rejects.toThrow(
      'browser stop timed out; its state is unverified',
    );
    await expect(browser.view()).rejects.toThrow('the browser could not be closed');
    resolution.resolve(['93.184.216.34']);
    await stopped;
    await browser.close();
    expect(launchContext).not.toHaveBeenCalled();
  });

  it('shows no page while a stop is pending or after it failed, without waiting behind an action', async () => {
    const stopped = Promise.withResolvers<void>();
    const first = fakeContext();
    Object.assign(first.page, { screenshot: vi.fn(async () => Buffer.from('png')) });
    first.close.mockReturnValueOnce(stopped.promise);
    const clicked = Promise.withResolvers<void>();
    vi.mocked(first.page.locator).mockReturnValue({
      click: async () => clicked.promise,
    } as unknown as ReturnType<Page['locator']>);
    const browser = createPlaywrightBrowser(
      { profileDir: '/unused', executablePath: '/unused' },
      { launchContext: vi.fn().mockResolvedValue(first.context), stopTimeoutMs: 1 },
    );
    await browser.view();
    const click = browser.click(1);
    await expect(browser.snapshot?.()).resolves.toMatchObject({ title: 'Title' });
    clicked.resolve();
    await click;

    const close = expect(browser.close()).rejects.toThrow('browser stop timed out');
    await expect(browser.snapshot?.()).resolves.toBeUndefined();
    await close;
    await expect(browser.snapshot?.()).resolves.toBeUndefined();
    stopped.resolve();
    await browser.close();
    await expect(browser.snapshot?.()).resolves.toBeUndefined();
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
    await expect(browser.close()).rejects.toThrow(
      'browser stop timed out; its state is unverified',
    );
    await expect(browser.view()).rejects.toThrow('the browser could not be closed');
    stopped.resolve();
    await browser.close();
    expect(first.close).toHaveBeenCalledTimes(1);
  });
});
