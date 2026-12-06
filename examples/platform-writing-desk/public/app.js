// @ts-check
/**
 * The page. It talks only to this site's own `/api/*` routes and never sees the platform key.
 *
 * A run's id is chosen here, before the first request, so every retry of a submit is the same run on the
 * platform and is charged once; the id is kept in this browser until the run settles, so a reload picks
 * the run up where it was.
 */

/** @typedef {{ id: string, label: string }} Choice */
/** @typedef {{ id: string, label: string, action: string, description: string, option?: { label: string, choices: Choice[] } }} Task */
/** @typedef {'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'} RunStatus */
/** @typedef {{ id: string, status: RunStatus, createdAt: string, startedAt?: string, finishedAt?: string, output?: string, tokens?: number, error?: { code: string, message: string } }} Run */
/** @typedef {{ id: string, task: string, option?: string, text: string, sentAt: number }} Pending */
/** @typedef {{ id: string, task: string, option?: string, text: string, output: string, tokens?: number, seconds: number, at: number }} Entry */
/** @typedef {{ task?: string, options: Record<string, string> }} Choices */

/** The page is written in English; numbers and times read the same way. */
const LOCALE = 'en-US';
const STORE = { pending: 'desk.pending', history: 'desk.history', choice: 'desk.choice' };
const HISTORY_SIZE = 12;
/** How long one read waits on the platform; short enough to show each step as it happens. */
const POLL_WAIT_SECONDS = 4;
/** After this long in the queue the executor is probably starting up; say so instead of looking stuck. */
const COLD_AFTER_MS = 4_000;
/** A run still unsettled after this long is reported instead of waited on forever. */
const GIVE_UP_MS = 180_000;
/** A pending run older than this is not resumed on reload. */
const RESUME_WITHIN_MS = 10 * 60_000;

const SAMPLES = /** @type {Record<string, string>} */ ({
  polish:
    'Hi team, i wanted to let you know that the launch have been moved to next thursday because we are still waiting the final review from legal. Sorry for the short notice, and thank for your patience.',
  summarize:
    'Our pilot ran for six weeks across three stores. Average checkout time fell from 4 minutes 10 seconds to 2 minutes 45 seconds, mostly because self-scan lanes absorbed small baskets. Staff reported fewer queues at peak hours but more requests for help with produce weighing. Two of the three stores want to keep the lanes; the third, which serves mostly older customers, saw little uptake. Hardware cost was within budget, but the vendor’s support response averaged two days, which managers called too slow. We recommend extending to five more stores with a support agreement that guarantees same-day response.',
  translate:
    'Thanks again for hosting us last week. The tour of the workshop was the highlight of our trip, and the team is still talking about it. Let us know when you are next in town so we can return the favor.',
  tone: 'We need the report by Friday. It was late last time and that caused problems for everyone. Please make sure it does not happen again.',
  reply:
    'Hello! I came across your talk on accessible design systems and loved it. Would you be open to speaking at our meetup in March? It is a small community event, about 80 people, and we can cover travel. Let me know what dates might work.',
});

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
  form: /** @type {HTMLFormElement} */ ($('compose')),
  tasks: /** @type {HTMLFieldSetElement} */ ($('tasks')),
  taskList: $('task-list'),
  option: $('option'),
  optionLabel: $('option-label'),
  optionSelect: /** @type {HTMLSelectElement} */ ($('option-select')),
  text: /** @type {HTMLTextAreaElement} */ ($('text')),
  count: $('count'),
  sample: /** @type {HTMLButtonElement} */ ($('sample')),
  clear: /** @type {HTMLButtonElement} */ ($('clear')),
  submit: /** @type {HTMLButtonElement} */ ($('submit')),
  shortcut: $('shortcut'),
  idle: $('idle'),
  idleText: $('idle-text'),
  working: $('working'),
  workingText: $('working-text'),
  elapsed: $('elapsed'),
  cold: $('cold'),
  cancel: /** @type {HTMLButtonElement} */ ($('cancel')),
  outputBox: $('output-box'),
  output: $('output'),
  meta: $('meta'),
  actions: $('result-actions'),
  copy: /** @type {HTMLButtonElement} */ ($('copy')),
  reuse: /** @type {HTMLButtonElement} */ ($('reuse')),
  failure: $('failure'),
  failureText: $('failure-text'),
  retry: /** @type {HTMLButtonElement} */ ($('retry')),
  status: $('status'),
  history: $('history'),
  historyList: $('history-list'),
  forget: /** @type {HTMLButtonElement} */ ($('forget')),
  quota: $('quota'),
  quotaText: $('quota-text'),
  quotaMeter: $('quota-meter'),
  quotaFill: $('quota-fill'),
};

