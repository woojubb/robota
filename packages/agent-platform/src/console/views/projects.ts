/**
 * A signed-in account's projects: the list, and each project's overview, playground, connections, keys
 * and quick start.
 */
import {
  TERMINAL_RUN_STATUSES,
  type ICapabilityView,
  type IConnectionView,
  type IProjectView,
  type IRunView,
} from '../../contracts/index.js';
import { copyable, el, field, formatDate, link } from '../dom.js';
import { client, errorText, guard, isAdmin, navigate, say, state } from '../state.js';
import { connectionKindsOf, connections } from './connections.js';
import { webhook } from './webhook.js';
import { quickstart } from './public.js';

const runId = (): string => `run-${crypto.randomUUID()}`;

export async function projectList(): Promise<HTMLElement> {
  const projects = await client.listProjects();
  const name = el('input', { maxLength: 80, required: true, placeholder: 'My project' });
  const create = el(
    'form',
    { class: 'row' },
    field('New project', name),
    el('button', { type: 'submit' }, 'Create project'),
  );
  create.onsubmit = (event) => {
    event.preventDefault();
    void guard(async () => {
      const project = await client.createProject(name.value);
      navigate(`#/projects/${project.id}`, 'Project created');
    });
  };
  return el(
    'div',
    {},
    el('div', { class: 'page-head' }, el('h1', {}, 'Projects')),
    projects.length === 0
      ? el(
          'div',
          { class: 'empty card' },
          el('h2', {}, 'No projects yet'),
          el(
            'p',
            { class: 'muted' },
            'A project holds its own keys, limits and usage. Create one to start.',
          ),
        )
      : el(
          'div',
          { class: 'cards' },
          ...projects.map((project) =>
            el(
              'a',
              { class: 'card project-card', href: `#/projects/${project.id}` },
              el('h3', {}, project.name),
              el(
                'p',
                { class: 'muted' },
                `${project.limits.dailyUnitLimit.toLocaleString()} units a day · ${project.limits.maxConcurrentRuns} at a time`,
              ),
              el(
                'span',
                { class: project.status === 'active' ? 'pill ok' : 'pill warn' },
                project.status,
              ),
            ),
          ),
        ),
    create,
  );
}

type TTab = 'overview' | 'playground' | 'connections' | 'webhook' | 'keys' | 'quickstart';
const TABS: [TTab, string][] = [
  ['overview', 'Overview'],
  ['playground', 'Playground'],
  ['connections', 'Connections'],
  ['webhook', 'Webhook'],
  ['keys', 'API keys'],
  ['quickstart', 'Quick start'],
];

export async function projectPage(id: string, tab: TTab): Promise<HTMLElement> {
  const project = await client.getProject(id);
  const body =
    tab === 'playground'
      ? playground(
          project,
          state.connectionKinds.length > 0 ? await client.listConnections(project.id) : [],
        )
      : tab === 'connections'
        ? await connections(project)
        : tab === 'webhook'
          ? await webhook(project)
          : tab === 'keys'
            ? await keys(project)
            : tab === 'quickstart'
              ? el(
                  'div',
                  {},
                  el('p', {}, 'Issue a key under API keys, then call the API from your backend:'),
                  copyable(quickstart()),
                )
              : await overview(project);
  return el(
    'div',
    {},
    el(
      'div',
      { class: 'page-head' },
      el('p', { class: 'crumbs' }, link('#/projects', 'Projects', 'text-link'), ' / '),
      el('h1', {}, project.name),
      el('span', { class: project.status === 'active' ? 'pill ok' : 'pill warn' }, project.status),
    ),
    el(
      'nav',
      { class: 'tabs' },
      ...TABS.map(([key, label]) =>
        link(`#/projects/${id}/${key}`, label, key === tab ? 'tab active' : 'tab'),
      ),
    ),
    body,
  );
}

