// @ts-check
/**
 * The chat page. It talks only to this site's own `/api/*` routes and never sees the platform key.
 *
 * Each message is one agent run on the platform; the next message continues the last answered run, so
 * the agent remembers the conversation. The page picks each run's id before sending, so a retried send
 * is the same run, and keeps it until the run ends, so a reload picks the run up where it was.
 */

/** @typedef {{ type: 'message', text: string } | { type: 'tool_call', id: string, name: string, arguments: Record<string, unknown>, server?: string } | { type: 'tool_result', id: string, name: string, output: string, isError?: boolean, server?: string }} Step */
/** @typedef {'queued' | 'running' | 'requires_action' | 'succeeded' | 'failed' | 'cancelled'} RunStatus */
/** @typedef {{ actionId: string, expiresAt: string, calls: { id: string, summary: string }[] }} Approval */
/** @typedef {{ id: string, status: RunStatus, createdAt: string, finishedAt?: string, output?: string, tokens?: number, steps: Step[], approval?: Approval, error?: { code: string, message: string } }} Run */
/** @typedef {{ id: string, question: string, output?: string, steps?: Step[], tokens?: number, seconds?: number, error?: string }} Turn */
/** @typedef {{ lastRunId?: string, turns: Turn[] }} Conversation */
/** @typedef {{ id: string, question: string, previousRunId?: string, sentAt: number }} Pending */

const LOCALE = 'en-US';
const STORE = { conversation: 'support.conversation', pending: 'support.pending' };
const MAX_TURNS = 40;
/** How long one read waits on the platform; short enough to show each step as it happens. */
const POLL_WAIT_SECONDS = 4;
/** A run still unsettled after this long is reported instead of waited on forever. */
const GIVE_UP_MS = 240_000;
const RESUME_WITHIN_MS = 15 * 60_000;

/**
 * @template {HTMLElement} T
 * @param {string} id
 * @returns {T}
 */
function $(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return /** @type {T} */ (node);
}

const ui = {
  notice: $('notice'),
  messages: $('messages'),
  empty: $('empty'),
  suggestions: $('suggestions'),
  form: /** @type {HTMLFormElement} */ ($('composer')),
  text: /** @type {HTMLTextAreaElement} */ ($('message')),
  send: /** @type {HTMLButtonElement} */ ($('send')),
  count: $('count'),
  newChat: /** @type {HTMLButtonElement} */ ($('new-chat')),
  samples: $('samples'),
  quota: $('quota'),
  quotaText: $('quota-text'),
  quotaMeter: $('quota-meter'),
  quotaFill: $('quota-fill'),
};

/** @type {{ maxChars: number, busy: boolean, conversation: Conversation, active: AbortController | null }} */
const state = {
  maxChars: 2000,
  busy: false,
  conversation: load(STORE.conversation, { turns: [] }),
  active: null,
};

/* ---------- Requests ---------- */

class ApiError extends Error {
  /**
   * @param {string} code
   * @param {number} status
   * @param {string} message
   */
  constructor(code, status, message) {
    super(message);
    this.code = code;
    this.status = status;
  }
  /** Worth repeating unchanged: the network, or the site's server failing to reach the platform. */
  get transient() {
    return this.code === 'network' || (this.status >= 500 && this.code !== 'paused');
  }
}

/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown, signal?: AbortSignal }} [init]
 */
async function api(path, init = {}) {
  let response;
  try {
    response = await fetch(path, {
      method: init.method ?? 'GET',
      headers: init.body === undefined ? {} : { 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError('network', 0, 'Your connection dropped. Check it and try again.');
  }
  const body = await response.json().catch(() => undefined);
  if (!response.ok) {
    throw new ApiError(
      body?.error?.code ?? 'upstream',
      response.status,
      body?.error?.message ?? 'Something went wrong. Try again.',
    );
  }
  return body;
}

/**
 * Repeats a request on a dropped connection or a server error, with growing waits.
 * @template T
 * @param {() => Promise<T>} attempt
 * @param {AbortSignal} signal
 * @param {number} tries
 * @returns {Promise<T>}
 */
async function retrying(attempt, signal, tries) {
  for (let n = 0; ; n += 1) {
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof ApiError) || !error.transient || n >= tries) throw error;
      await sleep(Math.min(800 * 2 ** n, 8000), signal);
    }
  }
}

/**
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const id = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(id);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

/* ---------- Storage ---------- */

/**
 * @template T
 * @param {string} key
 * @param {T} fallback
 * @returns {T}
 */
function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 */
function save(key, value) {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private browsing or a full store: the page still works, it only forgets.
  }
}