/**
 * `cancelling` holds new runs back until the platform has answered a cancel, so its late reply cannot be
 * drawn over a run started after it.
 * @type {{ tasks: Task[], maxChars: number, active: AbortController | null, cancelling: boolean, last: Pending | null, timer: number }}
 */
const state = { tasks: [], maxChars: 5000, active: null, cancelling: false, last: null, timer: 0 };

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

/* ---------- Form ---------- */

function currentTask() {
  const checked = /** @type {HTMLInputElement | null} */ (
    ui.taskList.querySelector('input:checked')
  );
  return state.tasks.find((task) => task.id === checked?.value) ?? state.tasks[0];
}

/** @param {Task[]} tasks */
function renderTasks(tasks) {
  const remembered = load(STORE.choice, /** @type {Choices} */ ({ options: {} }));
  const selected = tasks.some((task) => task.id === remembered.task)
    ? remembered.task
    : tasks[0]?.id;
  const nodes = tasks.map((task) => {
    const label = document.createElement('label');
    label.className = 'task';
    label.title = task.description;
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'task';
    input.value = task.id;
    input.checked = task.id === selected;
    const span = document.createElement('span');
    span.textContent = task.label;
    label.append(input, span);
    return label;
  });
  const hint = document.createElement('p');
  hint.className = 'task-hint';
  hint.id = 'task-hint';
  ui.taskList.replaceChildren(...nodes);
  ui.taskList.after(hint);
  ui.tasks.disabled = false;
  applyTask();
}

/**
 * Shows the chosen task's option and wording. Each task remembers its own option; with none chosen yet, a
 * translation defaults to the visitor's browser language when it is offered.
 * @param {string} [option] the option to select, when it comes from a past run or the select itself
 */
function applyTask(option) {
  const task = currentTask();
  if (!task) return;
  const hint = document.getElementById('task-hint');
  if (hint) hint.textContent = task.description;
  ui.submit.textContent = task.action;
  if (task.option) {
    ui.optionLabel.textContent = task.option.label;
    const remembered = load(STORE.choice, /** @type {Choices} */ ({ options: {} }));
    const keep = option ?? remembered.options?.[task.id] ?? navigator.language.slice(0, 2);
    ui.optionSelect.replaceChildren(
      ...task.option.choices.map((choice) => new Option(choice.label, choice.id)),
    );
    ui.optionSelect.value = task.option.choices.some((choice) => choice.id === keep)
      ? keep
      : (task.option.choices[0]?.id ?? '');
    ui.option.hidden = false;
  } else {
    ui.option.hidden = true;
  }
  /** @type {Choices} */
  const choices = load(STORE.choice, { options: {} });
  save(STORE.choice, {
    task: task.id,
    options: { ...choices.options, ...(task.option ? { [task.id]: ui.optionSelect.value } : {}) },
  });
}

/** A run is in flight or a cancel is still being answered: every way to start or change a run waits. */
function isBusy() {
  return state.active !== null || state.cancelling;
}

function refreshForm() {
  const length = ui.text.value.length;
  const over = length > state.maxChars;
  ui.count.textContent = `${length.toLocaleString(LOCALE)} / ${state.maxChars.toLocaleString(LOCALE)}`;
  ui.count.classList.toggle('over', over);
  ui.clear.hidden = length === 0;
  const busy = isBusy();
  ui.submit.disabled = busy || state.tasks.length === 0 || ui.text.value.trim() === '' || over;
  ui.text.readOnly = busy;
}

/* ---------- Result panel ---------- */

/** @param {'idle' | 'working' | 'output' | 'failure'} view */
function show(view) {
  if (view !== 'idle') ui.idleText.textContent = 'Your result appears here.';
  ui.idle.hidden = view !== 'idle';
  ui.working.hidden = view !== 'working';
  ui.outputBox.hidden = view !== 'output';
  ui.actions.hidden = view !== 'output';
  ui.failure.hidden = view !== 'failure';
}

