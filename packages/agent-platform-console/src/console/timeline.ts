/**
 * A run as a person reads it: what was asked, each message, each tool call with its result, and how it
 * ended. It knows no capability; it recognizes the common shapes of a step (a `text`, a call with
 * `arguments`, a result with an `output`) and shows any other as JSON.
 */
import {
  PlatformApiError,
  TERMINAL_RUN_STATUSES,
  type IRunAction,
  type IRunView,
} from '@robota-sdk/agent-platform/client';
import { highlighted } from './code.js';
import { el, field, check, type Child } from './dom.js';
import { REQUEST_ERRORS, RUN_ERRORS, STATUS_WORDS, count, duration, timeOfDay } from './format.js';
import { badge } from './icons.js';
import { keepDraft, restoreDraft } from './drafts.js';
import { endSession, errorText, isSessionEnd, state } from './state.js';

type TFields = Record<string, unknown>;
const fieldsOf = (value: unknown): TFields =>
  value !== null && typeof value === 'object' ? (value as TFields) : {};

export const runPageOf = (run: Pick<IRunView, 'id' | 'projectId'>): string =>
  `#/projects/${run.projectId}/runs/${run.id}`;

export const isFinished = (run: IRunView): boolean => TERMINAL_RUN_STATUSES.includes(run.status);

export const statusBadge = (run: IRunView): HTMLElement =>
  badge(run.status, STATUS_WORDS[run.status]);

/**
 * From the run's start to its end, or to now while it works. A run that waits for its caller has no
 * duration to tell: the wait is the caller's.
 */
export function runDuration(run: IRunView): string {
  if (!run.startedAt || run.status === 'requires_action') return '';
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Date.now();
  return duration(end - Date.parse(run.startedAt));
}

export const unitOf = (capability: string): string =>
  state.capabilities.find((entry) => entry.id === capability)?.unit ?? 'unit';

/** Whether a run of this capability can start from an earlier one. */
export const continues = (capability: string): boolean =>
  state.capabilities.find((entry) => entry.id === capability)?.detail.continues === true;

export const runUsage = (run: IRunView): string =>
  !run.usage
    ? ''
    : run.usage.status === 'unknown'
      ? run.usage.units > 0
        ? `${run.usage.detail?.estimatedUnits ? 'about' : 'at least'} ${count(run.usage.units, unitOf(run.capability))}`
        : 'not reported'
      : count(run.usage.units, unitOf(run.capability));

/** Text as it is; a JSON text or value laid out and coloured. */
function shown(value: unknown): HTMLElement {
  let parsed = value;
  if (typeof value === 'string') {
    try {
      const json = JSON.parse(value) as unknown;
      if (json !== null && typeof json === 'object') parsed = json;
    } catch {
      // Plain text, shown as it is.
    }
  }
  if (typeof parsed === 'string') return el('pre', { class: 'text' }, parsed);
  const laid = JSON.stringify(parsed, null, 2) ?? '';
  // A line break outside a JSON string is only layout, so a short value fits one line.
  const line = laid.replace(/\n\s*/g, ' ');
  const text = line.length <= 64 ? line : laid;
  return el('pre', {}, highlighted(text, 'json'));
}

const LONG = 900;
/** Long output starts folded, so one tool cannot push the rest of the run off the page. */
function foldable(value: unknown): HTMLElement {
  const node = shown(value);
  const length = node.textContent?.length ?? 0;
  return length <= LONG
    ? node
    : el(
        'details',
        { class: 'long' },
        el('summary', {}, `Show all ${length.toLocaleString('en-US')} characters`),
        node,
      );
}

const item = (kind: string, label: Child, ...content: Child[]): HTMLLIElement =>
  el('li', { class: kind }, el('div', { class: 'label' }, label), ...content);

function resultText(result: unknown): unknown {
  const fields = fieldsOf(result);
  // A result with a text `output` (the common shape of a model's answer) shows that text.
  if (typeof fields.output === 'string') return fields.output;
  const values = Object.values(fields);
  return values.length === 1 && typeof values[0] === 'string' ? values[0] : result;
}

/**
 * What a run ended with. A result may hold everything that was said, of which only the last text is new
 * here: the timeline shows the others where they were said.
 */
function answerOf(run: IRunView): unknown {
  const result = resultText(run.result);
  const last = fieldsOf(run.steps?.at(-1)).text;
  return typeof result === 'string' &&
    typeof last === 'string' &&
    last.trim() !== '' &&
    result.trimEnd().endsWith(last.trim())
    ? last
    : result;
}

