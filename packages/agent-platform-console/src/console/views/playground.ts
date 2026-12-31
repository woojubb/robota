/**
 * Runs a capability from the browser, and answers it when it waits, standing in for the program that
 * will do both later. The form comes from what the capability describes: its example, which fields are
 * `required`, its `models`, whether it `continues`, and the connection kinds it takes.
 */
import { icon } from '../icons.js';
import {
  isUnanswered,
  TERMINAL_RUN_STATUSES,
  type ICapabilityView,
  type IConnectionView,
  type IProjectView,
  type IRunView,
} from '@robota-sdk/agent-platform/client';
import { fill, modelsOf, submitCommand } from '../description.js';
import { check, copyText, el, field, link } from '../dom.js';
import { keepDraft, restoreDraft } from '../drafts.js';
import { asWords } from '../format.js';
import { insist } from '../insist.js';
import { apiUrl, client, endSession, errorText, guard, isSessionEnd, state } from '../state.js';
import { refusal, runFacts, runPageOf, timeline, unconfirmed } from '../timeline.js';
import { connectionKindsOf, selectionRestriction, visibleFields } from './connections.js';

const sampleOf = (capability: ICapabilityView | undefined): Record<string, unknown> => {
  const value = capability?.detail.example;
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
};

const labelOf = (key: string): string => key.charAt(0).toUpperCase() + asWords(key.slice(1));

interface IForm {
  nodes: HTMLElement[];
  /** The request as the fields stand; throws with the label of a field that is not valid JSON. */
  read: () => Record<string, unknown>;
  /** What a transcript shows of it. */
  asked: () => string;
}

