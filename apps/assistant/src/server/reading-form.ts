import type { TReadingSelection } from '../shared/remote-browser';
import { readingRange, readingURL, type IReadingDetails } from '../shared/requested-site';
import type { INavigationMethods } from './remote-navigation';

export interface IReadingMethods extends INavigationMethods {
  'Page.bringToFront': unknown;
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
  // The public HTML can render empty lists. The site then populates the three
  // lists, selected options and visible label in separate updates.
  const check = () => {
    if (document.readyState === 'loading') return;
    const picker = document.querySelector('section._fortune ._dateCustomSelect');
    const trigger = picker?.querySelector(':scope > a._trigger');
    if (!trigger) return;
    const lists = picker.querySelectorAll('ul._ul');
    if (lists.length !== 3) return;
    const selected = Array.from(lists, l => l.querySelector('li[aria-selected="true"] > a.link')?.textContent.trim());
    if (selected.some(value => !value || !/^\d{1,4}$/.test(value))) return;
    const [year,month,day] = selected.map(Number);
    if (lists[0].children.length < year - 1940 + 1 || lists[1].children.length < 12 ||
        lists[2].children.length < new Date(Date.UTC(year,month,0)).getUTCDate()) return;
    const caption = trigger.textContent.replace(/\s+/gu, '').match(/^\uc0dd\ub144\uc6d4\uc77c(\d{4})\ub144(\d{1,2})\uc6d4(\d{1,2})\uc77c$/u);
    if (caption && selected.every((value,i) => Number(value) === Number(caption[i+1]))) finish(trigger);
  };
  const timer = setTimeout(() => finish('loading'), 1800);
  const observer = new MutationObserver(check);
  observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-selected'] });
  document.addEventListener('DOMContentLoaded', check);
  check();
})`;

// The site's captions include both a symbol and a time range. Require the complete
// ordered list so a stale position can never silently pick a different range.
const BANDS = [
  '\u5b50(\uc790)',
  '\u4e11(\ucd95)',
  '\u5bc5(\uc778)',
  '\u536f(\ubb18)',
  '\u8fb0(\uc9c4)',
  '\u5df3(\uc0ac)',
  '\u5348(\uc624)',
  '\u672a(\ubbf8)',
  '\u7533(\uc2e0)',
  '\u9149(\uc720)',
  '\u620c(\uc220)',
  '\u4ea5(\ud574)',
].map((symbol, slot) => symbol + readingRange(slot).replace('–', '~'));

// Only the reviewed dropdowns get synthetic, already-cancelled clicks. Never follow their
// tracking anchors. All checks and clicks run synchronously before the viewer is issued.
const SELECT = String.raw`function(expected, date, gender, time) {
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
  const captions = ['\uc131\ubcc4', '\uc591\ub825', '\ubaa8\ub984'];
  const valid = () => window === window.top && location.href.replace(/#$/, '').replace('%20', '+') === expected &&
    form && box && one(document, section) === form && one(form, '.pop_select_box._dateCustomSelect') === box &&
    one(box, ':scope > a.select_pop._trigger') === trigger && visible(trigger) &&
    label(one(form, '.tab_wrap._tabContainer [aria-selected="true"]')) === '\uc624\ub298\uc6b4\uc138' &&
    Array.from(form.querySelectorAll('._togglePanelSelect ._trigger ._label'), label).join('/') === captions.join('/') &&
    one(form, 'input._remember[type="checkbox"]')?.checked === false &&
    label(one(form, 'button._resultBtn')) === '\uc6b4\uc138\ud655\uc778\ud558\uae30';
  const safe = link => link instanceof HTMLAnchorElement &&
    !link.matches('[target],[download],[ping]') && !link.querySelector('button,input,select,textarea,a');
  const click = link => {
    if (!valid() || !safe(link) || !visible(link) ||
        link.closest('[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"],[contenteditable],button,label')) return false;
    const event = new MouseEvent('click', { bubbles: true, cancelable: true, view: window });
    event.preventDefault();
    link.dispatchEvent(event);
    return true;
  };
  const selected = list => label(one(list, 'li.item._li[role="tab"][aria-selected="true"] > a.link'));
  const expanded = () => trigger.getAttribute('aria-expanded') === 'true';
  const lists = () => box.querySelectorAll('ul.lst_item._ul[role="tablist"]');
  const matches = values => {
    const caption = label(trigger).match(/^\uc0dd\ub144\uc6d4\uc77c(\d{4})\ub144(\d{1,2})\uc6d4(\d{1,2})\uc77c$/u);
    return caption && values.every((value,i) => Number(value) === Number(caption[i+1]));
  };
  // Bind the original controls and check their full options before the first edit.
  // Recheck the captions and selected rows after each edit, including the final one.
  const panel = (name, field, options, target) => {
    const selector = '.system_select_box > .' + name + '._togglePanelSelect > .select_group._trigger[role="tablist"]';
    const root = one(form, selector);
    const button = one(root, ':scope > a.btn_select');
    const list = one(root, ':scope > .group_wrap._layer_panel > ul.group_list[role="tablist"]');
    const rows = ':scope > li.group_item[role="tab"] > a:only-child';
    const links = Array.from(list?.querySelectorAll(rows) ?? []);
    const check = open => {
      if (!root || one(form, selector) !== root || root.getAttribute('aria-expanded') !== String(open) ||
          !safe(button) || !visible(button) || one(root, ':scope > a.btn_select') !== button ||
          label(one(button, '._label')) !== captions[field] || links.length !== options.length ||
          list?.children.length !== options.length || !root.contains(list)) return false;
      const current = list.querySelectorAll(rows);
      return current.length === links.length && links.every((link,i) =>
        current[i] === link && safe(link) && label(link) === options[i] &&
        link.parentElement.getAttribute('aria-selected') === String(options[i] === captions[field]));
    };
    return { button, field, options, target, links, check };
  };
  const panels = gender === undefined ? [] : [
    panel('gender', 0, ['\ub0a8\uc131','\uc5ec\uc131','\uc131\ubcc4'], gender),
    panel('time', 2, ['\ubaa8\ub984', ...${JSON.stringify(BANDS)}], time),
  ];
  const ready = opened => valid() && !expanded() && panels.every(p => p.check(p === opened)) &&
    (!panels.length || one(form, '.system_select_box > .year._togglePanelSelect > ._trigger')?.getAttribute('aria-expanded') === 'false');
  if (!ready() || lists().length !== 3) return 'changed';
  const initial = Array.from(lists(), selected);
  if (!matches(initial)) return 'changed';
  const [y, m, d] = initial.map(Number);
  // Site and browser may use different time zones near midnight.
  const today = Math.floor(Date.now() / 86400000);
  if (!(Math.abs(Date.UTC(y, m - 1, d) / 86400000 - today) <= 1)) return 'changed';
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
  if (!choices(0)?.has(wanted[0]) || !choices(1)?.has(wanted[1]) || !choices(2)) return 'changed';
  if (!click(trigger)) return 'changed';
  for (let i = 0; i < 3; i++) {
    if (!valid() || !expanded() || lists().length !== 3) return false;
    const link = choices(i)?.get(wanted[i]);
    if (!link || (selected(lists()[i]) !== wanted[i] && !click(link))) return false;
    if (!valid() || selected(lists()[i]) !== wanted[i]) return false;
  }
  const complete = opened => ready(opened) && matches(wanted) && lists().length === 3 &&
    wanted.every((value, i) => selected(lists()[i]) === value);
  if (!expanded() || !click(trigger) || !complete()) return false;
  for (const p of panels) {
    if (p.target === undefined) continue;
    if (!click(p.button) || !complete(p) || !click(p.links[p.target])) return false;
    captions[p.field] = p.options[p.target];
    if (!complete()) return false;
  }
  return true;
}`;

export async function fillDate(
  send: TSend,
  date: string,
  current: () => Promise<boolean>,
  active: () => boolean,
  details?: IReadingDetails,
): Promise<TReadingSelection> {
  if (
    details !== undefined &&
    (!details ||
      (details.gender !== 'male' && details.gender !== 'female') ||
      (details.slot !== undefined &&
        (!Number.isInteger(details.slot) || details.slot < 0 || details.slot >= BANDS.length)))
  )
    return 'manual';
  const fields = details ? [{ value: details.gender === 'male' ? 0 : 1 }] : [];
  if (details?.slot !== undefined) fields.push({ value: details.slot + 1 });
  const expected = readingURL().href;
  const top = async () => (await send('Page.getFrameTree')).frameTree.frame;
  // A new target can be visible before its first navigation commits. Never wait out
  // a different destination, switch frames or repeat an attempted edit.
  let original = await top();
  if (!original.id || original.urlFragment || !active()) return 'changed';
  // A fresh target can report an empty URL before even about:blank. Activate
  // the target first so background throttling cannot stall its initial load.
  await send('Page.bringToFront');
  const deadline = Date.now() + 5_000;
  while (original.url === '' || original.url === 'about:blank') {
    if (original.urlFragment || !active()) return 'changed';
    if (Date.now() >= deadline) return 'loading';
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (!active()) return 'changed';
    const next = await top();
    if (next.id !== original.id) return 'changed';
    original = next;
  }
  if (!original.loaderId || original.urlFragment || original.url.replace('%20', '+') !== expected)
    return 'changed';
  const unchanged = async () => {
    const frame = await top();
    return (
      frame.id === original.id &&
      frame.loaderId === original.loaderId &&
      (!frame.urlFragment || frame.urlFragment === '#') &&
      frame.url.replace(/#$/, '').replace('%20', '+') === expected
    );
  };
  if (!(await unchanged()) || !active()) return 'changed';
  const { executionContextId } = await send('Page.createIsolatedWorld', { frameId: original.id });
  if (!Number.isSafeInteger(executionContextId) || executionContextId <= 0) return 'changed';
  // Observe only. Each observation fits inside one socket command. Between windows
  // verify the document and lease. A dispatch is never retried, even on reply loss.
  for (let window = 0; window < 5; window++) {
    const ready = await send('Runtime.evaluate', {
      contextId: executionContextId,
      expression: READY,
      returnByValue: false,
      awaitPromise: true,
      silent: true,
      timeout: 3000,
    });
    if (ready.exceptionDetails) return 'unavailable';
    if (!active() || !(await unchanged())) return 'changed';
    if (ready.result.value === 'loading') continue;
    const objectId = ready.result.objectId;
    if (typeof objectId !== 'string' || !objectId) return 'changed';
    if (!(await current()) || !active()) return 'manual';
    try {
      const { result, exceptionDetails } = await send('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: SELECT,
        arguments: [{ value: expected }, { value: date }, ...fields],
        returnByValue: true,
        silent: true,
      });
      if (exceptionDetails || !(await unchanged()) || !active()) return 'unconfirmed';
      if (result.value === 'changed') return 'changed';
      return result.value === true ? 'filled' : 'unconfirmed';
    } catch {
      return 'unconfirmed';
    }
  }
  return 'loading';
}
