import { readingURL } from '../shared/requested-site';
import type { INavigationMethods } from './remote-navigation';

export interface IReadingMethods extends INavigationMethods {
  'Page.getFrameTree': {
    frameTree: { frame: { id: string; loaderId: string; url: string; urlFragment?: string } };
  };
  'Runtime.evaluate': {
    result: { value?: unknown; objectId?: string };
    exceptionDetails?: unknown;
  };
  'Runtime.callFunctionOn': INavigationMethods['Runtime.evaluate'];
}

type TSend = <K extends keyof IReadingMethods>(
  method: K,
  params?: Record<string, unknown>,
) => Promise<IReadingMethods[K]>;

// Keep a handle to the original control in an isolated world. The wait cannot receive the date.
const READY = String.raw`new Promise(resolve => {
  const finish = node => {
    clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener('DOMContentLoaded', check);
    resolve(node);
  };
  const check = () => {
    if (document.readyState === 'loading') return;
    const picker = document.querySelector('section._fortune ._dateCustomSelect');
    if (picker?.querySelectorAll('ul._ul li[aria-selected="true"]').length === 3)
      finish(picker.querySelector(':scope > a._trigger'));
  };
  const timer = setTimeout(() => finish(null), 2500);
  const observer = new MutationObserver(check);
  observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  document.addEventListener('DOMContentLoaded', check);
  check();
})`;

// Only the reviewed dropdown gets synthetic, already-cancelled clicks. Never follow its
// tracking anchors. All checks and clicks run synchronously before the viewer is issued.
const SELECT = String.raw`function(expected, date) {
  const one = (parent, selector) => {
    const nodes = parent?.querySelectorAll(selector);
    return nodes?.length === 1 ? nodes[0] : null;
  };
  const label = node => node?.textContent.replace(/\s+/gu, '');
  const section = 'section.sc_new.cs_sign._cs_nlucky._fortune.api_index';
  const form = one(document, section);
  const box = one(form, '.pop_select_box._dateCustomSelect');
  const trigger = this;
  const visible = node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const valid = () => window === window.top && location.href.replace(/#$/, '').replace('%20', '+') === expected &&
    form && box && one(document, section) === form && one(form, '.pop_select_box._dateCustomSelect') === box &&
    one(box, ':scope > a.select_pop._trigger') === trigger && visible(trigger) &&
    label(one(form, '.tab_wrap._tabContainer [aria-selected="true"]')) === '\uc624\ub298\uc6b4\uc138' &&
    Array.from(form.querySelectorAll('._togglePanelSelect ._trigger ._label'), label).join('/') ===
      '\uc131\ubcc4/\uc591\ub825/\ubaa8\ub984' &&
    one(form, 'input._remember[type="checkbox"]')?.checked === false &&
    label(one(form, 'button._resultBtn')) === '\uc6b4\uc138\ud655\uc778\ud558\uae30';
  const click = link => {
    if (!valid() || !(link instanceof HTMLAnchorElement) || !visible(link) ||
        link.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[contenteditable],button,label') ||
        link.matches('[target],[download],[ping]') || link.querySelector('button,input,select,textarea,a')) return false;
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
    event.preventDefault();
    link.dispatchEvent(event);
    return true;
  };
  const selected = list => label(one(list, 'li.item._li[role="tab"][aria-selected="true"] > a.link'));
  const expanded = () => trigger.getAttribute('aria-expanded') === 'true';
  const lists = () => box.querySelectorAll('ul.lst_item._ul[role="tablist"]');
  const matches = ([y, m, d]) => label(trigger) ===
    '\uc0dd\ub144\uc6d4\uc77c' + y + '\ub144' + m + '\uc6d4' + d + '\uc77c';
  if (!valid() || expanded() || lists().length !== 3) return false;
  const initial = Array.from(lists(), selected);
  if (!matches(initial)) return false;
  const [y, m, d] = initial.map(Number);
  // Site and browser may use different time zones near midnight.
  const today = Math.floor(Date.now() / 86400000);
  if (!(Math.abs(Date.UTC(y, m - 1, d) / 86400000 - today) <= 1)) return false;
  const wanted = date.split('-').map(n => String(Number(n)));
  const choices = i => {
    const list = lists()[i];
    const links = list.querySelectorAll(':scope > li.item._li[role="tab"] > a.link');
    if (list.children.length !== links.length || links.length > 200) return;
    const values = new Map(Array.from(links, a => [label(a), a]));
    const first = i === 0 ? 1940 : 1;
    if (values.size !== links.length) return;
    if (i === 0 && first + values.size - 1 !== y) return;
    if (i === 1 && values.size !== 12) return;
    if (i === 2 && (values.size < 28 || values.size > 31)) return;
    for (let n = first; n < first + values.size; n++) if (!values.has(String(n))) return;
    return values;
  };
  // Wait to look up the requested day until the site has adjusted the month length.
  if (!choices(0)?.has(wanted[0]) || !choices(1)?.has(wanted[1]) || !choices(2)) return false;
  if (!click(trigger)) return false;
  for (let i = 0; i < 3; i++) {
    if (!valid() || !expanded() || lists().length !== 3) return false;
    const link = choices(i)?.get(wanted[i]);
    if (!link || (selected(lists()[i]) !== wanted[i] && !click(link))) return false;
    if (!valid() || selected(lists()[i]) !== wanted[i]) return false;
  }
  return expanded() && click(trigger) && valid() && !expanded() && matches(wanted) &&
    lists().length === 3 && wanted.every((value, i) => selected(lists()[i]) === value);
}`;

export async function fillDate(
  send: TSend,
  date: string,
  current: () => Promise<boolean>,
  active: () => boolean,
) {
  const expected = readingURL().href;
  const top = async () => (await send('Page.getFrameTree')).frameTree.frame;
  // A new target can be visible before its first navigation commits. Never wait out
  // a different destination, switch frames or repeat an attempted edit.
  let original = await top();
  for (let n = 0; n < 15 && original.url === 'about:blank'; n++) {
    if (!original.id || original.urlFragment || !active()) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
    const next = await top();
    if (next.id !== original.id) return false;
    original = next;
  }
  if (
    !original.id ||
    !original.loaderId ||
    original.urlFragment ||
    original.url.replace('%20', '+') !== expected
  )
    return false;
  const unchanged = async () => {
    const frame = await top();
    return (
      frame.id === original.id &&
      frame.loaderId === original.loaderId &&
      (!frame.urlFragment || frame.urlFragment === '#') &&
      frame.url.replace(/#$/, '').replace('%20', '+') === expected
    );
  };
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: original.id });
  if (!Number.isSafeInteger(executionContextId) || executionContextId <= 0) return false;
  const ready = await send('Runtime.evaluate', {
    contextId: executionContextId,
    expression: READY,
    returnByValue: false,
    awaitPromise: true,
    silent: true,
    timeout: 3000,
  });
  const objectId = ready.result.objectId;
  if (
    typeof objectId !== 'string' ||
    !objectId ||
    ready.exceptionDetails ||
    !(await unchanged()) ||
    !(await current()) ||
    !active()
  )
    return false;
  const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: SELECT,
    arguments: [{ value: expected }, { value: date }],
    returnByValue: true,
    silent: true,
  });
  return !exceptionDetails && result.value === true && (await unchanged()) && active();
}
