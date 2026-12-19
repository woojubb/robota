/*
 * The button a website adds with one script tag. It opens the agent's page in a frame and touches
 * nothing else of the page: no globals, and everything it draws lives in its own shadow tree, styled
 * through the CSSOM so that a strict content policy on the host page does not stop it.
 */
(() => {
  const script = document.currentScript;
  const slug = script?.dataset.agent;
  if (!slug || !document.body) return;
  // Two buttons would lie on each other, so the first script on a page is the one that counts.
  if (document.querySelector('[data-robota-desk]')) return;
  // Written in when the script is answered: after a redirect its own `src` still names the address before.
  const origins = __ORIGINS__;
  const all = __WORDS__;
  const language = (document.documentElement.lang || navigator.language).slice(0, 2).toLowerCase();
  const words = all[language] || all.en;

  const styles = `
    :host { all: initial; position: fixed; right: 0; bottom: 0; z-index: 2147483000; color-scheme: light dark; }
    button, iframe { position: fixed; box-sizing: border-box; }
    button { right: max(20px, env(safe-area-inset-right)); bottom: max(20px, env(safe-area-inset-bottom));
      display: flex; align-items: center; justify-content: center; gap: 9px; height: 52px; min-width: 52px;
      margin: 0; padding: 0 20px 0 17px; border: 0; border-radius: 26px; cursor: pointer;
      background: #1f4f3c; color: #fbf9f5; font: 600 16px/1 system-ui, sans-serif;
      box-shadow: 0 1px 2px rgb(30 25 20 / .2), 0 10px 28px -8px rgb(30 25 20 / .45); }
    button:hover { background: #173d2e; }
    button:focus-visible { outline: 3px solid #fbf9f5; outline-offset: -6px; }
    button[aria-expanded=true] { padding: 0; width: 52px; }
    button[aria-expanded=true] span { display: none; }
    svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
    iframe { right: max(20px, env(safe-area-inset-right)); bottom: 84px; width: 384px; height: min(620px, calc(100dvh - 104px));
      border: 1px solid rgb(120 110 95 / .4); border-radius: 14px; background: Canvas;
      box-shadow: 0 24px 60px -20px rgb(30 25 20 / .5); }
    iframe[hidden] { display: none; }
    @media (max-width: 480px), (max-height: 480px) {
      iframe { inset: 0; width: 100%; height: 100dvh; border: 0; border-radius: 0; }
      button[aria-expanded=true] { top: 4px; right: 4px; bottom: auto; height: 44px; min-width: 44px; width: 44px; }
      button.covered[aria-expanded=true] { display: none; }
    }`;
  const bell = 'M4.5 16a7.5 7.5 0 0 1 15 0M3 16h18M5 19.25h14M12 8.5V5.25M9.75 5.25h4.5';
  const cross = 'm6 6 12 12M18 6 6 18';

  const host = document.createElement('div');
  host.dataset.robotaDesk = '';
  const root = host.attachShadow({ mode: 'closed' });
  if (root.adoptedStyleSheets && 'replaceSync' in CSSStyleSheet.prototype) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    root.adoptedStyleSheets = [sheet];
  } else root.appendChild(document.createElement('style')).textContent = styles;

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = svg.appendChild(document.createElementNS(svg.namespaceURI, 'path'));
  const label = document.createElement('span');
  label.textContent = words.open;
  const button = document.createElement('button');
  button.type = 'button';
  button.append(svg, label);
  root.append(button);

  let frame;
  let full;
  // An open phone keyboard shortens what is visible and may move it down. A chat that covers the screen
  // follows, so its close button and the box to write in both stay in sight.
  const narrow = matchMedia('(max-width: 480px), (max-height: 480px)');
  const view = window.visualViewport;
  const fit = () => {
    if (!frame) return;
    const follows = narrow.matches && view.scale < 1.01;
    frame.style.top = follows ? `${view.offsetTop}px` : '';
    frame.style.height = follows ? `${view.height}px` : '';
  };
  for (const change of ['resize', 'scroll']) view?.addEventListener(change, fit);
  const show = (open) => {
    if (open && !frame) {
      frame = document.createElement('iframe');
      // Where the chat covers the screen it also covers this button, so the page brings its own.
      full = narrow.matches;
      frame.src = `${origins[0]}/a/${encodeURIComponent(slug)}?embed=1${full ? '#full' : ''}`;
      frame.title = words.title;
      root.insertBefore(frame, button);
    }
    if (frame) frame.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) button.setAttribute('aria-label', words.close);
    else button.removeAttribute('aria-label');
    path.setAttribute('d', open ? cross : bell);
  };
  const isOpen = () => button.getAttribute('aria-expanded') === 'true';
  const close = () => {
    show(false);
    button.focus();
  };
  button.addEventListener('click', () => {
    if (isOpen()) return close();
    show(true);
    frame.focus();
  });
  addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen()) close();
  });
  addEventListener('message', (event) => {
    if (!frame || event.source !== frame.contentWindow) return;
    if (!origins.includes(event.origin)) return;
    // The page says that it is there once it can be closed from within, and when it no longer is.
    if (event.data?.robotaDesk === 'gone') button.classList.remove('covered');
    if (event.data?.robotaDesk === 'ready') {
      button.classList.toggle('covered', full);
      // The frame had the focus before its page was there; only a new focus reaches into the page.
      if (isOpen() && root.activeElement === frame) {
        frame.blur();
        frame.focus();
      }
    }
    if (event.data?.robotaDesk === 'close' && isOpen()) close();
  });

  show(false);
  document.body.append(host);
})();
