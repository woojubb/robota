/** The web console. It talks to the server only through the typed client, like any other caller. */
import { PlatformApiError, PlatformClient } from '../client/client.js';
import type { IKeyView, IProjectView } from '../contracts/index.js';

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

const state: {
  client?: PlatformClient;
  project?: IProjectView;
  tryKey: Map<string, string>;
  examples: Record<string, string>;
} = {
  tryKey: new Map(),
  examples: {},
};

function say(message: string, error = false): void {
  const status = byId('status');
  status.textContent = message;
  status.className = error ? 'error' : '';
}

async function guard(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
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

async function loadProjects(): Promise<void> {
  const client = state.client;
  if (!client) return;
  const projects = await client.listProjects();
  byId('projects-section').hidden = false;
  const body = byId('projects');
  body.replaceChildren(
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
  const client = state.client;
  if (!client) return;
  const [project, keys, usage, page] = await Promise.all([
    client.getProject(id),
    client.listKeys(id),
    client.projectUsage(id),
    client.listRuns(id),
  ]);
  state.project = project;
  byId('detail').hidden = false;
  byId('detail-title').textContent = project.name;
  byId('detail-meta').textContent = `${project.id} · ${project.status}`;
  byId<HTMLInputElement>('limit-concurrent').value = String(project.limits.maxConcurrentRuns);
  byId<HTMLInputElement>('limit-daily').value = String(project.limits.dailyUnitLimit);
  byId('usage').textContent =
    `Today (${usage.day} UTC), limit ${usage.dailyUnitLimit} units per capability: ` +
    (Object.entries(usage.capabilities)
      .map(([id, totals]) => `${id} ${totals.units} units in ${totals.runs} runs`)
      .join(', ') || 'no runs yet');
  const toggle = byId<HTMLButtonElement>('toggle-status');
  toggle.textContent = project.status === 'active' ? 'Suspend project' : 'Resume project';
  toggle.className = project.status === 'active' ? 'danger' : 'secondary';
  byId<HTMLInputElement>('try-key').value = state.tryKey.get(id) ?? '';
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
      ),
    ),
  );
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
                    if (!state.project || !state.client) return;
                    await state.client.revokeKey(state.project.id, key.id);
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

byId<HTMLFormElement>('connect').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    const token = byId<HTMLInputElement>('operator-token').value;
    state.client = new PlatformClient({ baseUrl: location.origin, token });
    const capabilities = await state.client.capabilities();
    byId('capabilities').textContent =
      `Contract ${capabilities.contract} · capabilities: ${capabilities.capabilities.map((capability) => capability.id).join(', ')}`;
    const select = byId<HTMLSelectElement>('try-capability');
    select.replaceChildren(
      ...capabilities.capabilities.map((capability) =>
        el(
          'option',
          { value: capability.id },
          capability.available ? capability.id : `${capability.id} (unavailable)`,
        ),
      ),
    );
    state.examples = Object.fromEntries(
      capabilities.capabilities.map((capability) => [
        capability.id,
        JSON.stringify(capability.detail.example ?? {}, null, 2),
      ]),
    );
    byId<HTMLTextAreaElement>('try-input').value = state.examples[select.value] ?? '{}';
    select.addEventListener('change', () => {
      byId<HTMLTextAreaElement>('try-input').value = state.examples[select.value] ?? '{}';
    });
    await loadProjects();
    byId<HTMLInputElement>('operator-token').value = '';
    say('Connected');
  });
});

byId<HTMLFormElement>('new-project').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    const input = byId<HTMLInputElement>('project-name');
    const project = await state.client?.createProject(input.value);
    input.value = '';
    await loadProjects();
    if (project) await openProject(project.id);
    say('Project created');
  });
});

byId<HTMLFormElement>('limits').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    if (!state.project || !state.client) return;
    await state.client.updateLimits(state.project.id, {
      maxConcurrentRuns: Number(byId<HTMLInputElement>('limit-concurrent').value),
      dailyUnitLimit: Number(byId<HTMLInputElement>('limit-daily').value),
    });
    await Promise.all([loadProjects(), openProject(state.project.id)]);
    say('Limits saved');
  });
});

byId('toggle-status').addEventListener('click', () => {
  void guard(async () => {
    if (!state.project || !state.client) return;
    if (state.project.status === 'active') await state.client.suspendProject(state.project.id);
    else await state.client.resumeProject(state.project.id);
    await Promise.all([loadProjects(), openProject(state.project.id)]);
  });
});

byId<HTMLFormElement>('new-key').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    if (!state.project || !state.client) return;
    const label = byId<HTMLInputElement>('key-label');
    const issued = await state.client.issueKey(state.project.id, label.value);
    label.value = '';
    state.tryKey.set(state.project.id, issued.secret);
    byId('issued').hidden = false;
    byId('issued-secret').textContent = issued.secret;
    await openProject(state.project.id);
    say('Key issued');
  });
});

byId<HTMLFormElement>('try').addEventListener('submit', (event) => {
  event.preventDefault();
  void guard(async () => {
    if (!state.project || !state.client) return;
    const secret = byId<HTMLInputElement>('try-key').value;
    const output = byId('try-output');
    output.textContent = 'Running…';
    let request: unknown;
    try {
      request = JSON.parse(byId<HTMLTextAreaElement>('try-input').value);
    } catch {
      output.textContent = 'The request is not valid JSON.';
      return;
    }
    const run = await state.client.withToken(secret).runToCompletion(runId(), {
      capability: byId<HTMLSelectElement>('try-capability').value,
      request,
    });
    output.textContent =
      run.status === 'succeeded'
        ? JSON.stringify(run.result, null, 2)
        : `${run.status}: ${run.error?.message ?? ''}`;
    await openProject(state.project.id);
  });
});
