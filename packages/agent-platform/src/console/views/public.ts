/** What a visitor sees before signing in: the landing page, the API guide and the sign-in form. */
import type { ISessionView } from '../../contracts/index.js';
import { copyable, el, field, link } from '../dom.js';
import { apiUrl, client, errorText, guard, state } from '../state.js';

function example(): { capability: string; request: string } {
  const first = state.capabilities[0];
  const sample = first?.detail.example ?? {};
  // The request sits inside single quotes in a shell command, so a quote in it is closed and reopened.
  return {
    capability: first?.id ?? 'capability@1',
    request: JSON.stringify(sample).replaceAll("'", "'\\''"),
  };
}

/** The two calls a backend makes, with this deployment's address and first capability. */
export function quickstart(key = '$API_KEY'): string {
  const { capability, request } = example();
  return [
    `curl -X PUT ${apiUrl}/v1/runs/run-0001 \\`,
    `  -H "Authorization: Bearer ${key}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"capability":"${capability}","request":${request}}'`,
    '',
    `curl "${apiUrl}/v1/runs/run-0001?wait=20" \\`,
    `  -H "Authorization: Bearer ${key}"`,
  ].join('\n');
}

export function landing(title: string): HTMLElement {
  const steps: [string, string][] = [
    ['Create an account', 'Sign up with an email and a password.'],
    ['Create a project', 'A project holds its own keys, limits and usage.'],
    [
      'Try it in the playground',
      'Run a capability from the browser and see the result and its cost.',
    ],
    ['Call the API', 'Issue a key and send runs from your backend.'],
  ];
  return el(
    'div',
    { class: 'landing' },
    el(
      'section',
      { class: 'hero' },
      el('h1', {}, title),
      el(
        'p',
        { class: 'lead' },
        'Run agent capabilities through one API. Each project has its own keys, limits and metered usage.',
      ),
      el(
        'div',
        { class: 'actions' },
        state.session.signUp ? link('#/sign-up', 'Get started', 'button') : null,
        state.session.signIn
          ? link('#/sign-in', 'Sign in', state.session.signUp ? 'button secondary' : 'button')
          : null,
        link('#/docs', 'Read the API guide', 'text-link'),
      ),
    ),
    el(
      'section',
      { class: 'steps' },
      ...steps.map(([heading, text], index) =>
        el(
          'div',
          { class: 'step' },
          el('span', { class: 'step-number' }, String(index + 1)),
          el('h3', {}, heading),
          el('p', {}, text),
        ),
      ),
    ),
    el(
      'section',
      {},
      el('h2', {}, 'Capabilities'),
      el(
        'ul',
        { class: 'capabilities' },
        ...state.capabilities.map((capability) =>
          el(
            'li',
            {},
            el('code', {}, capability.id),
            el('span', { class: 'muted' }, `metered in ${capability.unit}s`),
            el(
              'span',
              { class: capability.available ? 'pill ok' : 'pill' },
              capability.available ? 'available' : 'unavailable',
            ),
          ),
        ),
      ),
    ),
    el('section', {}, el('h2', {}, 'One run, two calls'), copyable(quickstart())),
  );
}

export function docs(): HTMLElement {
  const errors: [string, string][] = [
    ['unauthenticated (401)', 'The key is missing, wrong or revoked.'],
    ['invalid_request (400)', 'The request does not match the capability.'],
    ['run_conflict (409)', 'The run id was used before with a different request.'],
    ['quota_exceeded (429)', 'The project is at its concurrent or daily limit.'],
    ['project_suspended (403)', 'An operator suspended the project.'],
    ['capability_unavailable (503)', 'No executor can run the capability right now.'],
  ];
  return el(
    'div',
    { class: 'doc' },
    el('h1', {}, 'API guide'),
    el(
      'p',
      { class: 'lead' },
      `Machines call ${apiUrl} with a project key in the Authorization header.`,
    ),
    el('h2', {}, '1. Get a key'),
    el(
      'p',
      {},
      'Sign in, open a project, and issue a key under API keys. It is shown once; keep it on your server.',
    ),
    el('h2', {}, '2. Submit a run'),
    el(
      'p',
      {},
      'Put a run under an id you choose (8 to 64 letters, digits, - or _). Repeating the same id with the same request returns the original run, so retries are safe.',
    ),
    el('h2', {}, '3. Read the result'),
    el(
      'p',
      {},
      'Read the run; with wait (up to 25 seconds) the call returns as soon as it settles.',
    ),
    copyable(quickstart()),
    el('h2', {}, 'Runs'),
    el(
      'p',
      {},
      'A run is queued, running, then succeeded, failed or cancelled. Usage is metered in the capability’s unit and counts against the project’s daily limit. Cancel with POST /v1/runs/{id}/cancel.',
    ),
    el('h2', {}, 'Errors'),
    el(
      'table',
      {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Code'), el('th', {}, 'Meaning'))),
      el(
        'tbody',
        {},
        ...errors.map(([code, meaning]) =>
          el('tr', {}, el('td', {}, el('code', {}, code)), el('td', {}, meaning)),
        ),
      ),
    ),
    el('h2', {}, 'Discovery'),
    el(
      'p',
      {},
      `GET ${apiUrl}/v1/capabilities lists what this deployment runs, with each capability’s limits and an example request.`,
    ),
  );
}

/** One form for both: creating switches the wording and the password hint. */
export function auth(
  creating: boolean,
  done: (session: ISessionView) => Promise<void>,
): HTMLElement {
  const email = el('input', {
    type: 'email',
    name: 'email',
    autocomplete: 'username',
    required: true,
    maxLength: 254,
  });
  const password = el('input', {
    type: 'password',
    name: 'password',
    autocomplete: creating ? 'new-password' : 'current-password',
    required: true,
    minLength: 8,
    maxLength: 256,
  });
  const message = el('p', { class: 'form-error', role: 'alert' });
  const submit = el('button', { type: 'submit' }, creating ? 'Create account' : 'Sign in');
  const form = el(
    'form',
    { class: 'stack' },
    field('Email', email),
    field('Password', password),
    creating ? el('p', { class: 'muted' }, 'At least 8 characters.') : null,
    message,
    submit,
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    submit.disabled = true;
    message.textContent = '';
    void guard(async () => {
      try {
        const session = creating
          ? await client.signUp(email.value, password.value)
          : await client.openSession(email.value, password.value);
        password.value = '';
        await done(session);
      } catch (error) {
        message.textContent = errorText(error);
      } finally {
        submit.disabled = false;
      }
    });
  };
  queueMicrotask(() => email.focus());
  return el(
    'div',
    { class: 'auth card' },
    el('h1', {}, creating ? 'Create your account' : 'Sign in'),
    form,
    creating
      ? el(
          'p',
          { class: 'muted' },
          'Already have an account? ',
          link('#/sign-in', 'Sign in', 'text-link'),
        )
      : state.session.signUp
        ? el(
            'p',
            { class: 'muted' },
            'No account yet? ',
            link('#/sign-up', 'Create one', 'text-link'),
          )
        : null,
  );
}