function saveConversation() {
  state.conversation.turns = state.conversation.turns.slice(-MAX_TURNS);
  save(STORE.conversation, state.conversation);
}

/* ---------- Rendering ---------- */

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {string} [className]
 * @param {(Node | string | null | undefined | false)[]} children
 * @returns {HTMLElementTagNameMap[K]}
 */
function h(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) if (child) node.append(child);
  return node;
}

/**
 * A small, safe reading of the agent's Markdown: paragraphs, bullet and numbered lists, **bold** and
 * `code`. Everything reaches the page as text nodes.
 * @param {string} text
 */
function markdown(text) {
  const out = document.createDocumentFragment();
  const bullet = /^\s*([-*•]|\d+\.)\s+/;
  for (const block of text.trim().split(/\n{2,}/)) {
    /** @type {HTMLElement | null} */
    let paragraph = null;
    /** @type {HTMLElement | null} */
    let list = null;
    for (const line of block.split('\n')) {
      if (bullet.test(line)) {
        paragraph = null;
        if (!list) {
          list = h(/^\s*\d+\./.test(line) ? 'ol' : 'ul');
          out.append(list);
        }
        list.append(h('li', '', inline(line.replace(bullet, ''))));
      } else if (line.trim() !== '') {
        list = null;
        if (paragraph) paragraph.append(h('br'));
        else {
          paragraph = h('p');
          out.append(paragraph);
        }
        paragraph.append(inline(line));
      }
    }
  }
  return out;
}

/** @param {string} text */
function inline(text) {
  const out = document.createDocumentFragment();
  for (const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`)/)) {
    if (/^\*\*[^*]+\*\*$/.test(part)) out.append(h('strong', '', part.slice(2, -2)));
    else if (/^`[^`]+`$/.test(part)) out.append(h('code', '', part.slice(1, -1)));
    else if (part) out.append(part);
  }
  return out;
}

const ICONS = {
  live: 'M12 6v6l4 2',
  done: 'M5 12l5 5 9-10',
  failed: 'M7 7l10 10M17 7L7 17',
  note: 'M5 12h14',
};

/** @param {keyof typeof ICONS} kind */
function dot(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[kind]);
  svg.append(path);
  return h('span', 'dot', svg);
}

/**
 * What a tool call is doing, in a customer's words.
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
function describeCall(name, args) {
  const value = (/** @type {string} */ key) => (args[key] === undefined ? '' : String(args[key]));
  // An MCP tool reaches the agent as `<server>__<tool>`.
  switch (toolName(name)) {
    case 'search_products': {
      const terms = [value('color'), value('query')].filter(Boolean).join(' ');
      const price = value('maxPrice') ? ` under $${value('maxPrice')}` : '';
      return { label: 'Searching the catalog', detail: `${terms || 'everything'}${price}` };
    }
    case 'get_product':
      return { label: 'Checking a product', detail: value('sku') };
    case 'lookup_order':
      return { label: `Looking up order ${value('orderNumber')}`, detail: '' };
    case 'get_policy':
      return { label: `Reading the ${value('topic')} policy`, detail: '' };
    case 'start_return':
      return { label: 'Starting a return', detail: `${value('quantity')} × ${value('sku')}` };
    default:
      return { label: name, detail: '' };
  }
}

/**
 * What a tool returned, in a few words.
 * @param {string} fullName
 * @param {string} output
 */
function describeResult(fullName, output) {
  const name = toolName(fullName);
  let value;
  try {
    value = JSON.parse(output);
  } catch {
    return output.slice(0, 120);
  }
  if (name === 'search_products' && Array.isArray(value?.products)) {
    const n = value.products.length;
    return n === 0 ? 'nothing matched' : `${n} product${n === 1 ? '' : 's'} found`;
  }
  if (name === 'get_product' && value?.name)
    return value.inStock
      ? `${value.stock} in stock`
      : `sold out${value.restock ? `, back ${value.restock}` : ''}`;
  if (name === 'lookup_order' && value?.status) return `${value.status}`;
  if (name === 'start_return' && value?.returnId)
    return `${value.returnId}, $${value.refund} refund`;
  if (name === 'get_policy') return 'read';
  return '';
}

/** @param {string} name */
function toolName(name) {
  return name.replace(/^[a-z][a-z0-9-]*__/, '');
}

/**
 * The agent's work as a list: each tool call with its outcome, and what it said along the way.
 * @param {Step[]} steps
 * @param {string | undefined} finalText
 */