async function overview(project: IProjectView): Promise<HTMLElement> {
  const [usage, page] = await Promise.all([
    client.projectUsage(project.id),
    client.listRuns(project.id, { limit: 10 }),
  ]);
  const meters = Object.entries(usage.capabilities);
  // The details of the one run last viewed.
  const details = el('ol', { class: 'transcript' });
  return el(
    'div',
    {},
    el(
      'div',
      { class: 'cards' },
      el(
        'div',
        { class: 'card stat' },
        el('span', { class: 'muted' }, 'Daily limit'),
        el('strong', {}, usage.dailyUnitLimit.toLocaleString()),
        el('span', { class: 'muted' }, 'units per capability'),
      ),
      el(
        'div',
        { class: 'card stat' },
        el('span', { class: 'muted' }, 'Runs at a time'),
        el('strong', {}, String(project.limits.maxConcurrentRuns)),
      ),
      ...meters.map(([capability, totals]) =>
        el(
          'div',
          { class: 'card stat' },
          el('span', { class: 'muted' }, `${capability} today (UTC)`),
          el('strong', {}, `${totals.units.toLocaleString()} units`),
          el('progress', {
            max: usage.dailyUnitLimit,
            value: Math.min(totals.units, usage.dailyUnitLimit),
          }),
          el('span', { class: 'muted' }, `${totals.runs} runs`),
        ),
      ),
    ),
    isAdmin() ? adminControls(project) : null,
    el('h2', {}, 'Recent runs'),
    page.runs.length === 0
      ? el('p', { class: 'muted' }, 'No runs yet. Try one in the playground.')
      : el(
          'table',
          {},
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', {}, 'Run'),
              el('th', {}, 'Status'),
              el('th', {}, 'Units'),
              el('th', {}, 'Created'),
              el('th', {}),
            ),
          ),
          el(
            'tbody',
            {},
            ...page.runs.map((run) =>
              el(
                'tr',
                {},
                el('td', {}, el('code', {}, run.id)),
                el('td', {}, run.status),
                el(
                  'td',
                  {},
                  run.usage
                    ? `${run.usage.units}${run.usage.status === 'unknown' ? ' (unknown)' : ''}`
                    : '',
                ),
                el('td', {}, formatDate(run.createdAt)),
                el(
                  'td',
                  {},
                  el(
                    'button',
                    {
                      type: 'button',
                      class: 'secondary small',
                      onclick: () => {
                        // They replace what was shown, and below the table they would be out of sight.
                        details.replaceChildren(entry(`Run ${run.id}`, run, true));
                        details.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                      },
                    },
                    'View',
                  ),
                ),
              ),
            ),
          ),
        ),
    details,
  );
}

function adminControls(project: IProjectView): HTMLElement {
  const concurrent = el('input', {
    type: 'number',
    min: '1',
    max: '64',
    value: String(project.limits.maxConcurrentRuns),
    required: true,
  });
  const daily = el('input', {
    type: 'number',
    min: '1',
    value: String(project.limits.dailyUnitLimit),
    required: true,
  });
  const form = el(
    'form',
    { class: 'row' },
    field('Runs at a time', concurrent),
    field('Daily unit limit', daily),
    el('button', { type: 'submit' }, 'Save limits'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    void guard(async () => {
      await client.updateLimits(project.id, {
        maxConcurrentRuns: Number(concurrent.value),
        dailyUnitLimit: Number(daily.value),
      });
      navigate(location.hash, 'Limits saved');
    });
  };
  const toggle = el(
    'button',
    { type: 'button', class: project.status === 'active' ? 'danger' : 'secondary' },
    project.status === 'active' ? 'Suspend project' : 'Resume project',
  );
  toggle.onclick = () =>
    void guard(async () => {
      const suspending = project.status === 'active';
      if (suspending) await client.suspendProject(project.id);
      else await client.resumeProject(project.id);
      navigate(location.hash, suspending ? 'Project suspended' : 'Project resumed');
    });
  return el('div', { class: 'card admin' }, el('h3', {}, 'Operator controls'), form, toggle);
}

async function keys(project: IProjectView): Promise<HTMLElement> {
  const list = await client.listKeys(project.id);
  const label = el('input', { maxLength: 80, required: true, placeholder: 'backend' });
  const issued = el('div', { class: 'secret', hidden: true });
  const form = el(
    'form',
    { class: 'row' },
    field('Label', label),
    el('button', { type: 'submit' }, 'Issue key'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    void guard(async () => {
      const key = await client.issueKey(project.id, label.value);
      label.value = '';
      issued.replaceChildren(
        el('p', {}, 'Copy this key now. It is shown once.'),
        copyable(key.secret),
      );
      issued.hidden = false;
      rows.prepend(row({ ...key }));
    });
  };
  const row = (key: (typeof list)[number]): HTMLElement => {
    const revoke = el('button', { type: 'button', class: 'danger small' }, 'Revoke');
    const status = el(
      'span',
      { class: key.revokedAt ? 'pill' : 'pill ok' },
      key.revokedAt ? 'revoked' : 'active',
    );
    revoke.hidden = Boolean(key.revokedAt);
    revoke.onclick = () =>
      void guard(async () => {
        await client.revokeKey(project.id, key.id);
        // A secret shown once belongs to the moment it was issued; it leaves the page with any revoke.
        issued.replaceChildren();
        issued.hidden = true;
        status.textContent = 'revoked';
        status.className = 'pill';
        revoke.hidden = true;
        say('Key revoked');
      });
    return el(
      'tr',
      {},
      el('td', {}, key.label),
      el('td', {}, el('code', {}, `${key.prefix}…`)),
      el('td', {}, formatDate(key.createdAt)),
      el('td', {}, status),
      el('td', {}, revoke),
    );
  };
  const rows = el('tbody', {}, ...list.map(row));
  return el(
    'div',
    {},
    el(
      'p',
      { class: 'muted' },
      'A key lets a backend call the run API for this project. Keep it on your server.',
    ),
    form,
    issued,
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'Label'),
          el('th', {}, 'Key'),
          el('th', {}, 'Created'),
          el('th', {}, 'Status'),
          el('th', {}),
        ),
      ),
      rows,
    ),
  );
}

