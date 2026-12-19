// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readEmbedScript } from '../embed/build';
import en from '../messages/en.json';
import ko from '../messages/ko.json';

const ORIGIN = 'https://desk.example';
const attach = HTMLElement.prototype.attachShadow;

/** Runs the script as a tag on somebody's page would, and hands out what it keeps to itself. */
async function load(language: string, agent: string | undefined = 'abc123', narrow = false) {
  document.documentElement.lang = language;
  const tag = document.createElement('script');
  tag.setAttribute('src', `${ORIGIN}/embed.js`);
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
  window.matchMedia = () => ({ matches: narrow }) as MediaQueryList;
  const globals = Object.keys(window).length;
  new Function(await readEmbedScript())();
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

    const phone = await load('en', 'abc123', true);
    phone.button().click();
    become({ height: 360, offsetTop: 280 });
    expect(place(phone.frame())).toEqual(['280px', '360px']);
    become({ scale: 2, height: 180 });
    expect(place(phone.frame())).toEqual(['', '']);

    const desktop = await load('en');
    desktop.button().click();
    become({ scale: 1, height: 360 });
    expect(place(desktop.frame())).toEqual(['', '']);
  });

  it('does nothing without an agent to show', async () => {
    const { root } = await load('en', '');
    expect(root()).toBeUndefined();
    expect(document.body.childElementCount).toBe(0);
  });
});
