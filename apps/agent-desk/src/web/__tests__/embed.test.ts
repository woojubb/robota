// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fillEmbedOrigins } from '../../shared/embed-script';
import { readEmbedScript } from '../embed/build';
import en from '../messages/en.json';
import ko from '../messages/ko.json';

const ORIGIN = 'https://desk.example';
/** Where the service was before; a tag that was redirected still names it. */
const FORMER = 'https://former.example';
const attach = HTMLElement.prototype.attachShadow;
const NARROW = /max-width: 480px/u;
const SHORT = /max-height: 480px/u;

/** Runs the script as a tag on somebody's page would, and hands out what it keeps to itself. */
async function load(
  language: string,
  agent: string | undefined = 'abc123',
  screen: false | RegExp = false,
  /** What the server writes in: where the script was answered, and where the service is. */
  origins: string[] = [ORIGIN],
) {
  document.documentElement.lang = language;
  const tag = document.createElement('script');
  tag.setAttribute('src', `${FORMER}/embed.js`);
  if (agent) tag.dataset.agent = agent;
  vi.spyOn(document, 'currentScript', 'get').mockReturnValue(tag);
  let root: ShadowRoot | undefined;
  vi.spyOn(HTMLElement.prototype, 'attachShadow').mockImplementation(function (
    this: HTMLElement,
    init,
  ) {
    return (root = attach.call(this, init));
  });
  // jsdom has no media queries.
  window.matchMedia = (query) =>
    ({ matches: screen ? screen.test(query) : false }) as MediaQueryList;
  const globals = Object.keys(window).length;
  new Function(fillEmbedOrigins(await readEmbedScript(), origins))();
  expect(Object.keys(window)).toHaveLength(globals);
  const button = () => root!.querySelector('button')!;
  const frame = () => root!.querySelector('iframe');
  return { root: () => root, button, frame };
}

describe('the embed script', () => {
  beforeEach(() => document.body.replaceChildren());
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('adds one button in the language of the page and loads nothing until it is pressed', async () => {
    const korean = await load('ko-KR');
    expect(korean.button().textContent).toBe(ko.embed.open);
    document.body.replaceChildren();
    const { button, frame } = await load('fr');
    expect(button().textContent).toBe(en.embed.open);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(frame()).toBeNull();
  });

  it('opens the agent in a frame, closes on Escape and gives the focus back', async () => {
    const { root, button, frame } = await load('en');
    button().click();
    expect(frame()?.src).toBe(`${ORIGIN}/a/abc123?embed=1`);
    expect(frame()?.title).toBe(en.embed.title);
    expect(button().getAttribute('aria-label')).toBe(en.embed.close);
    expect(root()?.activeElement).toBe(frame());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(frame()?.hidden).toBe(true);
    expect(root()?.activeElement).toBe(button());
    button().click();
    expect(root()?.querySelectorAll('iframe')).toHaveLength(1);
  });

  it('listens only to its own frame', async () => {
    const { button, frame } = await load('en');
    button().click();
    const say = (origin: string, source: Window | null) =>
      window.dispatchEvent(
        new MessageEvent('message', { data: { robotaDesk: 'close' }, origin, source }),
      );
    say('https://elsewhere.example', frame()!.contentWindow);
    say(ORIGIN, window);
    expect(frame()?.hidden).toBe(false);
    say(ORIGIN, frame()!.contentWindow);
    expect(frame()?.hidden).toBe(true);
  });

  it('keeps a chat that covers a phone over what its keyboard leaves visible', async () => {
    const view = Object.assign(new EventTarget(), { height: 700, offsetTop: 0, scale: 1 });
    vi.stubGlobal('visualViewport', view);
    const place = (frame: HTMLIFrameElement | null) => [frame?.style.top, frame?.style.height];
    const become = (change: Partial<typeof view>) => {
      Object.assign(view, change);
      view.dispatchEvent(new Event('resize'));
    };

    const phone = await load('en', 'abc123', NARROW);
    phone.button().click();
    become({ height: 360, offsetTop: 280 });
    expect(place(phone.frame())).toEqual(['280px', '360px']);
    become({ scale: 2, height: 180 });
    expect(place(phone.frame())).toEqual(['', '']);

    document.body.replaceChildren();
    const desktop = await load('en');
    desktop.button().click();
    become({ scale: 1, height: 360 });
    expect(place(desktop.frame())).toEqual(['', '']);
  });

  it.each([
    ['narrow', NARROW],
    ['short', SHORT],
  ])('fills a %s screen, and hides its button only while the page has one', async (_, screen) => {
    const { root, button, frame } = await load('en', 'abc123', screen);
    const styles = root()!.querySelector('style')?.textContent ?? '';
    expect(styles).toMatch(new RegExp(`@media[^{]*${screen.source}`, 'u'));
    button().click();
    expect(frame()?.src).toContain('#full');
    const tell = (robotaDesk: string) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          data: { robotaDesk },
          origin: ORIGIN,
          source: frame()!.contentWindow,
        }),
      );
    expect(button().classList).not.toContain('covered');
    tell('ready');
    expect(button().classList).toContain('covered');
    tell('gone');
    expect(button().classList).not.toContain('covered');
  });

  describe('on a phone, for a website that still names the former address', () => {
    const open = async (origins: string[]) => {
      const { button, frame } = await load('en', 'abc123', NARROW, origins);
      button().click();
      const say = (robotaDesk: string, origin: string) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            data: { robotaDesk },
            origin,
            source: frame()!.contentWindow,
          }),
        );
      return { button, frame, say };
    };

    it.each([
      ['redirected, so that its frame is at the new one', [ORIGIN], ORIGIN],
      ['answered there, with its frame', [FORMER, ORIGIN], FORMER],
      ['answered there before its frame was redirected', [FORMER, ORIGIN], ORIGIN],
    ])('the script and the chat hear each other: %s', async (_, origins, speaksFrom) => {
      const { button, frame, say } = await open(origins);
      // To the chat: that it covers the screen, which a redirect keeps, and the focus once it is there.
      expect(frame()?.src).toBe(`${origins[0]}/a/abc123?embed=1#full`);
      const focused = vi.spyOn(frame()!, 'focus');
      say('ready', 'https://elsewhere.example');
      expect(focused).not.toHaveBeenCalled();
      say('ready', speaksFrom);
      expect(focused).toHaveBeenCalledOnce();
      // From the chat: that it can be closed from within, and that the visitor wants it closed.
      expect(button().classList).toContain('covered');
      say('close', 'https://elsewhere.example');
      expect(frame()?.hidden).toBe(false);
      say('close', speaksFrom);
      expect(frame()?.hidden).toBe(true);
    });

    it('a copy from before the move, deaf to the new address, keeps its own button to close', async () => {
      const { button, frame, say } = await open([FORMER]);
      say('ready', ORIGIN);
      say('close', ORIGIN);
      expect(frame()?.hidden).toBe(false);
      expect(button().classList).not.toContain('covered');
      button().click();
      expect(frame()?.hidden).toBe(true);
    });
  });

  it('draws one button however often the page has the script', async () => {
    const first = await load('en', 'abc123');
    await load('en', 'abc123');
    await load('en', 'def456');
    expect(document.body.childElementCount).toBe(1);
    first.button().click();
    expect(first.frame()?.src).toBe(`${ORIGIN}/a/abc123?embed=1`);
  });

  it('does nothing without an agent to show', async () => {
    const { root } = await load('en', '');
    expect(root()).toBeUndefined();
    expect(document.body.childElementCount).toBe(0);
  });
});
