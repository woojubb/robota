/** A signed-in account's projects: the list, and each project's overview, playground, keys and quick start. */
import {
  TERMINAL_RUN_STATUSES,
  type ICapabilityView,
  type IProjectView,
  type IRunView,
} from '../../contracts/index.js';
import { copyable, el, field, formatDate, link } from '../dom.js';
import { client, errorText, guard, isAdmin, navigate, say, state } from '../state.js';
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

type TTab = 'overview' | 'playground' | 'keys' | 'quickstart';
const TABS: [TTab, string][] = [
  ['overview', 'Overview'],
  ['playground', 'Playground'],
  ['keys', 'API keys'],
  ['quickstart', 'Quick start'],
];

export async function projectPage(id: string, tab: TTab): Promise<HTMLElement> {
  const project = await client.getProject(id);
  const body =
    tab === 'playground'
      ? playground(project)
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
  const transcript = el('ol', { class: 'transcript' });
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
                      onclick: () => transcript.prepend(entry(`Run ${run.id}`, run, true)),
                    },
                    'View',
                  ),
                ),
              ),
            ),
          ),
        ),
    transcript,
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
    const values = Object.values(value as Record<string, unknown>);
    if (values.length === 1 && typeof values[0] === 'string') return values[0];
  }
  return JSON.stringify(value, null, 2);
}

function entry(
  asked: string,
  run: IRunView | undefined,
  past: boolean,
  started = performance.now(),
  error?: string,
): HTMLLIElement {
  const finished = run ? TERMINAL_RUN_STATUSES.includes(run.status) : true;
  const answer = !run
    ? (error ?? 'Failed')
    : run.status === 'succeeded'
      ? display(run.result)
      : finished
        ? `${run.status}: ${run.error?.message ?? ''}`
        : `Still ${run.status}`;
  const elapsed = past
    ? run?.startedAt && run.finishedAt
      ? Date.parse(run.finishedAt) - Date.parse(run.startedAt)
      : undefined
    : performance.now() - started;
  const usage = run?.usage
    ? `${run.usage.units} units${run.usage.status === 'unknown' ? ' (unknown)' : ''}`
    : '';
  return el(
    'li',
    {},
    el('pre', { class: 'asked' }, asked),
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
  );
}

function playground(project: IProjectView): HTMLElement {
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
  const transcript = el('ol', { class: 'transcript' });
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
      if (typeof value !== 'string') continue;
      nodes.push(
        field(
          key,
          el('textarea', {
            name: key,
            rows: key === 'input' ? 5 : 2,
            placeholder: value,
            required: true,
          }),
        ),
      );
    }
    fields.replaceChildren(...nodes);
    json.value = JSON.stringify(sample, null, 2);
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
      el('span', { class: 'muted' }, 'Ctrl or Cmd + Enter runs. Each run is independent.'),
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
    const values: Record<string, string> = {};
    try {
      if (advanced.open) request = JSON.parse(json.value) as unknown;
      else {
        for (const input of fields.querySelectorAll<HTMLTextAreaElement | HTMLSelectElement>(
          'textarea, select',
        ))
          if (input.value.trim() !== '') values[input.name] = input.value;
        request = values;
      }
    } catch {
      say('The JSON request is not valid.', true);
      return;
    }
    const asked = advanced.open
      ? JSON.stringify(request, null, 2)
      : Object.keys(sampleOf(c))
          .map((key) => values[key])
          .filter(Boolean)
          .join('\n\n') || JSON.stringify(request);
    const started = performance.now();
    const pending = el(
      'li',
      {},
      el('pre', { class: 'asked' }, asked),
      el('pre', { class: 'answer' }, 'Running…'),
    );
    transcript.prepend(pending);
    run.disabled = true;
    void (async () => {
      try {
        const result = await client.runInProject(project.id, runId(), {
          capability: c.id,
          request,
        });
        pending.replaceWith(entry(asked, result, false, started));
        if (result.status === 'succeeded' && !advanced.open)
          for (const area of fields.querySelectorAll('textarea')) area.value = '';
        say('');
      } catch (error) {
        pending.replaceWith(entry(asked, undefined, false, started, errorText(error)));
      } finally {
        run.disabled = false;
      }
    })();
  };
  return el('div', {}, form, transcript);
}
