// This function is serialized into the same isolated world that read the viewport. Keep
// references to the actual controls there. Only integer screenshot points leave the renderer.
export function visibleControls(scale, links) {
  const selector = 'button, summary, [role="button"], [role="tab"], a[href]';
  const excluded = [
    'form',
    '[form]',
    '[formaction]',
    '[formtarget]',
    '[formmethod]',
    '[formenctype]',
    '[formnovalidate]',
    'label',
    'input',
    'textarea',
    'select',
    'iframe',
    'object',
    'embed',
    '[contenteditable]',
    '[hidden]',
    '[inert]',
    '[aria-disabled="true"]',
    ':disabled',
  ].join(',');
  const enabled = (element) =>
    element.isConnected &&
    !element.closest(excluded) &&
    !element.parentElement?.closest(selector) &&
    !element.querySelector('input, textarea, select, button, a[href], [contenteditable]') &&
    element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });

  function destination(element) {
    if (!(element instanceof HTMLAnchorElement)) return undefined;
    const target = element.getAttribute('target');
    if (
      element.hasAttribute('download') ||
      (target !== null && target.toLowerCase() !== '_self') ||
      element.hasAttribute('ping')
    )
      return;
    const url = URL.parse(element.href);
    if (
      url &&
      url.origin === location.origin &&
      url.href !== location.href &&
      !url.href.includes('#') &&
      links.includes(url.href) &&
      !document.querySelector('base[target]')
    )
      return url.href;
  }

  function accepts({ element, left, top, href }) {
    const hit = document.elementFromPoint(left, top);
    return (
      hit &&
      hit.closest(selector) === element &&
      !hit.closest(excluded) &&
      enabled(element) &&
      destination(element) === href
    );
  }

  // As with text, reject centers hidden under a decorative pointer-transparent overlay.
  const original = document.adoptedStyleSheets.slice();
  const overlays = new CSSStyleSheet();
  overlays.replaceSync('* { pointer-events: auto !important }');
  document.adoptedStyleSheets = [...original, overlays];
  const choices = [];
  const elements = document.querySelectorAll(selector);
  for (let i = 0; i < Math.min(elements.length, 256) && choices.length < 48; i++) {
    const element = elements[i];
    if (!(element instanceof HTMLElement) || !enabled(element)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const x = Math.floor(((rect.left + rect.right) * scale) / 2);
    const y = Math.floor(((rect.top + rect.bottom) * scale) / 2);
    // Offscreen centers cannot pass hit testing. Skip document-wide base checks for them.
    if (x < 0 || y < 0 || x >= innerWidth * scale || y >= innerHeight * scale) continue;
    const href = destination(element);
    if (element instanceof HTMLAnchorElement && !href) continue;
    const point = { x, y, kind: href ? 'link' : 'button' };
    const choice = { point, element, href, left: (x + 0.5) / scale, top: (y + 0.5) / scale };
    if (accepts(choice)) choices.push(choice);
  }
  document.adoptedStyleSheets = original;
  const targets = choices.filter(accepts).slice(0, 24);
  // A hover or pointerdown handler can change the hit target after script execution resumes.
  // Check the actual trusted input against the retained node, including on the final click.
  globalThis.armClick = (index) => {
    const item = targets[index];
    if (!item || !accepts(item)) return;
    const abort = new AbortController();
    let started = false,
      blocked = false,
      clicked = false;
    function check(event) {
      if (!event.isTrusted) return;
      if (
        blocked ||
        event.target.closest(selector) !== item.element ||
        !accepts(item) ||
        (event.type !== 'pointerdown' && !started)
      ) {
        blocked = true;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (event.type === 'pointerdown') started = true;
      if (event.type === 'click') clicked = true;
    }
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'])
      window.addEventListener(type, check, { capture: true, signal: abort.signal });
    globalThis.finishClick = () => {
      abort.abort();
      return clicked && !blocked;
    };
    return { left: item.left, top: item.top, href: item.href };
  };
  return targets.map((item) => item.point);
}