/** @param {string} message */
function announce(message) {
  ui.status.textContent = message;
}

/** @param {'sent' | 'queued' | 'running' | 'done'} step */
function markStep(step) {
  const order = ['sent', 'queued', 'running', 'done'];
  const at = order.indexOf(step);
  for (const item of ui.working.querySelectorAll('[data-step]')) {
    const index = order.indexOf(/** @type {HTMLElement} */ (item).dataset.step ?? '');
    item.classList.toggle('done', index < at);
    item.classList.toggle('current', index === at);
  }
  ui.workingText.textContent = {
    sent: 'Sending…',
    queued: 'Waiting for a writer…',
    running: 'Writing…',
    done: 'Done',
  }[step];
}

/** @param {number} sentAt */
function startClock(sentAt) {
  stopClock();
  const tick = () => {
    const ms = Date.now() - sentAt;
    ui.elapsed.textContent = `${(ms / 1000).toFixed(1)} s`;
  };
  tick();
  state.timer = window.setInterval(tick, 100);
}
function stopClock() {
  window.clearInterval(state.timer);
}

function showCancelled() {
  show('idle');
  ui.idleText.textContent = 'Cancelled. Change the text or the task and run it again.';
  announce('Cancelled.');
}

/** @param {string} message */
function showFailure(message) {
  ui.failureText.textContent = message;
  show('failure');
  announce(message);
}

/**
 * @param {Pending} pending
 * @param {Run} run
 */
function showResult(pending, run) {
  const output = run.output ?? '';
  const seconds = secondsOf(pending, run);
  ui.output.textContent = output;
  const task = state.tasks.find((candidate) => candidate.id === pending.task);
  const parts = [
    task?.label,
    run.tokens !== undefined ? `${run.tokens.toLocaleString(LOCALE)} tokens` : undefined,
    `${seconds.toFixed(1)} s`,
  ].filter(Boolean);
  ui.meta.textContent = parts.join(' · ');
  show('output');
  announce('The result is ready.');
  remember({
    id: pending.id,
    task: pending.task,
    option: pending.option,
    text: pending.text,
    output,
    tokens: run.tokens,
    seconds,
    at: Date.now(),
  });
}

/**
 * Time from the visitor pressing the button to the platform settling the run, as the visitor felt it.
 * @param {Pending} pending
 * @param {Run} run
 */
function secondsOf(pending, run) {
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  return Math.max(0, (Math.min(end, Date.now()) - pending.sentAt) / 1000);
}

/* ---------- Running ---------- */

/**
 * @param {Pending} pending
 * @param {{ resume?: boolean }} [options] a resumed run is read first and submitted only if it never landed
 */
async function run(pending, options = {}) {
  const controller = new AbortController();
  state.active = controller;
  state.last = pending;
  save(STORE.pending, pending);
  refreshForm();
  show('working');
  ui.cold.hidden = true;
  markStep('sent');
  startClock(pending.sentAt);
  const coldTimer = window.setTimeout(() => {
    if (ui.workingText.textContent === 'Waiting for a writer…') ui.cold.hidden = false;
  }, COLD_AFTER_MS);
  try {
    let current = options.resume
      ? await observe(pending.id, controller.signal, 0).catch((error) => {
          if (error instanceof ApiError && error.code === 'not_found')
            return submit(pending, controller.signal);
          throw error;
        })
      : await submit(pending, controller.signal);
    while (current.status === 'queued' || current.status === 'running') {
      progress(current);
      if (Date.now() - pending.sentAt > GIVE_UP_MS) {
        throw new ApiError(
          'slow',
          0,
          'This is taking much longer than usual. Try again in a moment.',
        );
      }
      current = await observe(pending.id, controller.signal);
    }
    settle(pending, current);
  } catch (error) {
    if (controller.signal.aborted) return;
    save(STORE.pending, undefined);
    showFailure(error instanceof ApiError ? error.message : 'Something went wrong. Try again.');
  } finally {
    window.clearTimeout(coldTimer);
    stopClock();
    if (state.active === controller) state.active = null;
    refreshForm();
    void refreshQuota();
  }
}

