/** The web console. It talks to the server only through the typed client, like any other caller. */
import { PlatformApiError, PlatformClient } from '../client/client.js';
import {
  TERMINAL_RUN_STATUSES,
  type ICapabilityView,
  type ISessionView,
  type IKeyView,
  type IProjectView,
  type IRunView,
} from '../contracts/index.js';

type Child = Node | string;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: className, ...rest } = props;
  Object.assign(node, rest);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

/** The browser carries the session cookie; the client sends no token of its own. */
const client = new PlatformClient({ baseUrl: location.origin });
const PLAYGROUND_PROJECT = 'Playground';

const state: {
  admin: boolean;
  signUp: boolean;
  creating: boolean;
  project?: IProjectView;
  projects: IProjectView[];
  capabilities: ICapabilityView[];
} = { admin: false, signUp: false, creating: false, projects: [], capabilities: [] };

function say(message: string, error = false): void {
  const status = byId('status');
  status.textContent = message;
  status.className = error ? 'error' : '';
}

async function guard(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof PlatformApiError && error.code === 'unauthenticated') {
      showSignIn();
      say('Your session ended. Sign in again.', true);
      return;
    }
    say(
      error instanceof PlatformApiError
        ? `${error.code}: ${error.message}`
        : 'Something went wrong',
      true,
    );
  }
}

function runId(): string {
  return `run-${crypto.randomUUID()}`;
}

/** Sign-in and sign-up share one form; `creating` switches its wording and password hint. */
function setSignUpMode(creating: boolean): void {
  state.creating = creating;
  byId('sign-in-title').textContent = creating ? 'Create an account' : 'Sign in';
  byId('sign-in-submit').textContent = creating ? 'Create account' : 'Sign in';
  byId('sign-up-prompt').textContent = creating ? 'Already have an account?' : 'No account yet?';
  byId('toggle-sign-up').textContent = creating ? 'Sign in' : 'Create an account';
  byId<HTMLInputElement>('sign-in-password').autocomplete = creating
    ? 'new-password'
    : 'current-password';
}

function showSignIn(signUp = state.signUp): void {
  state.signUp = signUp;
  byId('app').hidden = true;
  byId('account-bar').hidden = true;
  byId('sign-in-section').hidden = false;
  byId('sign-up-switch').hidden = !signUp;
  setSignUpMode(false);
  byId<HTMLInputElement>('sign-in-email').focus();
}

async function showApp(session: ISessionView): Promise<void> {
  state.admin = session.principal === 'operator' || session.account?.role === 'admin';
  byId('account-email').textContent = session.account
    ? `${session.account.email}${state.admin ? ' · admin' : ''}`
    : 'operator';
  for (const node of document.querySelectorAll<HTMLElement>('.admin-only'))
    node.hidden = !state.admin;
  byId('sign-in-section').hidden = true;
  byId('account-bar').hidden = false;
  byId('app').hidden = false;
  const view = await client.capabilities();
  state.capabilities = view.capabilities;
  byId('capabilities').textContent =
    `Contract ${view.contract} · ${view.capabilities.map((c) => c.id).join(', ') || 'no capabilities'}`;
  byId<HTMLSelectElement>('play-capability').replaceChildren(
    ...view.capabilities.map((c) =>
      el('option', { value: c.id }, c.available ? c.id : `${c.id} (unavailable)`),
    ),
  );
  renderFields();
  await loadProjects();
}

// Playground: a form built from what the capability describes, so the console knows no capability.

function capability(): ICapabilityView | undefined {
  const id = byId<HTMLSelectElement>('play-capability').value;
  return state.capabilities.find((c) => c.id === id);
}

function example(c: ICapabilityView | undefined): Record<string, unknown> {
  const value = c?.detail.example;
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : [];
}