/** The steps as list items: a tool's result sits inside the call it answers. */
function stepItems(
  steps: readonly unknown[],
  answer: unknown,
  pending: ReadonlySet<string>,
): HTMLLIElement[] {
  const calls = new Map<unknown, HTMLLIElement>();
  const items: HTMLLIElement[] = [];
  steps.forEach((step, index) => {
    const { type, id, name, text, output, server, isError, arguments: args } = fieldsOf(step);
    const called = typeof name === 'string' ? name : '';
    if (typeof text === 'string') {
      // The last message is the answer, which the end of the run shows.
      if (index === steps.length - 1 && text === answer) return;
      items.push(item('message', 'Message', el('pre', { class: 'text' }, text)));
    } else if (args !== undefined) {
      // A call the run is waiting on is shown once, in the form that answers it.
      if (typeof id === 'string' && pending.has(id)) return;
      const call = item(
        'call',
        typeof server === 'string' ? `Tool call on ${server}` : 'Tool call',
        el('code', { class: 'tool' }, called),
        Object.keys(fieldsOf(args)).length > 0 ? shown(args) : null,
      );
      calls.set(id, call);
      items.push(call);
    } else if (output !== undefined) {
      const result = el(
        'div',
        { class: isError === true ? 'result failed' : 'result' },
        el('div', { class: 'label' }, isError === true ? 'Returned an error' : 'Returned'),
        foldable(output),
      );
      const call = calls.get(id);
      if (call) call.append(result);
      else items.push(item('call', 'Tool result', el('code', { class: 'tool' }, called), result));
    } else {
      const { type: _type, ...rest } = fieldsOf(step);
      items.push(item('message', typeof type === 'string' ? type : 'Step', shown(rest)));
    }
  });
  return items;
}

export const advice = (meaning: string, next: string): HTMLElement =>
  el('p', { class: 'muted' }, `${meaning} ${next}`);

function ending(run: IRunView): HTMLLIElement {
  if (run.status === 'succeeded')
    return item(
      'end succeeded',
      'Answer',
      foldable(answerOf(run)),
      fieldsOf(run.result).cut === true
        ? el(
            'p',
            { class: 'muted' },
            `The answer reached its length limit and stops here.${continues(run.capability) ? ' Continue from this run to ask for the rest.' : ''}`,
          )
        : null,
    );
  if (run.status === 'cancelled')
    return item('end cancelled', 'Cancelled', run.error ? el('p', {}, run.error.message) : null);
  const [meaning, next] = RUN_ERRORS[run.error?.code ?? 'failed'];
  return item(
    'end failed',
    'Failed',
    el('p', { class: 'error' }, run.error?.message ?? 'The run failed.'),
    run.error?.reason ? el('p', {}, 'Reason: ', el('code', {}, run.error.reason)) : null,
    advice(meaning, next),
  );
}

/** What stands under a run: how it went, how long it took and what it used. */
export const runFacts = (run: IRunView): HTMLElement =>
  el(
    'p',
    { class: 'muted run-facts' },
    [STATUS_WORDS[run.status], runDuration(run), runUsage(run)].filter(Boolean).join(' · '),
  );

export type TAnswer = (actionId: string, answer: unknown) => Promise<void>;

export function timeline(
  run: IRunView,
  options: {
    asked?: string | undefined;
    answer?: TAnswer;
    /** Why what is shown may be behind the run, which goes on all the same. */
    behind?: string;
  } = {},
): HTMLElement {
  const answerText = run.status === 'succeeded' ? answerOf(run) : undefined;
  const asked = options.asked ?? state.asked.get(run.id);
  const pending = new Set(
    options.answer ? (callsOf(run.action?.request) ?? []).map((call) => call.id) : [],
  );
  return el(
    'ol',
    { class: 'timeline' },
    asked ? item('asked', 'You asked', el('pre', { class: 'text' }, asked)) : null,
    ...stepItems(run.steps ?? [], answerText, pending),
    run.status === 'queued' || run.status === 'running'
      ? item(
          'live',
          // A queued run may have been taken since the last read that arrived.
          run.status === 'queued' && !options.behind ? 'Queued' : 'Working',
          options.behind ? el('p', {}, options.behind) : null,
        )
      : null,
    run.status === 'requires_action' && run.action
      ? item(
          'waiting',
          'Waiting for you',
          options.answer ? answerForm(run, run.action, options.answer) : shown(run.action.request),
          el(
            'p',
            { class: 'muted' },
            `Answer before ${timeOfDay(run.action.expiresAt)}, or the run fails as expired.`,
          ),
        )
      : null,
    isFinished(run) ? ending(run) : null,
  );
}

/** A refused request, in the place where the run would have been. */
export function refusal(asked: string, error: unknown): HTMLElement {
  const known =
    error instanceof PlatformApiError
      ? (REQUEST_ERRORS as Record<string, [number, string, string]>)[error.code]
      : undefined;
  return el(
    'ol',
    { class: 'timeline' },
    item('asked', 'You asked', el('pre', { class: 'text' }, asked)),
    item(
      'end failed',
      'Not started',
      el('p', { class: 'error' }, errorText(error)),
      known ? el('p', { class: 'muted' }, known[2]) : null,
    ),
  );
}