function requestForm(
  capability: ICapabilityView | undefined,
  project: IProjectView,
  connections: IConnectionView[],
): IForm {
  const sample = sampleOf(capability);
  const keys = Object.keys(sample);
  const told = capability?.detail.required;
  const required = new Set(
    Array.isArray(told) ? told.filter((key) => typeof key === 'string') : keys.slice(0, 1),
  );
  /** Names a control for its draft, apart from the same field of another capability. */
  const name = (part: string) => `${capability?.id}/${part}`;
  const readers: ((into: Record<string, unknown>) => void)[] = [];
  const open: HTMLElement[] = [];
  const folded: HTMLElement[] = [];
  const named: string[] = [];
  const kinds = connectionKindsOf(capability);
  const usable = connections.filter(
    (connection) =>
      connection.kind !== capability?.detail.agentProfileKind && kinds.includes(connection.kind),
  );
  let lead: HTMLTextAreaElement | undefined;

  for (const key of keys) {
    const value = sample[key];
    const place = required.has(key) ? open : folded;
    if (!required.has(key)) named.push(labelOf(key).toLowerCase());
    if (key === 'connection' && usable.length > 0) {
      const pick = el(
        'select',
        { name: name(`field/${key}`) },
        ...usable.map((entry) => el('option', { value: entry.name }, entry.name)),
      );
      readers.push((into) => (into[key] = pick.value));
      place.push(field(labelOf(key), pick));
      continue;
    }
    const text = typeof value === 'string';
    const area = el('textarea', {
      name: name(`field/${key}`),
      rows: text ? (required.has(key) ? 4 : 2) : 10,
      spellcheck: text,
      required: required.has(key),
      value: text ? value : JSON.stringify(value, null, 2),
      ...(text ? {} : { class: 'mono' }),
    });
    if (required.has(key)) lead ??= area;
    readers.push((into) => {
      if (area.value.trim() === '') return;
      if (text) into[key] = area.value;
      else {
        try {
          into[key] = JSON.parse(area.value) as unknown;
        } catch {
          throw new Error(`${labelOf(key)} is not valid JSON`);
        }
      }
    });
    place.push(
      field(
        text ? labelOf(key) : `${labelOf(key)} (JSON)`,
        area,
        required.has(key) ? undefined : 'Leave empty to run without it.',
      ),
    );
  }

  const kind = state.connectionKinds.find(
    (entry) => entry.kind === capability?.detail.agentProfileKind,
  );
  if (kind) {
    const profiles = connections.filter((entry) => entry.kind === kind.kind);
    const fields = visibleFields(project, kind);
    const choose = el(
      'select',
      { name: name('agentProfile') },
      el('option', { value: '' }, 'No profile'),
      ...profiles.map((entry) => {
        const selected = fields.filter(
          (spec) =>
            spec.type === 'boolean' && !spec.memberConsentFor && entry.config[spec.key] === true,
        );
        const labels = selected.map(
          (spec) => selectionRestriction(project, fields, entry.config, spec.key) ?? spec.label,
        );
        return el(
          'option',
          { value: entry.name },
          `${entry.name} — ${[...new Set(labels)].join(', ') || 'No tools'}`,
        );
      }),
    );
    const manage = link(
      `#/projects/${project.id}/tools`,
      profiles.length ? 'Manage agent tools' : 'Create an agent profile',
      'text-link',
    );
    open.push(
      profiles.length
        ? field(
            'Agent profile',
            choose,
            'A profile replaces the sample tools. Your custom tools are still sent.',
          )
        : el('p', { class: 'muted' }, 'Save a profile to use built-in tools here.'),
      el('div', {}, manage),
    );
    readers.push((into) => {
      if (!choose.value) return;
      into.agentProfile = choose.value;
      // The example's caller tools would stop the run to ask the person for a sample answer.
      if (Array.isArray(into.tools) && Array.isArray(sample.tools)) {
        const examples = new Set(sample.tools.map((tool) => JSON.stringify(tool)));
        const custom = into.tools.filter((tool) => !examples.has(JSON.stringify(tool)));
        if (custom.length > 0) into.tools = custom;
        else delete into.tools;
      }
    });
  }

  const models = modelsOf(capability);
  if (models.length > 1) {
    const model = el(
      'select',
      { name: name('model') },
      ...models.map((id) => el('option', { value: id }, id)),
    );
    if (typeof capability?.detail.defaultModel === 'string')
      model.value = capability.detail.defaultModel;
    readers.push((into) => (into.model = model.value));
    folded.push(field('Model', model));
    named.push('model');
  }

  if (kinds.length > 0 && !('connection' in sample)) {
    const boxes = usable.map((entry) =>
      el('input', {
        type: 'checkbox',
        name: name(`connection/${entry.name}`),
        value: entry.name,
      }),
    );
    readers.push((into) => {
      const picked = boxes.filter((box) => box.checked).map((box) => box.value);
      if (picked.length > 0) into.connections = picked;
    });
    const choices = el(
      'fieldset',
      {},
      el('legend', {}, 'Connections'),
      ...(boxes.length > 0
        ? boxes.map((box) => check(box, box.value))
        : [
            el(
              'p',
              { class: 'muted' },
              'None yet. ',
              link(`#/projects/${project.id}/connections`, 'Add one', 'text-link'),
              ' and its tools can be used here.',
            ),
          ]),
    );
    folded.push(choices);
    named.push('connections');
  }

  return {
    nodes: [
      ...open,
      ...(folded.length > 0
        ? [
            el(
              'details',
              {},
              el('summary', {}, `More: ${named.join(', ')}`),
              el('div', { class: 'stack' }, ...folded),
            ),
          ]
        : []),
    ],
    read: () => {
      const request: Record<string, unknown> = {};
      for (const reader of readers) reader(request);
      return request;
    },
    asked: () => lead?.value ?? '',
  };
}