function trace(steps, finalText) {
  const list = h('ol', 'trace');
  /** @type {Map<string, HTMLLIElement>} */
  const calls = new Map();
  for (const step of steps) {
    if (step.type === 'tool_call') {
      const { label, detail } = describeCall(step.name, step.arguments);
      const item = h(
        'li',
        'live',
        dot('live'),
        h(
          'span',
          '',
          h('span', 'label', label),
          h('span', 'via', step.server ? `MCP · ${step.server}` : 'shop server'),
          detail ? h('span', 'detail', ` · ${detail}`) : null,
        ),
      );
      calls.set(step.id, item);
      list.append(item);
    } else if (step.type === 'tool_result') {
      const item = calls.get(step.id);
      if (!item) continue;
      item.className = step.isError ? 'failed' : 'done';
      item.firstChild?.replaceWith(dot(step.isError ? 'failed' : 'done'));
      const said = step.isError
        ? step.output.replace(/^Error:\s*/, '')
        : describeResult(step.name, step.output);
      if (said)
        /** @type {HTMLElement | null} */ (item.lastElementChild)?.append(
          h('span', 'detail', ` → ${said}`),
        );
    } else if (step.type === 'message' && step.text !== finalText) {
      list.append(h('li', 'note', dot('note'), h('span', 'detail', step.text)));
    }
  }
  return list.children.length > 0 ? list : null;
}

/** @param {Step[]} steps */
function raw(steps) {
  if (steps.length === 0) return null;
  return h(
    'details',
    'raw',
    h('summary', '', 'Agent trace'),
    h('pre', '', JSON.stringify(steps, null, 2)),
  );
}

/** @param {string} question */
function userMessage(question) {
  return h('li', 'message you', h('div', 'bubble', question));
}

/** @param {Turn} turn */
function agentMessage(turn) {
  const item = h('li', 'message agent');
  fillAgent(item, turn.steps ?? [], turn.output, turn.error, turn);
  return item;
}

/**
 * @param {HTMLElement} item
 * @param {Step[]} steps
 * @param {string | undefined} output
 * @param {string | undefined} error
 * @param {{ tokens?: number, seconds?: number }} [meta]
 */
function fillAgent(item, steps, output, error, meta) {
  /** @type {(HTMLElement | null)[]} */
  const parts = [trace(steps, output)];
  if (output !== undefined) parts.push(h('div', 'bubble', markdown(output)));
  if (error !== undefined) parts.push(h('div', 'bubble error', error));
  if (meta && (meta.tokens !== undefined || meta.seconds !== undefined)) {
    parts.push(
      h(
        'span',
        'meta',
        [
          meta.tokens !== undefined ? `${meta.tokens.toLocaleString(LOCALE)} tokens` : '',
          meta.seconds !== undefined ? `${meta.seconds.toFixed(1)} s` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    );
  }
  parts.push(raw(steps));
  item.replaceChildren(...parts.filter((part) => part !== null));
}

function renderConversation() {
  ui.messages.replaceChildren(
    ...state.conversation.turns.flatMap((turn) => [userMessage(turn.question), agentMessage(turn)]),
  );
  refresh();
}

function refresh() {
  const length = ui.text.value.length;
  const over = length > state.maxChars;
  ui.count.textContent =
    length > state.maxChars * 0.8
      ? `${length.toLocaleString(LOCALE)} / ${state.maxChars.toLocaleString(LOCALE)}`
      : '';
  ui.count.classList.toggle('over', over);
  ui.send.disabled = state.busy || ui.text.value.trim() === '' || over;
  ui.empty.hidden = state.conversation.turns.length > 0 || state.busy;
  ui.newChat.hidden = state.conversation.turns.length === 0 || state.busy;
}

function scrollToEnd() {
  ui.messages.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'end' });
}

/* ---------- Running a turn ---------- */

/**
 * Sends one message and follows its run to the end: steps as they happen, an approval when the agent
 * wants to change something, and the answer.
 * @param {Pending} pending
 * @param {{ resume?: boolean }} [options]
 */