/** A submit that got no answer: nobody here knows whether the run started, so the page does not say. */
export const unconfirmed = (asked: string, text: string): HTMLElement =>
  el(
    'ol',
    { class: 'timeline' },
    item('asked', 'You asked', el('pre', { class: 'text' }, asked)),
    item('waiting', 'No answer yet', el('p', {}, text)),
  );

interface IAsked {
  id: string;
  name: string;
  args: unknown;
  server?: string;
}

/** The calls a request lists as `toolCalls`, the common shape of an agent asking for its caller's tools. */
function callsOf(request: unknown): IAsked[] | undefined {
  const calls = fieldsOf(request).toolCalls;
  if (!Array.isArray(calls) || calls.length === 0) return undefined;
  const asked = calls.map(fieldsOf);
  if (!asked.every((call) => typeof call.id === 'string' && typeof call.name === 'string'))
    return undefined;
  return asked.map((call) => ({
    id: call.id as string,
    name: call.name as string,
    args: call.arguments ?? {},
    ...(typeof call.server === 'string' ? { server: call.server } : {}),
  }));
}

/** A function call asks for what the function returns; a call on a server asks for a decision. */
function callFields(call: IAsked): { node: HTMLElement; read: () => unknown } {
  const head = [
    el('code', { class: 'tool' }, call.name),
    Object.keys(fieldsOf(call.args)).length > 0 ? shown(call.args) : null,
  ];
  if (call.server !== undefined) {
    const choice = el(
      'select',
      { name: `${call.id}/decision` },
      el('option', { value: 'no' }, 'Decline'),
      el('option', { value: 'yes' }, 'Approve'),
    );
    const reason = el('input', {
      name: `${call.id}/reason`,
      maxLength: 500,
      placeholder: 'Ask a person first.',
    });
    const reasonField = field('Reason the agent reads (optional)', reason);
    choice.onchange = () => (reasonField.hidden = choice.value === 'yes');
    return {
      node: el(
        'fieldset',
        {},
        el('legend', {}, `${call.server} wants your approval`),
        ...head,
        field('Decision', choice),
        reasonField,
      ),
      read: () => ({
        toolCallId: call.id,
        approve: choice.value === 'yes',
        ...(choice.value === 'no' && reason.value.trim() ? { reason: reason.value.trim() } : {}),
      }),
    };
  }
  const output = el('textarea', {
    name: `${call.id}/output`,
    rows: 3,
    required: true,
    spellcheck: false,
  });
  const failed = el('input', { type: 'checkbox', name: `${call.id}/failed` });
  return {
    node: el(
      'fieldset',
      {},
      el('legend', {}, 'The agent calls your tool'),
      ...head,
      field('What it returns (text or JSON)', output),
      check(failed, 'The tool failed'),
    ),
    read: () => ({
      toolCallId: call.id,
      output: output.value,
      ...(failed.checked ? { isError: true } : {}),
    }),
  };
}

/**
 * What the run asks, as a small form: you stand in for the program that will answer later. It stays
 * until the server accepts an answer, so a refused one can be corrected.
 */
function answerForm(run: IRunView, action: IRunAction, send: TAnswer): HTMLElement {
  const error = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const button = el('button', { type: 'submit' }, 'Send and continue');
  const calls = callsOf(action.request);
  let content: HTMLElement[];
  let read: () => unknown;
  if (calls) {
    const entries = calls.map(callFields);
    content = entries.map((entry) => entry.node);
    read = () => ({ toolResults: entries.map((entry) => entry.read()) });
  } else {
    const area = el('textarea', { name: 'answer', rows: 6, spellcheck: false, value: '{}' });
    content = [shown(action.request), field('Your answer (JSON)', area)];
    read = () => JSON.parse(area.value) as unknown;
  }
  const form = el(
    'form',
    { class: 'stack pd-panel settings-group' },
    ...content,
    error,
    el('div', {}, button),
  );
  restoreDraft(action.id, form);
  // What depends on a decision follows the one put back.
  for (const choice of form.querySelectorAll('select')) choice.dispatchEvent(new Event('change'));
  keepDraft(action.id, form);
  form.onkeydown = (event) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    event.stopPropagation();
    form.requestSubmit();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    event.stopPropagation();
    let answer: unknown;
    try {
      answer = read();
    } catch {
      error.textContent = 'The answer is not valid JSON.';
      return;
    }
    button.disabled = true;
    error.textContent = '';
    send(action.id, answer).catch((failure: unknown) => {
      if (isSessionEnd(failure)) {
        // The run still waits, on the page that shows it with this form.
        endSession(form.isConnected ? runPageOf(run) : undefined);
        return;
      }
      error.textContent = errorText(failure);
      button.disabled = false;
    });
  };
  return form;
}