// The playground builds its form from what a capability describes, so it knows no capability.

function sampleOf(capability: ICapabilityView | undefined): Record<string, unknown> {
  const value = capability?.detail.example;
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function display(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value !== null && typeof value === 'object') {
    // A result with a text `output` (the common shape of a model's answer) shows that text.
    const { output } = value as { output?: unknown };
    if (typeof output === 'string') return output;
    const values = Object.values(value as Record<string, unknown>);
    if (values.length === 1 && typeof values[0] === 'string') return values[0];
  }
  return JSON.stringify(value, null, 2);
}

function entry(asked: string, run: IRunView, past: boolean): HTMLLIElement {
  return el('li', {}, ...entryParts(asked, run, past ? undefined : performance.now()));
}

/**
 * A transcript entry: what was asked, the steps so far, and the answer or where the run stands. `started`
 * measures time as the person waited; without it the run's own timestamps are used.
 */
function entryParts(
  asked: string,
  run: IRunView | undefined,
  started?: number,
  previousRunId?: string,
  error?: string,
): Node[] {
  const finished = run ? TERMINAL_RUN_STATUSES.includes(run.status) : true;
  const answer = !run
    ? (error ?? 'Failed')
    : run.status === 'succeeded'
      ? display(run.result)
      : finished
        ? `${run.status}: ${run.error?.message ?? ''}`
        : run.status === 'requires_action'
          ? 'Waiting for an answer'
          : run.status === 'queued'
            ? 'Queued…'
            : 'Working…';
  const elapsed =
    started === undefined
      ? run?.startedAt && run.finishedAt
        ? Date.parse(run.finishedAt) - Date.parse(run.startedAt)
        : undefined
      : performance.now() - started;
  const usage = run?.usage
    ? `${run.usage.units} units${run.usage.status === 'unknown' ? ' (unknown)' : ''}`
    : '';
  const steps = run?.steps ?? [];
  return [
    el('pre', { class: 'asked' }, asked),
    previousRunId ? el('p', { class: 'muted' }, `Continues ${previousRunId}`) : null,
    steps.length > 0
      ? el(
          'ol',
          { class: 'run-steps' },
          ...steps.map((step) => {
            const type = (step as { type?: unknown } | null)?.type;
            return el(
              'li',
              { class: typeof type === 'string' ? `step-${type}` : '' },
              el(
                'span',
                { class: 'step-type' },
                typeof type === 'string' ? type.replace('_', ' ') : 'step',
              ),
              el('span', {}, stepText(step)),
            );
          }),
        )
      : null,
    el(
      'pre',
      { class: !run || (finished && run.status !== 'succeeded') ? 'answer error' : 'answer' },
      answer,
    ),
    el(
      'p',
      { class: 'muted' },
      [run?.status, usage, elapsed === undefined ? '' : `${(elapsed / 1000).toFixed(1)}s`]
        .filter(Boolean)
        .join(' · '),
    ),
  ].filter((node) => node !== null) as Node[];
}