async function run(pending, options = {}) {
  const controller = new AbortController();
  state.active = controller;
  state.busy = true;
  save(STORE.pending, pending);
  refresh();
  if (!options.resume) ui.messages.append(userMessage(pending.question));
  const item = h('li', 'message agent', h('div', 'thinking', h('span'), h('span'), h('span')));
  ui.messages.append(item);
  scrollToEnd();
  /** @type {Turn} */
  const turn = { id: pending.id, question: pending.question };
  try {
    let current = options.resume
      ? await observe(pending.id, controller.signal, 0).catch((error) => {
          if (error instanceof ApiError && error.code === 'not_found')
            return submit(pending, controller.signal);
          throw error;
        })
      : await submit(pending, controller.signal);
    for (;;) {
      show(item, current);
      if (
        current.status === 'succeeded' ||
        current.status === 'failed' ||
        current.status === 'cancelled'
      )
        break;
      if (Date.now() - pending.sentAt > GIVE_UP_MS)
        throw new ApiError(
          'slow',
          0,
          'This is taking much longer than usual. Try again in a moment.',
        );
      if (current.approval) {
        current = await approve(item, pending.id, current.approval, controller.signal);
        continue;
      }
      current = await observe(pending.id, controller.signal);
    }
    turn.steps = current.steps;
    if (current.status === 'succeeded') {
      turn.output = current.output ?? '';
      turn.tokens = current.tokens;
      turn.seconds = secondsSince(pending.sentAt, current.finishedAt);
      state.conversation.lastRunId = current.id;
    } else {
      turn.error =
        current.status === 'cancelled'
          ? 'Stopped.'
          : (current.error?.message ?? 'The assistant could not finish this one.');
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    turn.error = error instanceof ApiError ? error.message : 'Something went wrong. Try again.';
    if (error instanceof ApiError && error.code === 'conflict' && pending.previousRunId) {
      // The conversation it continues cannot be continued; the next message starts a new one.
      state.conversation.lastRunId = undefined;
    }
  } finally {
    if (state.active === controller) {
      state.active = null;
      state.busy = false;
    }
  }
  save(STORE.pending, undefined);
  state.conversation.turns.push(turn);
  saveConversation();
  fillAgent(item, turn.steps ?? [], turn.output, turn.error, turn);
  if (turn.error) item.append(retryButton(pending));
  refresh();
  scrollToEnd();
  void refreshQuota();
  if (!matchMedia('(pointer: coarse)').matches) ui.text.focus();
}

/**
 * @param {Pending} pending
 * @param {AbortSignal} signal
 * @returns {Promise<Run>}
 */
function submit(pending, signal) {
  const body = {
    id: pending.id,
    message: pending.question,
    ...(pending.previousRunId ? { previousRunId: pending.previousRunId } : {}),
  };
  return retrying(() => api('/api/chat', { method: 'POST', body, signal }), signal, 3);
}

/**
 * @param {string} id
 * @param {AbortSignal} signal
 * @param {number} [wait]
 * @returns {Promise<Run>}
 */
function observe(id, signal, wait = POLL_WAIT_SECONDS) {
  return retrying(
    () => api(`/api/runs/${encodeURIComponent(id)}?wait=${wait}`, { signal }),
    signal,
    5,
  );
}

/**
 * @param {HTMLElement} item
 * @param {Run} current
 */
function show(item, current) {
  /** @type {(HTMLElement | null)[]} */
  const parts = [trace(current.steps, undefined)];
  if (
    current.status === 'queued' ||
    current.status === 'running' ||
    (current.status === 'requires_action' && !current.approval)
  ) {
    parts.push(h('div', 'thinking', h('span'), h('span'), h('span')));
  }
  item.replaceChildren(...parts.filter((part) => part !== null));
  scrollToEnd();
}

/**
 * Asks the customer to approve what the agent wants to change, and sends the decision.
 * @param {HTMLElement} item
 * @param {string} id
 * @param {Approval} approval
 * @param {AbortSignal} signal
 * @returns {Promise<Run>}
 */
function approve(item, id, approval, signal) {
  const yes = h('button', 'primary', 'Approve');
  const no = h('button', 'ghost', 'Decline');
  yes.type = 'button';
  no.type = 'button';
  const status = h('span', 'muted small');
  const card = h(
    'div',
    'approval',
    h('h3', '', 'The assistant wants to make a change'),
    h('ul', '', ...approval.calls.map((call) => h('li', '', call.summary))),
    h('div', 'row', yes, no, status),
  );
  item.append(card);
  scrollToEnd();
  yes.focus();
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    /** @param {boolean} decision */
    const decide = async (decision) => {
      yes.disabled = true;
      no.disabled = true;
      status.textContent = decision ? 'Approving…' : 'Declining…';
      try {
        resolve(
          await retrying(
            () =>
              api(`/api/runs/${encodeURIComponent(id)}/approve`, {
                method: 'POST',
                body: { actionId: approval.actionId, approve: decision },
                signal,
              }),
            signal,
            2,
          ),
        );
      } catch (error) {
        if (error instanceof ApiError && error.code === 'conflict') {
          // Decided elsewhere (another tab) or expired: carry on from wherever the run is now.
          resolve(await observe(id, signal, 0));
          return;
        }
        status.textContent = error instanceof ApiError ? error.message : 'That did not go through.';
        yes.disabled = false;
        no.disabled = false;
      }
    };
    yes.addEventListener('click', () => void decide(true));
    no.addEventListener('click', () => void decide(false));
  });
}