/**
 * Sends the run, repeating the identical request on a dropped connection: the platform treats a repeat of
 * the same id and body as the same run, so a retry is never a second charge.
 * @param {Pending} pending
 * @param {AbortSignal} signal
 * @returns {Promise<Run>}
 */
async function submit(pending, signal) {
  const body = {
    id: pending.id,
    task: pending.task,
    text: pending.text,
    ...(pending.option ? { option: pending.option } : {}),
  };
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api('/api/runs', { method: 'POST', body, signal });
    } catch (error) {
      if (!(error instanceof ApiError) || !error.transient || attempt >= 3) throw error;
      await sleep(800 * 2 ** attempt, signal);
    }
  }
}

/**
 * @param {string} id
 * @param {AbortSignal} signal
 * @param {number} [wait] seconds the platform may hold the read open
 * @returns {Promise<Run>}
 */
async function observe(id, signal, wait = POLL_WAIT_SECONDS) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api(`/api/runs/${encodeURIComponent(id)}?wait=${wait}`, { signal });
    } catch (error) {
      if (!(error instanceof ApiError) || !error.transient || attempt >= 5) throw error;
      await sleep(Math.min(1000 * 2 ** attempt, 8000), signal);
    }
  }
}

/** @param {Run} current */
function progress(current) {
  if (current.status === 'running' || current.startedAt) {
    markStep('running');
    ui.cold.hidden = true;
  } else {
    markStep('queued');
  }
}

/**
 * @param {Pending} pending
 * @param {Run} current
 */
function settle(pending, current) {
  save(STORE.pending, undefined);
  if (current.status === 'succeeded') {
    markStep('done');
    showResult(pending, current);
  } else if (current.status === 'cancelled') {
    showCancelled();
  } else {
    showFailure(current.error?.message ?? 'The run did not finish. Try again.');
  }
}

async function cancel() {
  const controller = state.active;
  const pending = state.last;
  if (!controller || !pending) return;
  controller.abort();
  state.active = null;
  state.cancelling = true;
  save(STORE.pending, undefined);
  stopClock();
  ui.cancel.disabled = true;
  refreshForm();
  try {
    // The platform may have finished just before the cancel arrived; then the visitor still gets the text.
    const current = await cancelOnPlatform(pending.id);
    if (current?.status === 'succeeded') settle(pending, current);
    else showCancelled();
  } catch {
    showCancelled();
  } finally {
    state.cancelling = false;
    ui.cancel.disabled = false;
    refreshForm();
  }
}

/**
 * A submit whose reply was lost may still be on its way to the platform when the cancel is sent; one late
 * second try catches that run instead of leaving it to finish and be charged.
 * @param {string} id
 * @returns {Promise<Run | undefined>}
 */
async function cancelOnPlatform(id) {
  const path = `/api/runs/${encodeURIComponent(id)}/cancel`;
  try {
    return await api(path, { method: 'POST' });
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'not_found') throw error;
    await sleep(1500);
    return await api(path, { method: 'POST' }).catch(() => undefined);
  }
}

/* ---------- History ---------- */

/** @param {Entry} entry */
function remember(entry) {
  /** @type {Entry[]} */
  const entries = load(STORE.history, []);
  save(
    STORE.history,
    [entry, ...entries.filter((item) => item.id !== entry.id)].slice(0, HISTORY_SIZE),
  );
  renderHistory();
}

function renderHistory() {
  /** @type {Entry[]} */
  const entries = load(STORE.history, []);
  ui.history.hidden = entries.length === 0;
  ui.historyList.replaceChildren(
    ...entries.map((entry) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      const task = document.createElement('span');
      task.className = 'history-task';
      task.textContent =
        state.tasks.find((candidate) => candidate.id === entry.task)?.label ?? entry.task;
      const text = document.createElement('span');
      text.className = 'history-text';
      text.textContent = entry.text.replace(/\s+/g, ' ');
      const when = document.createElement('time');
      when.className = 'history-when';
      when.dateTime = new Date(entry.at).toISOString();
      when.textContent = relativeTime(entry.at);
      button.append(task, text, when);
      button.addEventListener('click', () => restore(entry));
      item.append(button);
      return item;
    }),
  );
}

