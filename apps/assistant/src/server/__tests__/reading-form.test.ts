// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { runInContext } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';
import { readingURL, type IReadingDetails } from '../../shared/requested-site';
import { fillDate, type IReadingMethods } from '../reading-form';

afterEach(() => vi.restoreAllMocks());

function required<T>(value: T | null | undefined): T {
  if (value == null) throw new Error('Missing fixture control');
  return value;
}

const times = [
  '\ubaa8\ub984',
  '\u5b50(\uc790) 23:30 ~ 01:29',
  '\u4e11(\ucd95) 01:30 ~ 03:29',
  '\u5bc5(\uc778) 03:30 ~ 05:29',
  '\u536f(\ubb18) 05:30 ~ 07:29',
  '\u8fb0(\uc9c4) 07:30 ~ 09:29',
  '\u5df3(\uc0ac) 09:30 ~ 11:29',
  '\u5348(\uc624) 11:30 ~ 13:29',
  '\u672a(\ubbf8) 13:30 ~ 15:29',
  '\u7533(\uc2e0) 15:30 ~ 17:29',
  '\u9149(\uc720) 17:30 ~ 19:29',
  '\u620c(\uc220) 19:30 ~ 21:29',
  '\u4ea5(\ud574) 21:30 ~ 23:29',
];

function panel(name: string, labels: string[], selected = 0) {
  return `<div class="${name} _togglePanelSelect">
    <div class="select_group _trigger" role="tablist" aria-expanded="false">
      <a class="btn_select" href="/track"><span class="_label">${labels[selected]}</span></a>
      <div class="group_wrap _layer_panel" hidden>
        <ul class="group_list" role="tablist">
          ${labels.map((text, i) => `<li class="group_item" role="tab" aria-selected="${i === selected}"><a href="/track">${text}</a></li>`).join('')}
        </ul>
      </div>
    </div>
  </div>`;
}

function fixture() {
  const { window } = jsdom;
  const { document } = window;
  jsdom.reconfigure({ url: readingURL().href });
  vi.spyOn(window.Date, 'now').mockReturnValue(Date.UTC(2004, 11, 31));
  const context = jsdom.getInternalVMContext();
  window.Element.prototype.checkVisibility = () => true;
  document.body.innerHTML = `
    <section class="sc_new cs_sign _cs_nlucky _fortune api_index">
      <div class="tab_wrap _tabContainer"><span aria-selected="true">\uc624\ub298\uc6b4\uc138</span></div>
      <div class="tab_wrap2 _tabContainer"><span aria-selected="true">Details</span></div>
      <div class="system_select_box">
        ${panel('gender', ['\ub0a8\uc131', '\uc5ec\uc131', '\uc131\ubcc4'], 2)}
        ${panel('year', ['\uc591\ub825'])}
        ${panel('time', times)}
      </div>
      <div class="pop_select_box _dateCustomSelect">
        <a class="select_pop _trigger" href="/track" aria-expanded="false"></a>
        <div class="select_box _root" hidden>
          ${'<ul class="lst_item _ul" role="tablist"></ul>'.repeat(3)}
        </div>
      </div>
      <input type="checkbox" class="_remember">
      <button class="_resultBtn">\uc6b4\uc138 \ud655\uc778\ud558\uae30</button>
    </section>`;
  const form = required(document.querySelector('section'));
  const trigger = required(form.querySelector('._dateCustomSelect ._trigger'));
  const lists = form.querySelectorAll('._dateCustomSelect ul');
  const choice = [2004, 12, 31];
  function display() {
    const [year, month, day] = choice;
    trigger.innerHTML =
      '  <span class="blind">\uc0dd\ub144\uc6d4\uc77c</span> ' +
      year +
      '\ub144 ' +
      month +
      '\uc6d4 ' +
      day +
      '\uc77c   ';
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    [65, 12, days].forEach((count, i) => {
      lists[i].innerHTML = Array.from({ length: count }, (_, index) => {
        const value = index + (i === 0 ? 1940 : 1);
        return `<li class="item _li" role="tab" aria-selected="${choice[i] === value}">
          <a class="link" href="/track">${value}</a></li>`;
      }).join('');
    });
  }
  display();
  const clicks: string[] = [];
  const hook = { waiting: () => {}, before: () => {}, ignore: false };
  form.addEventListener('click', (event: { target: unknown; defaultPrevented: boolean }) => {
    const link = required(
      Array.from<typeof trigger>(form.querySelectorAll('a')).find((a) => a === event.target),
    );
    if (!event.defaultPrevented) clicks.push('followed');
    const group = link.closest('.select_group');
    if (group) {
      const opening = link.matches('.btn_select');
      clicks.push(opening ? 'open' : link.textContent);
      required(group.querySelector('._layer_panel')).toggleAttribute('hidden', !opening);
      group.setAttribute('aria-expanded', String(opening));
      if (!opening) {
        for (const option of group.querySelectorAll('li'))
          option.setAttribute('aria-selected', String(option === link.parentElement));
        required(group.querySelector('._label')).textContent = link.textContent;
      }
    } else if (link === trigger) {
      clicks.push('toggle');
      required(form.querySelector('._root')).toggleAttribute('hidden');
      trigger.setAttribute(
        'aria-expanded',
        String(trigger.getAttribute('aria-expanded') !== 'true'),
      );
    } else {
      clicks.push(link.textContent);
      const index = Array.from(lists).indexOf(required(link.closest('ul')));
      if (index < 0 || hook.ignore) return;
      choice[index] = Number(link.textContent);
      choice[2] = Math.min(choice[2], new Date(Date.UTC(choice[0], choice[1], 0)).getUTCDate());
      display();
    }
  });
  let handle: unknown;
  async function send<K extends keyof IReadingMethods>(
    method: K,
    params: Record<string, unknown> = {},
  ) {
    if (method === 'Page.bringToFront') return {};
    if (method === 'Page.getFrameTree')
      return { frameTree: { frame: { id: 'frame', loaderId: 'page', url: readingURL().href } } };
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (method === 'Runtime.evaluate') {
      const waiting = runInContext(String(params.expression), context);
      hook.waiting();
      handle = await waiting;
      hook.before();
      return {
        result:
          typeof handle === 'string'
            ? { value: handle }
            : { objectId: handle ? 'node' : undefined },
      };
    }
    if (method === 'Runtime.callFunctionOn') {
      const select = runInContext('(' + params.functionDeclaration + ')', context);
      const args = params.arguments as { value: string }[];
      return { result: { value: select.call(handle, ...args.map((arg) => arg.value)) } };
    }
    throw new Error('Unexpected browser operation');
  }
  const fill = (date = '2000-02-29', details?: IReadingDetails) =>
    fillDate(
      send as Parameters<typeof fillDate>[0],
      date,
      async () => true,
      () => true,
      details,
    );
  return { trigger, lists, form, hook, choice, clicks, fill, display };
}