function playground(project: IProjectView, defined: IConnectionView[]): HTMLElement {
  const select = el(
    'select',
    {},
    ...state.capabilities.map((c) =>
      el('option', { value: c.id }, c.available ? c.id : `${c.id} (unavailable)`),
    ),
  );
  const fields = el('div', { class: 'stack' });
  const json = el('textarea', { rows: 6, spellcheck: false });
  const advanced = el(
    'details',
    {},
    el('summary', {}, 'Request as JSON'),
    json,
    el('p', { class: 'muted' }, 'When open, this JSON is sent instead of the fields.'),
  );
  const run = el('button', { type: 'submit' }, 'Run');
  const carry = el('input', { type: 'checkbox' });
  const carryRow = el('label', { class: 'check' }, carry, ' Continue from the last run');
  const transcript = el('ol', { class: 'transcript' });
  /** The last succeeded run per capability, which a capability that continues may start from. */
  const last = new Map<string, string>();
  const capability = () => state.capabilities.find((c) => c.id === select.value);
  const render = () => {
    const c = capability();
    const sample = sampleOf(c);
    const nodes: Node[] = [];
    const models = Array.isArray(c?.detail.models)
      ? (c.detail.models as unknown[]).filter((m): m is string => typeof m === 'string')
      : [];
    if (models.length > 0) {
      const model = el(
        'select',
        { name: 'model' },
        ...models.map((m) => el('option', { value: m }, m)),
      );
      if (typeof c?.detail.defaultModel === 'string') model.value = c.detail.defaultModel;
      nodes.push(field('Model', model));
    }
    for (const [key, value] of Object.entries(sample)) {
      // Text fields start empty with the example as a hint; structured ones (tools) start as the example.
      const text = typeof value === 'string';
      const area = el('textarea', {
        name: key,
        rows: key === 'input' ? 5 : text ? 2 : 8,
        spellcheck: text,
        ...(text ? { placeholder: value, required: key === 'input' } : {}),
      });
      if (!text) {
        area.value = JSON.stringify(value, null, 2);
        area.dataset.json = 'true';
      }
      nodes.push(field(text ? key : `${key} (JSON)`, area));
    }
    // A capability that names connections of some kind gets a choice of the project's own.
    const kinds = connectionKindsOf(c);
    const usable = defined.filter((connection) => kinds.includes(connection.kind));
    if (kinds.length > 0 && !('connection' in sample)) {
      nodes.push(
        el(
          'fieldset',
          { class: 'connections-pick' },
          el('legend', {}, 'Connections'),
          ...(usable.length > 0
            ? usable.map((connection) =>
                el(
                  'label',
                  { class: 'check' },
                  el('input', { type: 'checkbox', name: 'connections', value: connection.name }),
                  ` ${connection.name}`,
                ),
              )
            : [
                el(
                  'p',
                  { class: 'muted' },
                  'No connections yet. ',
                  link(`#/projects/${project.id}/connections`, 'Add one', 'text-link'),
                  ' and its tools can be used here.',
                ),
              ]),
        ),
      );
    } else if ('connection' in sample && usable.length > 0) {
      const pick = el(
        'select',
        { name: 'connection' },
        ...usable.map((connection) => el('option', { value: connection.name }, connection.name)),
      );
      const at = nodes.findIndex(
        (node) => node instanceof HTMLLabelElement && node.querySelector('[name="connection"]'),
      );
      if (at >= 0) nodes.splice(at, 1, field('connection', pick));
    }
    fields.replaceChildren(...nodes);
    json.value = JSON.stringify(sample, null, 2);
    carryRow.hidden = c?.detail.continues !== true;
    carry.checked = false;
    carry.disabled = !last.has(c?.id ?? '');
  };
  select.onchange = render;
  render();
  const form = el(
    'form',
    { class: 'stack playground' },
    field('Capability', select),
    fields,
    advanced,
    el(
      'div',
      { class: 'row' },
      run,
      carryRow,
      el('span', { class: 'muted' }, 'Ctrl or Cmd + Enter runs.'),
    ),
  );
  form.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      form.requestSubmit();
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const c = capability();
    if (!c) return;
    let request: unknown;
    const values: Record<string, unknown> = {};
    try {
      if (advanced.open) request = JSON.parse(json.value) as unknown;
      else {
        for (const input of fields.querySelectorAll<HTMLTextAreaElement | HTMLSelectElement>(
          'textarea, select',
        )) {
          if (input.value.trim() === '') continue;
          values[input.name] =
            input.dataset.json === 'true' ? (JSON.parse(input.value) as unknown) : input.value;
        }
        const picked = [
          ...fields.querySelectorAll<HTMLInputElement>('input[name="connections"]:checked'),
        ].map((box) => box.value);
        if (picked.length > 0) values.connections = picked;
        request = values;
      }
    } catch {
      say('A JSON field is not valid.', true);
      return;
    }
    const asked = advanced.open
      ? JSON.stringify(request, null, 2)
      : typeof values.input === 'string'
        ? values.input
        : JSON.stringify(request);
    const previousRunId = carry.checked ? last.get(c.id) : undefined;
    const li = el('li', {});
    transcript.prepend(li);
    run.disabled = true;
    void (async () => {
      try {
        const done = await live(project, c.id, request, asked, li, previousRunId);
        if (done?.status === 'succeeded') {
          last.set(c.id, done.id);
          carry.disabled = false;
          if (c.detail.continues === true) carry.checked = true;
          if (!advanced.open)
            for (const area of fields.querySelectorAll('textarea'))
              if (area.dataset.json !== 'true') area.value = '';
        }
        say('');
      } finally {
        run.disabled = false;
      }
    })();
  };
  return el('div', {}, form, transcript);
}