function renderFields(): void {
  const c = capability();
  const sample = example(c);
  const fields: Node[] = [];
  const models = stringList(c?.detail.models);
  if (models.length > 0) {
    const select = el(
      'select',
      { id: 'field-model', name: 'model' },
      ...models.map((model) => el('option', { value: model }, model)),
    );
    if (typeof c?.detail.defaultModel === 'string') select.value = c.detail.defaultModel;
    fields.push(el('label', { htmlFor: 'field-model' }, 'Model'), select);
  }
  for (const [key, value] of Object.entries(sample)) {
    if (typeof value !== 'string') continue;
    const area = el('textarea', {
      id: `field-${key}`,
      name: key,
      rows: key === 'input' ? 5 : 2,
      placeholder: value,
      required: true,
    });
    fields.push(el('label', { htmlFor: area.id }, key), area);
  }
  byId('play-fields').replaceChildren(...fields);
  byId<HTMLTextAreaElement>('play-json').value = JSON.stringify(sample, null, 2);
}

function request(): unknown {
  if (byId<HTMLDetailsElement>('play-advanced').open) {
    return JSON.parse(byId<HTMLTextAreaElement>('play-json').value) as unknown;
  }
  const body: Record<string, string> = {};
  for (const field of byId('play-fields').querySelectorAll<HTMLTextAreaElement | HTMLSelectElement>(
    'textarea, select',
  )) {
    if (field.value.trim() !== '') body[field.name] = field.value;
  }
  return body;
}

/** The first string field of a result, shown as text; anything else as JSON. */
function display(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result !== null && typeof result === 'object') {
    const values = Object.values(result as Record<string, unknown>);
    if (values.length === 1 && typeof values[0] === 'string') return values[0];
  }
  return JSON.stringify(result, null, 2);
}

/**
 * One transcript entry. A live run is timed in this tab; a past run (`past`) shows only the time its own
 * timestamps give, and none when it has not finished.
 */
function transcriptEntry(
  asked: unknown,
  past?: { startedAt?: string; finishedAt?: string },
): {
  node: HTMLLIElement;
  finish: (run: IRunView | undefined, error?: string) => void;
} {
  const answer = el('pre', { class: 'answer' }, 'Running…');
  const meta = el('p', { class: 'muted' });
  const node = el('li', {}, el('pre', { class: 'asked' }, display(asked)), answer, meta);
  const started = performance.now();
  return {
    node,
    finish: (run, error) => {
      const elapsed = past
        ? past.startedAt && past.finishedAt
          ? Date.parse(past.finishedAt) - Date.parse(past.startedAt)
          : undefined
        : performance.now() - started;
      const seconds = elapsed === undefined ? '' : `${(elapsed / 1000).toFixed(1)}s`;
      if (!run) {
        answer.textContent = error ?? 'Failed';
        answer.className = 'answer error';
        meta.textContent = seconds;
        return;
      }
      const finished = TERMINAL_RUN_STATUSES.includes(run.status);
      answer.textContent =
        run.status === 'succeeded'
          ? display(run.result)
          : finished
            ? `${run.status}: ${run.error?.message ?? ''}`
            : `Still ${run.status}`;
      if (finished && run.status !== 'succeeded') answer.className = 'answer error';
      const usage = run.usage
        ? `${run.usage.units} units${run.usage.status === 'unknown' ? ' (unknown)' : ''}`
        : '';
      meta.textContent = [run.status, usage, seconds].filter(Boolean).join(' · ');
    },
  };
}