export async function playground(
  project: IProjectView,
  continueFrom?: string,
): Promise<HTMLElement> {
  const [connections, earlier] = await Promise.all([
    state.connectionKinds.length > 0 ? client.listConnections(project.id) : [],
    continueFrom
      ? client.getProjectRun(project.id, continueFrom).catch(() => undefined)
      : undefined,
  ]);
  /** The last succeeded run of each capability, which one that continues may start from. */
  const last = new Map<string, string>();
  if (earlier?.status === 'succeeded') last.set(earlier.capability, earlier.id);

  const draft = `playground/${project.id}`;
  const select = el(
    'select',
    { name: 'capability' },
    ...state.capabilities.map((capability) =>
      el(
        'option',
        { value: capability.id },
        capability.available ? capability.id : `${capability.id} (unavailable)`,
      ),
    ),
  );
  const capability = () => state.capabilities.find((entry) => entry.id === select.value);
  const fields = el('div', { class: 'stack' });
  const json = el('textarea', { rows: 12, spellcheck: false, class: 'mono' });
  const jsonField = field('Request (JSON)', json);
  const asJson = el('input', { type: 'checkbox' });
  const carry = el('input', { type: 'checkbox' });
  const carryText = el('span', {});
  const carryRow = el('label', { class: 'check' }, carry, carryText);
  const run = el('button', { type: 'submit' }, 'Run');
  const copy = el('button', { type: 'button', class: 'secondary' }, 'Copy as curl');
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const unavailable = el('p', { class: 'muted' }, 'Nothing can run this capability right now.');
  let form = requestForm(capability(), project, connections);

  const drawCarry = () => {
    const from = last.get(select.value);
    carryRow.hidden = from === undefined || capability()?.detail.continues !== true;
    carryText.textContent = `Continue from ${from ?? ''}`;
    carry.name = `${select.value}/continue/${from ?? ''}`;
  };
  const drawMode = () => {
    jsonField.hidden = !asJson.checked;
    fields.hidden = asJson.checked;
    // Hidden fields must not block sending what the JSON says.
    for (const area of fields.querySelectorAll('textarea')) area.disabled = asJson.checked;
  };
  const draw = () => {
    form = requestForm(capability(), project, connections);
    fields.replaceChildren(...form.nodes);
    json.name = `${select.value}/json`;
    asJson.name = `${select.value}/as-json`;
    asJson.checked = false;
    unavailable.hidden = capability()?.available !== false;
    drawCarry();
    carry.checked = !carryRow.hidden;
    restoreDraft(draft, node);
    drawMode();
  };
  asJson.onchange = () => {
    message.textContent = '';
    if (asJson.checked) {
      try {
        json.value = JSON.stringify(form.read(), null, 2);
      } catch (error) {
        message.textContent = error instanceof Error ? error.message : '';
        asJson.checked = false;
        return;
      }
    }
    drawMode();
  };

  /** What would be sent now, or undefined with the reason shown. */
  const read = () => {
    message.textContent = '';
    try {
      const request: unknown = asJson.checked ? JSON.parse(json.value) : form.read();
      const previousRunId = !carryRow.hidden && carry.checked ? last.get(select.value) : undefined;
      return {
        body: { capability: select.value, request, ...(previousRunId ? { previousRunId } : {}) },
        asked: asJson.checked ? json.value : form.asked() || JSON.stringify(request),
      };
    } catch (error) {
      message.textContent = asJson.checked
        ? 'The request is not valid JSON.'
        : error instanceof Error
          ? error.message
          : 'The request is not valid.';
      return undefined;
    }
  };
  copy.onclick = () => {
    const input = read();
    if (input) void copyText(copy, fill(submitCommand(input.body), apiUrl));
  };

  const transcript = el('ol', { class: 'transcript', attrs: { 'aria-label': 'Runs' } });
  const empty = el(
    'p',
    { class: 'empty-state' },
    'Run a request to see each step here. If a tool needs your input, you can respond here.',
  );
  const submit = async () => {
    const input = read();
    const chosen = capability();
    if (!input || !chosen) return;
    empty.remove();
    const entry = el('li', {});
    transcript.prepend(entry);
    run.disabled = true;
    // On a narrow screen the run is below the form; nothing moves when it is in sight.
    entry.scrollIntoView({ block: 'nearest' });
    try {
      const done = await live(project, input.body, input.asked, entry);
      if (done?.status === 'succeeded') {
        last.set(chosen.id, done.id);
        drawCarry();
      }
    } finally {
      run.disabled = false;
    }
  };
  const node = el(
    'form',
    { class: 'stack' },
    state.capabilities.length > 1 ? field('Capability', select) : null,
    unavailable,
    fields,
    jsonField,
    carryRow,
    message,
    el('div', { class: 'row' }, run, copy),
    el(
      'div',
      { class: 'row between' },
      check(asJson, 'Edit as JSON'),
      el(
        'span',
        { class: 'muted small keys' },
        el('kbd', {}, /Mac|iP/.test(navigator.userAgent) ? 'Cmd' : 'Ctrl'),
        ' + ',
        el('kbd', {}, 'Enter'),
        ' runs it',
      ),
    ),
  );
  const keep = keepDraft(draft, node);
  restoreDraft(draft, node);
  if (earlier) select.value = earlier.capability;
  keep();
  draw();
  select.onchange = () => {
    keep();
    draw();
  };
  node.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!run.disabled) node.requestSubmit();
    }
  };
  node.onsubmit = (event) => {
    event.preventDefault();
    void guard(submit);
  };
  return el(
    'div',
    { class: 'playground' },
    el(
      'section',
      { class: 'pd-panel settings-group' },
      el('h2', {}, icon('playground'), 'Request'),
      node,
    ),
    el('section', {}, el('h2', {}, icon('usage'), 'Run'), empty, transcript),
  );
}