it.each(times.slice(1).map((label, slot) => ({ label, slot })))(
  'prepares the reviewed day, gender and $label without confirming or saving',
  async ({ label, slot }) => {
    const { form, fill, clicks, choice } = fixture();
    const submitted = vi.fn();
    required(form.querySelector('button')).addEventListener('click', submitted);
    const gender = slot % 2 === 0 ? 'male' : 'female';
    expect(await fill(undefined, { gender, slot })).toBe('filled');
    expect(choice).toEqual([2000, 2, 29]);
    expect(Array.from(form.querySelectorAll('._label'), (el) => el.textContent)).toEqual([
      gender === 'male' ? '\ub0a8\uc131' : '\uc5ec\uc131',
      '\uc591\ub825',
      label,
    ]);
    expect(form.querySelector('[aria-expanded="true"]')).toBeNull();
    expect(required(form.querySelector('input')).checked).toBe(false);
    expect(submitted).not.toHaveBeenCalled();
    expect(clicks).not.toContain('followed');
  },
);

it('keeps time unknown when the person only chose a gender', async () => {
  const { fill, clicks } = fixture();
  expect(await fill(undefined, { gender: 'female' })).toBe('filled');
  expect(clicks).toEqual(['toggle', '2000', '2', 'toggle', 'open', '\uc5ec\uc131']);
});

it.each(['period', 'symbol', 'gender', 'selected', 'open', 'target', 'remember'])(
  'leaves a changed option list untouched (%s)',
  async (reason) => {
    const { fill, form, clicks } = fixture();
    const time = required(form.querySelector('.time li:last-child a'));
    if (reason === 'period') time.textContent = times[12].replace('23:29', '23:30');
    if (reason === 'symbol') time.textContent = times[12].replace('\u4ea5', '\u5b50');
    if (reason === 'gender') required(form.querySelector('.gender li')).remove();
    if (reason === 'selected') required(time.parentElement).setAttribute('aria-selected', 'true');
    if (reason === 'open')
      required(form.querySelector('.time ._trigger')).setAttribute('aria-expanded', 'true');
    if (reason === 'target')
      required(form.querySelector('.gender li a')).setAttribute('target', '_blank');
    if (reason === 'remember') required(form.querySelector('input')).checked = true;
    expect(await fill(undefined, { gender: 'male', slot: 0 })).toBe('changed');
    expect(clicks).toEqual([]);
  },
);

it.each(['caption', 'selected', 'replaced', 'remember'])(
  'stops before selecting a time when a gender edit cannot be confirmed (%s)',
  async (reason) => {
    const { form, fill, clicks } = fixture();
    form.addEventListener('click', () => {
      if (clicks.at(-1) !== '\ub0a8\uc131') return;
      if (reason === 'caption')
        required(form.querySelector('.gender ._label')).textContent = 'Unknown';
      if (reason === 'selected')
        required(form.querySelector('.gender li')).setAttribute('aria-selected', 'false');
      if (reason === 'replaced') {
        const panel = required(form.querySelector('.time'));
        panel.replaceWith(panel.cloneNode(true));
      }
      if (reason === 'remember') required(form.querySelector('input')).checked = true;
    });
    expect(await fill(undefined, { gender: 'male', slot: 0 })).toBe('unconfirmed');
    expect(clicks.at(-1)).toBe('\ub0a8\uc131');
  },
);