async function runPlayground(): Promise<void> {
  const projectId = byId<HTMLSelectElement>('play-project').value;
  const c = capability();
  if (!projectId || !c) return;
  let body: unknown;
  try {
    body = request();
  } catch {
    say('The JSON request is not valid.', true);
    return;
  }
  // Show what was asked as the capability's own text fields; a JSON request is shown as JSON.
  const asked = byId<HTMLDetailsElement>('play-advanced').open
    ? body
    : Object.keys(example(c))
        .map((key) => (body as Record<string, string>)[key])
        .filter((value): value is string => typeof value === 'string')
        .join('\n\n') || body;
  const entry = transcriptEntry(asked);
  byId('transcript').prepend(entry.node);
  const button = byId<HTMLButtonElement>('play-run');
  button.disabled = true;
  try {
    const run = await client.runInProject(projectId, runId(), { capability: c.id, request: body });
    entry.finish(run);
    // Ready for the next request: the text fields empty, the model choice kept.
    if (run.status === 'succeeded' && !byId<HTMLDetailsElement>('play-advanced').open) {
      for (const area of byId('play-fields').querySelectorAll('textarea')) area.value = '';
    }
    say('');
  } catch (error) {
    entry.finish(undefined, error instanceof PlatformApiError ? error.message : 'Failed');
    throw error;
  } finally {
    button.disabled = false;
    if (state.project?.id === projectId) await openProject(projectId);
  }
}

// Management.

async function loadProjects(): Promise<void> {
  let projects = await client.listProjects();
  if (projects.length === 0) {
    await client.createProject(PLAYGROUND_PROJECT);
    projects = await client.listProjects();
  }
  state.projects = projects;
  const select = byId<HTMLSelectElement>('play-project');
  const previous = select.value;
  select.replaceChildren(
    ...projects.map((project) =>
      el(
        'option',
        { value: project.id, disabled: project.status !== 'active' },
        project.status === 'active' ? project.name : `${project.name} (${project.status})`,
      ),
    ),
  );
  const preferred =
    projects.find((project) => project.id === previous) ??
    projects.find(
      (project) => project.name === PLAYGROUND_PROJECT && project.status === 'active',
    ) ??
    projects.find((project) => project.status === 'active');
  if (preferred) select.value = preferred.id;
  byId('projects').replaceChildren(
    ...projects.map((project) =>
      el(
        'tr',
        {},
        el('td', {}, project.name),
        el('td', {}, project.status),
        el('td', {}, String(project.limits.maxConcurrentRuns)),
        el('td', {}, String(project.limits.dailyUnitLimit)),
        el(
          'td',
          {},
          el(
            'button',
            {
              type: 'button',
              class: 'secondary',
              onclick: () => void guard(() => openProject(project.id)),
            },
            'Open',
          ),
        ),
      ),
    ),
  );
}

async function openProject(id: string): Promise<void> {
  const [project, keys, usage, page] = await Promise.all([
    client.getProject(id),
    client.listKeys(id),
    client.projectUsage(id),
    client.listRuns(id),
  ]);
  // A key shown once belongs to the project it was issued for.
  if (state.project?.id !== project.id) hideIssued();
  state.project = project;
  byId('detail').hidden = false;
  byId('detail-title').textContent = project.name;
  byId('detail-meta').textContent = `${project.id} · ${project.status}`;
  byId<HTMLInputElement>('limit-concurrent').value = String(project.limits.maxConcurrentRuns);
  byId<HTMLInputElement>('limit-daily').value = String(project.limits.dailyUnitLimit);
  byId('usage').textContent =
    `Today (${usage.day} UTC), limit ${usage.dailyUnitLimit} units per capability: ` +
    (Object.entries(usage.capabilities)
      .map(
        ([capabilityId, totals]) => `${capabilityId} ${totals.units} units in ${totals.runs} runs`,
      )
      .join(', ') || 'no runs yet');
  const toggle = byId<HTMLButtonElement>('toggle-status');
  toggle.textContent = project.status === 'active' ? 'Suspend project' : 'Resume project';
  toggle.className = project.status === 'active' ? 'danger' : 'secondary';
  renderKeys(keys);
  byId('runs').replaceChildren(
    ...page.runs.map((run) =>
      el(
        'tr',
        {},
        el('td', {}, run.id),
        el('td', {}, run.status),
        el('td', {}, run.capability),
        el(
          'td',
          {},
          run.usage
            ? `${run.usage.units}${run.usage.status === 'unknown' ? ' (unknown)' : ''}`
            : '',
        ),
        el('td', {}, new Date(run.createdAt).toLocaleString()),
        el(
          'td',
          {},
          el('button', { type: 'button', class: 'secondary', onclick: () => showRun(run) }, 'View'),
        ),
      ),
    ),
  );
}