/** @param {Entry} entry */
function restore(entry) {
  if (isBusy()) return;
  selectTask(entry.task, entry.option);
  ui.text.value = entry.text;
  ui.output.textContent = entry.output;
  const label = state.tasks.find((task) => task.id === entry.task)?.label;
  ui.meta.textContent = [
    label,
    entry.tokens !== undefined ? `${entry.tokens.toLocaleString(LOCALE)} tokens` : undefined,
    relativeTime(entry.at),
  ]
    .filter(Boolean)
    .join(' · ');
  show('output');
  refreshForm();
  ui.form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/**
 * @param {string} id
 * @param {string} [option]
 */
function selectTask(id, option) {
  const input = /** @type {HTMLInputElement | null} */ (
    ui.taskList.querySelector(`input[value="${CSS.escape(id)}"]`)
  );
  if (input) input.checked = true;
  applyTask(option);
}

/** @param {number} at */
function relativeTime(at) {
  const minutes = Math.round((Date.now() - at) / 60_000);
  if (minutes < 1) return 'just now';
  const format = new Intl.RelativeTimeFormat(LOCALE, { numeric: 'auto' });
  if (minutes < 60) return format.format(-minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 24) return format.format(-hours, 'hour');
  return format.format(-Math.round(hours / 24), 'day');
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

function startRun() {
  const task = currentTask();
  const text = ui.text.value;
  if (!task || isBusy() || text.trim() === '' || text.length > state.maxChars) return;
  void run({
    id: crypto.randomUUID(),
    task: task.id,
    ...(task.option ? { option: ui.optionSelect.value } : {}),
    text,
    sentAt: Date.now(),
  });
}

ui.form.addEventListener('submit', (event) => {
  event.preventDefault();
  startRun();
});
ui.taskList.addEventListener('change', () => applyTask());
ui.optionSelect.addEventListener('change', () => applyTask(ui.optionSelect.value));
ui.text.addEventListener('input', refreshForm);
ui.text.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    startRun();
  }
});
ui.sample.addEventListener('click', () => {
  if (isBusy()) return;
  ui.text.value = SAMPLES[currentTask()?.id ?? ''] ?? SAMPLES.polish ?? '';
  refreshForm();
  ui.text.focus();
});
ui.clear.addEventListener('click', () => {
  if (isBusy()) return;
  ui.text.value = '';
  refreshForm();
  ui.text.focus();
});
ui.cancel.addEventListener('click', () => void cancel());
ui.retry.addEventListener('click', () => {
  // A retry is a new run: the failed one is settled and its id cannot be reused for another attempt.
  const last = state.last;
  if (!last || isBusy()) return;
  void run({ ...last, id: crypto.randomUUID(), sentAt: Date.now() });
});
ui.copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(ui.output.textContent ?? '');
    ui.copy.textContent = 'Copied';
    announce('Copied to the clipboard.');
  } catch {
    ui.copy.textContent = 'Copy failed';
  }
  setTimeout(() => (ui.copy.textContent = 'Copy'), 1600);
});
ui.reuse.addEventListener('click', () => {
  if (isBusy()) return;
  ui.text.value = ui.output.textContent ?? '';
  refreshForm();
  ui.text.focus();
  ui.text.setSelectionRange(0, 0);
});
ui.forget.addEventListener('click', () => {
  save(STORE.history, undefined);
  renderHistory();
});

ui.shortcut.textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ Enter' : 'Ctrl Enter';

async function start() {
  try {
    /** @type {{ tasks: Task[], maxChars: number }} */
    const config = await api('/api/config');
    state.tasks = config.tasks;
    state.maxChars = config.maxChars;
    ui.text.maxLength = config.maxChars * 2;
    renderTasks(config.tasks);
  } catch {
    ui.notice.textContent = 'The writing desk could not load. Reload the page to try again.';
    ui.notice.hidden = false;
    return;
  }
  refreshForm();
  renderHistory();
  void refreshQuota();

  const pending = /** @type {Pending | null} */ (load(STORE.pending, null));
  if (pending && Date.now() - pending.sentAt < RESUME_WITHIN_MS) {
    selectTask(pending.task, pending.option);
    ui.text.value = pending.text;
    void run(pending, { resume: true });
  } else if (pending) {
    save(STORE.pending, undefined);
  }
}

void start();