/** @param {Pending} pending */
function retryButton(pending) {
  const button = h('button', 'ghost', 'Try again');
  button.type = 'button';
  button.addEventListener('click', () => {
    if (state.busy) return;
    button.remove();
    // A retry is a new run: the failed one is settled and its id cannot be used again.
    void run({
      ...pending,
      id: crypto.randomUUID(),
      previousRunId: state.conversation.lastRunId,
      sentAt: Date.now(),
    });
  });
  return button;
}

/**
 * @param {number} sentAt
 * @param {string | undefined} finishedAt
 */
function secondsSince(sentAt, finishedAt) {
  const end = finishedAt ? Math.min(Date.parse(finishedAt), Date.now()) : Date.now();
  return Math.max(0, (end - sentAt) / 1000);
}

/** @param {string} text */
function sendText(text) {
  const question = text.trim();
  if (!question || state.busy || question.length > state.maxChars) return;
  ui.text.value = '';
  autosize();
  void run({
    id: crypto.randomUUID(),
    question,
    ...(state.conversation.lastRunId ? { previousRunId: state.conversation.lastRunId } : {}),
    sentAt: Date.now(),
  });
}

/* ---------- Quota ---------- */

async function refreshQuota() {
  try {
    /** @type {{ used: number, limit: number }} */
    const usage = await api('/api/usage');
    const share = usage.limit > 0 ? Math.min(1, usage.used / usage.limit) : 1;
    ui.quotaText.textContent = `${usage.used.toLocaleString(LOCALE)} of ${usage.limit.toLocaleString(LOCALE)} tokens`;
    ui.quotaFill.style.width = `${(share * 100).toFixed(1)}%`;
    ui.quotaMeter.setAttribute('aria-valuemax', String(usage.limit));
    ui.quotaMeter.setAttribute('aria-valuenow', String(Math.min(usage.used, usage.limit)));
    ui.quotaMeter.classList.toggle('high', share >= 0.75 && share < 1);
    ui.quotaMeter.classList.toggle('full', share >= 1);
    ui.quota.hidden = false;
  } catch {
    ui.quota.hidden = true;
  }
}

/* ---------- Wiring ---------- */

function autosize() {
  ui.text.style.height = 'auto';
  ui.text.style.height = `${Math.min(ui.text.scrollHeight, 200)}px`;
}

ui.form.addEventListener('submit', (event) => {
  event.preventDefault();
  sendText(ui.text.value);
});
ui.text.addEventListener('input', () => {
  autosize();
  refresh();
});
ui.text.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendText(ui.text.value);
  }
});
ui.newChat.addEventListener('click', () => {
  if (state.busy) return;
  state.conversation = { turns: [] };
  saveConversation();
  renderConversation();
  ui.text.focus();
});

async function start() {
  renderConversation();
  try {
    /** @type {{ samples: { orderNumber: string, email: string, status: string }[], suggestions: string[], maxChars: number }} */
    const config = await api('/api/config');
    state.maxChars = config.maxChars;
    ui.suggestions.replaceChildren(
      ...config.suggestions.map((text) => {
        const button = h('button', 'suggestion', text);
        button.type = 'button';
        button.addEventListener('click', () => sendText(text));
        return button;
      }),
    );
    ui.samples.replaceChildren(
      ...config.samples.map((sample) => {
        const button = h(
          'button',
          '',
          h('span', 'number', `#${sample.orderNumber}`),
          h('span', 'email', sample.email),
          h('span', 'status', sample.status),
        );
        button.type = 'button';
        button.title = 'Put this order in your message';
        button.addEventListener('click', () => {
          ui.text.value = `${ui.text.value.trim() ? `${ui.text.value.trim()} ` : ''}Order ${sample.orderNumber}, ${sample.email}: `;
          autosize();
          refresh();
          ui.text.focus();
          ui.text.setSelectionRange(ui.text.value.length, ui.text.value.length);
        });
        return h('li', '', button);
      }),
    );
  } catch {
    ui.notice.textContent = 'The support page could not load. Reload to try again.';
    ui.notice.hidden = false;
    return;
  }
  ui.text.disabled = false;
  refresh();
  void refreshQuota();

  const pending = /** @type {Pending | null} */ (load(STORE.pending, null));
  if (pending && Date.now() - pending.sentAt < RESUME_WITHIN_MS) {
    ui.messages.append(userMessage(pending.question));
    void run(pending, { resume: true });
  } else if (pending) {
    save(STORE.pending, undefined);
  }
}

void start();