it.each([-1, 12, 1.5, Number.NaN])('does not dispatch out-of-range slot %s', async (slot) => {
  const { fill, clicks } = fixture();
  expect(await fill(undefined, { gender: 'male', slot })).toBe('manual');
  expect(clicks).toEqual([]);
});

it('leaves the date private until the dropdown and its late caption agree', async () => {
  const { trigger, lists, display, fill, clicks } = fixture();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(Date.UTC(2004, 11, 31));
    trigger.textContent = '\uc0dd\ub144\uc6d4\uc77c';
    for (const list of lists) list.replaceChildren();
    const work = fill();
    await vi.advanceTimersByTimeAsync(0);
    display();
    trigger.textContent = '\uc0dd\ub144\uc6d4\uc77c';
    await vi.advanceTimersByTimeAsync(0);
    expect(clicks).toEqual([]);
    display();
    await vi.advanceTimersByTimeAsync(0);
    expect(await work).toBe('filled');
    expect(clicks).toEqual(['toggle', '2000', '2', 'toggle']);
  } finally {
    vi.useRealTimers();
  }
});

it('selects a leap day with shorter lists and closes only the picker, never following a link', async () => {
  const { choice, fill, clicks, trigger } = fixture();
  expect(await fill()).toBe('filled');
  expect(choice).toEqual([2000, 2, 29]);
  expect(clicks).toEqual(['toggle', '2000', '2', 'toggle']);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
});

it.each([
  'profile',
  'remember',
  'tab',
  'target',
  'section',
  'open',
  'list',
  'day',
  'label',
  'fragment',
  'previous',
])('leaves a changed form for the person (%s)', async (reason) => {
  const { form, trigger, lists, hook, clicks, fill, choice, display } = fixture();
  hook.before = () => {
    if (reason === 'profile') required(form.querySelector('._label')).textContent = 'Prior choice';
    if (reason === 'remember') required(form.querySelector('input')).checked = true;
    if (reason === 'tab') required(form.querySelector('span')).textContent = 'Another tab';
    if (reason === 'target') trigger.replaceWith(trigger.cloneNode(true));
    if (reason === 'section') form.insertAdjacentHTML('afterend', form.outerHTML);
    if (reason === 'open') trigger.setAttribute('aria-expanded', 'true');
    if (reason === 'list') required(lists[1].firstElementChild).remove();
    if (reason === 'day') required(lists[2].firstElementChild).remove();
    if (reason === 'previous') {
      choice[0] = 2001;
      display();
    }
    if (reason === 'label') trigger.textContent = 'Another field';
    if (reason === 'fragment') jsdom.reconfigure({ url: readingURL().href + '#other' });
  };
  expect(await fill()).toBe('changed');
  expect(clicks).toEqual([]);
});

it('does not keep clicking after a selection failed', async () => {
  const { fill, hook, clicks } = fixture();
  hook.ignore = true;
  expect(await fill()).toBe('unconfirmed');
  expect(clicks).toEqual(['toggle', '2000']);
});

it('verifies an explicit day change and accepts an empty trailing hash after the toggle', async () => {
  const { form, fill, clicks, choice } = fixture();
  form.addEventListener('click', () => jsdom.reconfigure({ url: readingURL().href + '#' }));
  expect(await fill('2001-02-03')).toBe('filled');
  expect(choice).toEqual([2001, 2, 3]);
  expect(clicks).toEqual(['toggle', '2001', '2', '3', 'toggle']);
});

it('waits for the initial picker without selecting or navigating on an incomplete document', async () => {
  const { fill, lists, hook, clicks } = fixture();
  const pending = required(lists[2].querySelector('[aria-selected="true"]'));
  pending.removeAttribute('aria-selected');
  hook.waiting = () => {
    expect(clicks).toEqual([]);
    pending.setAttribute('aria-selected', 'true');
  };
  expect(await fill()).toBe('filled');
});

it('does not interact with a disguised navigation target or a choice outside the year range', async () => {
  const { fill, trigger, clicks } = fixture();
  expect(await fill('1939-01-01')).toBe('changed');
  trigger.setAttribute('target', '_blank');
  expect(await fill()).toBe('changed');
  expect(clicks).toEqual([]);
});

it('accepts a default picker one day across a time-zone boundary', async () => {
  const { fill } = fixture();
  vi.spyOn(jsdom.window.Date, 'now').mockReturnValue(Date.UTC(2005, 0, 1));
  expect(await fill()).toBe('filled');
});

it('waits through an empty initial form without dispatching a date to an uninitialized page', async () => {
  vi.useFakeTimers();
  try {
    const { trigger, lists, display, fill, clicks } = fixture();
    trigger.textContent = '\uc0dd\ub144\uc6d4\uc77c';
    for (const list of lists) list.replaceChildren();
    const result = fill();
    await vi.advanceTimersByTimeAsync(4200);
    expect(clicks).toEqual([]);
    display();
    await vi.advanceTimersByTimeAsync(0);
    expect(await result).toBe('filled');
    expect(clicks).toEqual(['toggle', '2000', '2', 'toggle']);
  } finally {
    vi.useRealTimers();
  }
});