const SUBMIT_TRIES = 4;

/**
 * Runs one request and keeps its entry current until it ends, through every answer given here. Only a
 * refusal is shown as not started: a lost connection says nothing about the run, which may be working
 * and spending.
 */
async function live(
  project: IProjectView,
  body: { capability: string; request: unknown; previousRunId?: string },
  asked: string,
  entry: HTMLLIElement,
): Promise<IRunView | undefined> {
  const id = `run-${crypto.randomUUID()}`;
  state.asked.set(id, asked);
  const going = () => entry.isConnected;
  const draw = (...nodes: Node[]) =>
    entry.replaceChildren(
      ...nodes,
      el(
        'p',
        { class: 'small' },
        link(runPageOf({ projectId: project.id, id }), 'Open the run', 'text-link'),
      ),
    );
  let run: IRunView | undefined;
  try {
    run = await insist(() => client.putProjectRun(project.id, id, body), {
      lost: () =>
        draw(
          unconfirmed(
            asked,
            'The connection was lost while sending. Sending it again under the same id, so it starts once at most.',
          ),
        ),
      going,
      tries: SUBMIT_TRIES,
    });
  } catch (error) {
    if (isSessionEnd(error)) throw error;
    if (isUnanswered(error))
      draw(unconfirmed(asked, 'The server did not answer. The run may have started all the same.'));
    else entry.replaceChildren(refusal(asked, error));
    return undefined;
  }
  while (run) {
    const current: IRunView = run;
    const show = (behind?: string) =>
      behind
        ? draw(timeline(current, { asked, behind }))
        : draw(timeline(current, { asked }), runFacts(current));
    if (TERMINAL_RUN_STATUSES.includes(current.status)) {
      show();
      return current;
    }
    if (current.status === 'requires_action') {
      run = await new Promise<IRunView>((resolve) => {
        const answer = async (actionId: string, value: unknown) =>
          resolve(await client.answerProjectRun(project.id, id, { actionId, answer: value }));
        draw(timeline(current, { asked, answer }), runFacts(current));
        entry.querySelector<HTMLElement>('form textarea, form select')?.focus();
      });
      continue;
    }
    show();
    try {
      run = await insist(() => client.getProjectRun(project.id, id, 20), {
        lost: () =>
          show('The connection was lost. The run is working all the same; this page keeps trying.'),
        going,
      });
    } catch (error) {
      if (isSessionEnd(error)) {
        // The run goes on; its own page shows it, where this one would start empty.
        endSession(going() ? runPageOf(current) : undefined);
        return undefined;
      }
      show(`The run can no longer be read here: ${errorText(error)}.`);
      return undefined;
    }
  }
  return undefined;
}