/** Put a past run's outcome at the top of the playground transcript. */
function showRun(run: IRunView): void {
  const entry = transcriptEntry(`Run ${run.id}`, {
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
  });
  entry.finish(run);
  byId('transcript').prepend(entry.node);
  entry.node.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

/** Hidden means gone: the secret leaves the page, not only the view. */
function hideIssued(): void {
  byId('issued').hidden = true;
  byId('issued-secret').textContent = '';
}

function renderKeys(keys: IKeyView[]): void {
  byId('keys').replaceChildren(
    ...keys.map((key) =>
      el(
        'li',
        {},
        el('span', {}, `${key.label} · ${key.prefix}… · ${key.revokedAt ? 'revoked' : 'active'}`),
        key.revokedAt
          ? el('span')
          : el(
              'button',
              {
                type: 'button',
                class: 'danger',
                onclick: () =>
                  void guard(async () => {
                    if (!state.project) return;
                    await client.revokeKey(state.project.id, key.id);
                    hideIssued();
                    say('Key revoked');
                    await openProject(state.project.id);
                  }),
              },
              'Revoke',
            ),
      ),
    ),
  );
}

// Wiring.

byId<HTMLFormElement>('sign-in').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    const email = byId<HTMLInputElement>('sign-in-email').value;
    const password = byId<HTMLInputElement>('sign-in-password');
    let session: ISessionView;
    try {
      session = state.creating
        ? await client.signUp(email, password.value)
        : await client.openSession(email, password.value);
    } catch (error) {
      if (error instanceof PlatformApiError && error.code !== 'internal') {
        say(error.message, true);
        return;
      }
      throw error;
    }
    password.value = '';
    say(state.creating ? 'Account created' : 'Signed in');
    await showApp(session);
  });
});

byId('toggle-sign-up').addEventListener('click', () => setSignUpMode(!state.creating));

byId('sign-out').addEventListener('click', () => {
  void guard(async () => {
    await client.closeSession();
    showSignIn();
    say('Signed out');
  });
});

byId<HTMLSelectElement>('play-capability').addEventListener('change', renderFields);

byId<HTMLFormElement>('playground').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(runPlayground);
});

byId<HTMLFormElement>('playground').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    byId<HTMLFormElement>('playground').requestSubmit();
  }
});

byId<HTMLFormElement>('new-project').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    const input = byId<HTMLInputElement>('project-name');
    const project = await client.createProject(input.value);
    input.value = '';
    await loadProjects();
    await openProject(project.id);
    say('Project created');
  });
});

byId<HTMLFormElement>('limits').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    if (!state.project) return;
    await client.updateLimits(state.project.id, {
      maxConcurrentRuns: Number(byId<HTMLInputElement>('limit-concurrent').value),
      dailyUnitLimit: Number(byId<HTMLInputElement>('limit-daily').value),
    });
    await Promise.all([loadProjects(), openProject(state.project.id)]);
    say('Limits saved');
  });
});

byId('toggle-status').addEventListener('click', () => {
  void guard(async () => {
    if (!state.project) return;
    if (state.project.status === 'active') await client.suspendProject(state.project.id);
    else await client.resumeProject(state.project.id);
    await Promise.all([loadProjects(), openProject(state.project.id)]);
  });
});

byId<HTMLFormElement>('new-key').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    if (!state.project) return;
    const label = byId<HTMLInputElement>('key-label');
    const issued = await client.issueKey(state.project.id, label.value);
    label.value = '';
    byId('issued').hidden = false;
    byId('issued-secret').textContent = issued.secret;
    await openProject(state.project.id);
    say('Key issued');
  });
});

void guard(async () => {
  const session = await client.session();
  if (session.principal === 'account' || session.principal === 'operator') await showApp(session);
  else if (session.signIn) showSignIn(session.signUp);
  else say('This server offers no browser sign-in.', true);
});