/**
 * Runs one request and keeps its transcript entry current: each step as it arrives, and, when the run
 * waits for its caller, a form to answer it by hand. Returns the run once it is finished.
 */
async function live(
  project: IProjectView,
  capability: string,
  request: unknown,
  asked: string,
  li: HTMLLIElement,
  previousRunId?: string,
): Promise<IRunView | undefined> {
  const id = runId();
  const started = performance.now();
  try {
    let run = await client.putProjectRun(project.id, id, {
      capability,
      request,
      ...(previousRunId ? { previousRunId } : {}),
    });
    for (;;) {
      li.replaceChildren(...entryParts(asked, run, started, previousRunId));
      if (TERMINAL_RUN_STATUSES.includes(run.status)) return run;
      if (run.status === 'requires_action' && run.action) {
        const actionId = run.action.id;
        run = await answerByHand(li, run.action.request, (answer) =>
          client.answerProjectRun(project.id, id, { actionId, answer }),
        );
        continue;
      }
      run = await client.getProjectRun(project.id, id, 20);
    }
  } catch (error) {
    li.replaceChildren(...entryParts(asked, undefined, started, previousRunId, errorText(error)));
    return undefined;
  }
}

/**
 * What the run asks, and a box for the answer, kept until the server accepts one: a refused answer shows
 * why and can be corrected. A request that lists `toolCalls` (the common shape of an agent asking for its
 * caller's tools) gets an answer template with one result per call.
 */
function answerByHand(
  li: HTMLLIElement,
  request: unknown,
  send: (answer: unknown) => Promise<IRunView>,
): Promise<IRunView> {
  const calls = (request as { toolCalls?: { id?: unknown }[] } | null)?.toolCalls;
  const template = Array.isArray(calls)
    ? {
        // A call marked with its server asks for a decision; any other for the tool's output.
        toolResults: calls.map((call) => ({
          toolCallId: typeof call.id === 'string' ? call.id : '',
          ...((call as { server?: unknown }).server !== undefined
            ? { approve: true }
            : { output: '' }),
        })),
      }
    : {};
  const area = el('textarea', { rows: 6, spellcheck: false });
  area.value = JSON.stringify(template, null, 2);
  const error = el('p', { class: 'form-error' });
  const button = el('button', { type: 'submit' }, 'Send answer');
  const form = el(
    'form',
    { class: 'stack action' },
    el('h3', {}, 'The run is waiting for you'),
    el('pre', { class: 'code' }, JSON.stringify(request, null, 2)),
    field('Answer (JSON)', area),
    error,
    button,
  );
  li.append(form);
  area.focus();
  return new Promise((resolve) => {
    form.onsubmit = (event) => {
      event.preventDefault();
      let value: unknown;
      try {
        value = JSON.parse(area.value) as unknown;
      } catch {
        error.textContent = 'The answer is not valid JSON.';
        return;
      }
      button.disabled = true;
      error.textContent = '';
      send(value).then(resolve, (failure: unknown) => {
        error.textContent = errorText(failure);
        button.disabled = false;
      });
    };
  });
}

function stepText(step: unknown): string {
  if (step === null || typeof step !== 'object') return JSON.stringify(step);
  const { type, text, name, arguments: args, output, ...rest } = step as Record<string, unknown>;
  if (typeof text === 'string') return text;
  if (type === 'tool_call') return `${String(name)}(${JSON.stringify(args ?? {})})`;
  if (type === 'tool_result') return `${String(name)} → ${display(output)}`;
  return JSON.stringify({ type, ...rest });
}
