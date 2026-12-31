// @vitest-environment jsdom
/** The console as a person meets it: its real scripts in a page, against a real host in this process. */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { afterEach, beforeEach, describe, expect, it, onTestFailed, vi } from 'vitest';

import { catalog } from './console-catalog.js';
import {
  memberRunCap,
  ExecutionError,
  defineBinding,
  type ICapabilityBinding,
  type ICapabilityExecutor,
  type TExecutionOutcome,
  createStandaloneHost,
  type IStandaloneHostOptions,
} from '@robota-sdk/agent-platform';
import { PlatformClient, MEMBER_LIMITS } from '@robota-sdk/agent-platform/client';
import { consoleAssets, type ICapabilityGuide, type ICapabilityLanding } from '../index.js';
import { confirmButton } from '../console/confirm.js';
import { usageBody } from '../console/samples.js';
import {
  capturingMailer,
  linkIn,
  SESSION_SECRET,
  startHarness,
  TEST_KEYRING,
} from '../../../agent-platform/src/__tests__/helpers.js';
import {
  CONFIRMED_ADD,
  TEXT_ECHO,
  confirmedAddBinding,
  demoConnectionKind,
  textEcho,
  textEchoBinding,
} from '../../../agent-platform/src/__tests__/toy.js';

const exec = promisify(execFile);
const EMAIL = 'mina@example.com';
const PASSWORD = 'a good password';
const clock = () => new Date('2026-12-19T10:00:00.000Z');

type TListening = [string, EventListenerOrEventListenerObject];
let listening: TListening[] = [];
let watching: MutationObserver | undefined;
const leave = () => {
  watching?.disconnect();
  for (const [type, listener] of listening) window.removeEventListener(type, listener);
  listening = [];
  document.body.replaceChildren();
};

beforeEach(() => {
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation(
    (type: string, listener: EventListenerOrEventListenerObject, options?: unknown) => {
      listening.push([type, listener]);
      add(type, listener, options as AddEventListenerOptions);
    },
  );
  vi.stubGlobal('scrollTo', () => undefined);
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined }));
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  leave();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

/** A page of the console on a host of its own, with the cookie jar and the network of one browser. */
async function browser(options: Partial<IStandaloneHostOptions> = {}) {
  const host = createStandaloneHost({
    assets: consoleAssets(),
    capabilities: [textEchoBinding()],
    operatorTokens: ['operator-token-for-tests'],
    sessionSecret: SESSION_SECRET,
    connectionKeys: TEST_KEYRING,
    webhookFetch: async () => new Response(null, { status: 204 }),
    ...options,
  });
  let cookie = '';
  const sent: string[] = [];
  const late: { of: string; until: Promise<void> }[] = [];
  vi.stubGlobal('fetch', async (input: URL, init: RequestInit) => {
    const call = `${init.method} ${input.pathname}`;
    sent.push(call);
    const response = await host.fetch(
      new Request(input, {
        ...init,
        headers: { ...(init.headers as object), cookie, origin: location.origin },
      }),
    );
    const given = response.headers.get('set-cookie');
    if (given) cookie = given.split(';')[0] ?? '';
    await late.find(({ of }) => call.startsWith(of))?.until;
    return response;
  });
  const client = new PlatformClient({ baseUrl: location.origin });
  const open = async () => {
    leave();
    const response = await host.fetch(new Request(location.origin));
    expect(response.status).toBe(200);
    document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(await response.text())?.[1] ?? '';
    vi.resetModules();
    await import('../console/app.js');
  };
  return {
    host,
    client,
    sent: (call: string) => sent.filter((entry) => entry === call).length,
    /** The server does its work at once; its answer arrives when the returned function is called. */
    hold: (of: string): (() => void) => {
      let release = () => undefined as void;
      late.unshift({ of, until: new Promise((resolve) => (release = resolve)) });
      return release;
    },
    endSession: () => (cookie = ''),
    signUp: () => client.signUp(EMAIL, PASSWORD),
    /** Arrives at an address, or loads the one the page is on once more. */
    load: async (hash = location.hash) => {
      if (hash !== location.hash) history.replaceState(null, '', `/${hash}`);
      await open();
    },
  };
}

const main = (): string => document.getElementById('view')?.textContent ?? '';
const status = (): string => document.getElementById('status')?.textContent ?? '';
/** Looks now, and again whenever the page changed or went elsewhere, until `look` finds what it asks for. */
const seen = <T>(look: () => T): Promise<T> =>
  new Promise((resolve) => {
    let missing: unknown;
    const again = () => {
      try {
        resolve(look());
        missing = undefined;
      } catch (error) {
        missing = error;
        return;
      }
      changes.disconnect();
      window.removeEventListener('hashchange', again);
    };
    const changes = new MutationObserver(again);
    watching = changes;
    changes.observe(document, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    window.addEventListener('hashchange', again);
    // The hang bound ends a test whose page never got there; this adds what it waited for.
    onTestFailed(() => {
      if (missing) throw missing;
    });
    again();
  });
const showing = (text: string | RegExp) => seen(() => expect(main()).toMatch(text));
const button = (text: string | RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((entry) =>
    typeof text === 'string' ? entry.textContent === text : text.test(entry.textContent ?? ''),
  );
  if (!found) throw new Error(`No button ${text} in: ${main()}`);
  return found;
};
/** The control under a label that starts with `text`. */
const control = <T extends HTMLElement = HTMLInputElement>(text: string): T => {
  const label = [...document.querySelectorAll('label')].find((entry) =>
    entry.textContent?.startsWith(text),
  );
  const found =
    label?.querySelector('input, textarea, select') ??
    document.getElementById(label?.htmlFor ?? '');
  if (!found) throw new Error(`No field ${text} in: ${main()}`);
  return found as T;
};
const type = (text: string, value: string) => {
  const input = control<HTMLInputElement | HTMLTextAreaElement>(text);
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
const go = async (hash: string, text: string | RegExp) => {
  location.hash = hash;
  await showing(text);
};
const signIn = async () => {
  type('Email', EMAIL);
  type('Password', PASSWORD);
  button('Sign in').click();
  await seen(() => expect(document.querySelector('.auth')).toBeNull());
};

describe('the landing page', () => {
  it('renders the host’s discovery content without changing the registered capability', async () => {
    const landing: ICapabilityLanding = {
      headline: 'Echo <em>anything</em>',
      lead: 'Try the example.',
      exchange: [],
      points: [{ title: 'Round trip', text: 'Preserves your text.' }],
    };
    const guide: ICapabilityGuide = {
      title: 'Echo guide',
      intro: 'Send a message.',
      steps: [{ title: 'Try it', text: 'Choose a short sentence.' }],
    };
    const page = await browser({
      capabilityDetails: new Map([[TEXT_ECHO, { landing, guide }]]),
    });
    await page.load('#/');
    await showing(landing.headline);
    expect(document.querySelector('h1 em')).toBeNull();
    expect(main()).toContain('Preserves your text.');
    await go('#/docs', 'Choose a short sentence.');
    expect(main()).toContain(guide.intro);
    expect(textEcho.describe()).toEqual({ example: { text: 'hello' } });
  });

  it('shows each thing that was built on the deployment, with its own link', async () => {
    const meta = document.head.appendChild(document.createElement('meta'));
    meta.name = 'platform-showcases';
    meta.content = JSON.stringify([
      { title: 'Front', text: 'Answers visitors.', url: 'https://front.example.com/' },
      { title: 'Helper', text: 'Reminds people.', url: 'https://helper.example.com/' },
    ]);
    try {
      await (await browser()).load('#/');
      const built = await seen(() => {
        const heading = [...document.querySelectorAll('h2')].find(
          (node) => node.textContent === 'Built on it',
        );
        expect(heading).toBeTruthy();
        return heading!.closest('section')!;
      });
      expect(built.textContent).toContain('Reminds people.');
      expect([...built.querySelectorAll('a')].map((node) => node.href)).toEqual([
        'https://front.example.com/',
        'https://helper.example.com/',
      ]);
    } finally {
      meta.remove();
    }
  });
});

describe('a button that asks once more', () => {
  const armed = () => {
    vi.useFakeTimers();
    const action = vi.fn(async () => undefined);
    const node = confirmButton({
      label: 'Revoke',
      confirmLabel: 'Revoke for good',
      consequence: 'It stops working.',
      action,
    });
    document.body.innerHTML = '<p id="status"></p>';
    document.body.append(node);
    node.click();
    return { action, node };
  };
  afterEach(() => void vi.useRealTimers());

  it('takes a double click for one click', () => {
    const { action, node } = armed();
    vi.advanceTimersByTime(250);
    node.click();
    expect(action).not.toHaveBeenCalled();
    expect(node.textContent).toBe('Revoke for good');
    vi.advanceTimersByTime(700);
    node.click();
    expect(action).toHaveBeenCalledOnce();
    expect(node.textContent).toBe('Revoke');
  });

  it('is not confirmed by a held key or a burst of clicks', () => {
    const { action, node } = armed();
    for (let at = 0; at < 40; at += 1) {
      vi.advanceTimersByTime(50);
      node.click();
    }
    expect(action).not.toHaveBeenCalled();
  });
});

describe('the signed-in workspace', () => {
  it('applies remote tab access only to the chosen project and keeps the saved choice on reload', async () => {
    const page = await browser();
    await page.signUp();
    const first = await page.client.createProject('Research');
    const second = await page.client.createProject('Helpdesk');
    const access = () => control<HTMLSelectElement>('Website access');
    await page.load(`#/projects/${first.id}/settings`);
    await showing('Delete this project');
    expect(access().value).toBe('application');
    expect(main()).toMatch(/tracking/);
    const path = `PUT /v1/projects/${first.id}/remote-browser`;
    const deliver = page.hold(path);
    access().value = 'web';
    button('Save access').click();
    button('Save access').click();
    await go(`#/projects/${second.id}/settings`, 'Helpdesk');
    deliver();
    await seen(() => expect(status()).toContain('Access saved for Research'));
    expect(page.sent(path)).toBe(1);
    expect(location.hash).toBe(`#/projects/${second.id}/settings`);
    expect(access().value).toBe('application');
    await page.load(`#/projects/${first.id}/settings`);
    await showing('Delete this project');
    expect(access().value).toBe('web');
    for (const choice of ['origin', 'application']) {
      access().value = choice;
      button('Save access').click();
      await seen(() => expect(status()).toContain('Access saved for Research'));
      await page.load();
      await showing('Delete this project');
      expect(access().value).toBe(choice);
    }
  });

  it('reports a refused change inline when an operator has lost the project', async () => {
    const page = await browser();
    await page.signUp();
    await page.host.accounts.setRole((await page.client.account()).id, 'admin');
    await page.client.openSession(EMAIL, PASSWORD);
    const { id } = await page.client.createProject('Research');
    await page.load(`#/projects/${id}/settings`);
    await showing('Operator controls');
    const access = control<HTMLSelectElement>('Website access');
    await page.client.deleteProject(id);
    access.value = 'web';
    button('Save access').click();
    await seen(() =>
      expect(access.form?.querySelector('[role="alert"]')?.textContent).toContain(
        'Project not found',
      ),
    );
    expect(access.disabled).toBe(false);
    expect(button('Save access').disabled).toBe(false);
    expect(status()).not.toMatch(/Access saved/);
  });

  it('filters projects by name without another request or changes to the new-project form', async () => {
    const page = await browser();
    await page.signUp();
    const research = await page.client.createProject('Research');
    await page.client.createProject('Helpdesk');
    await page.load('#/projects');
    await showing('Helpdesk');
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    const before = page.sent('GET /v1/projects');
    const filter = (query: string) => {
      search.value = query;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      return [...document.querySelectorAll<HTMLAnchorElement>('li:not([hidden]) > a')].map(
        (item) => item.hash,
      );
    };
    type('New project', 'Upcoming');
    expect(filter('  RESEA ')).toEqual([`#/projects/${research.id}`]);
    expect(filter('missing')).toEqual([]);
    expect(main()).toContain('No matching projects');
    expect(filter('')).toHaveLength(2);
    expect(control('New project').value).toBe('Upcoming');
    expect(page.sent('GET /v1/projects')).toBe(before);
  });

  it('announces the new project tab and clears account navigation on sign-out', async () => {
    const page = await browser();
    await page.signUp();
    const { id } = await page.client.createProject('Research');
    await page.load('#/');
    await showing('Research');
    expect(document.querySelector('#nav [aria-current="page"]')?.textContent).toBe('Projects');
    await go(`#/projects/${id}/keys`, 'No keys yet');
    expect(document.title).toContain('API keys · Research');
    expect(document.activeElement?.textContent).toBe('API keys');
    await go('#/account', 'Sign out');
    expect(document.querySelector('#nav [aria-current="page"]')?.getAttribute('href')).toBe(
      '#/account',
    );
    button('Sign out').click();
    await seen(() => expect(document.querySelector('#nav a[href="#/sign-in"]')).not.toBeNull());
    expect(document.querySelector('#nav [aria-current]')).toBeNull();
    expect(document.querySelector('#nav a[href="#/account"]')).toBeNull();
    expect(document.querySelector('#nav a[href="#/projects"]')).toBeNull();
  });
});

describe('an impatient person', () => {
  it('gets one project for two clicks, and stays on a page they went to since', async () => {
    const page = await browser();
    await page.signUp();
    await page.load('#/projects');
    await showing('Create a project');
    const answer = page.hold('POST /v1/projects');
    button('Create project').click();
    button('Create project').click();
    await go('#/docs', 'What a run is');
    answer();
    await seen(() => expect(status()).toMatch(/My first project is created/));
    expect(page.sent('POST /v1/projects')).toBe(1);
    expect(await page.client.listProjects()).toHaveLength(1);
    expect(location.hash).toBe('#/docs');
  });

  it('goes on to the new project when still there', async () => {
    const page = await browser();
    await page.signUp();
    await page.load('#/projects');
    await showing('Create a project');
    button('Create project').click();
    await showing('Get your first answer');
  });

  it('keeps the current project destination when the compact menu closes with Escape', async () => {
    const page = await browser();
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}/keys`);
    await showing('No keys yet');
    const trigger = document.querySelector<HTMLButtonElement>('[aria-controls="project-nav"]')!;
    expect(trigger.textContent).toBe('API keys');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    trigger.click();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const active = document.querySelector<HTMLAnchorElement>('#project-nav [aria-current="page"]')!;
    expect(active.hash).toBe(`#/projects/${id}/keys`);
    active.focus();
    active.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(location.hash).toBe(active.hash);
  });

  it('gets one key for two clicks, and sees its secret', async () => {
    const page = await browser();
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}/keys`);
    await showing('No keys yet');
    const answer = page.hold('POST ');
    type('Name of the new key', 'backend');
    button('Issue key').click();
    button('Issue key').click();
    answer();
    await showing('Your new key');
    expect(page.sent(`POST /v1/projects/${id}/keys`)).toBe(1);
    expect(await page.client.listKeys(id)).toHaveLength(1);
  });

  it('is told when a key arrives after they left, since nobody saw its secret', async () => {
    const page = await browser();
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}/keys`);
    await showing('No keys yet');
    const answer = page.hold('POST ');
    type('Name of the new key', 'backend');
    button('Issue key').click();
    await go('#/docs', 'What a run is');
    answer();
    await seen(() => expect(status()).toMatch(/backend .*secret was not shown.*Revoke it/));
  });

  it('sees the signing secret of a webhook they added with two clicks', async () => {
    const page = await browser();
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}/webhook`);
    await showing('Tell me when');
    const answer = page.hold('PUT ');
    type('Address', 'https://example.com/events');
    button('Add webhook').click();
    button('Add webhook').click();
    answer();
    await showing(/Signing secret.*whsec_/);
    expect(page.sent(`PUT /v1/projects/${id}/webhook`)).toBe(1);
  });

  it('finds the signing secret on the page of its own project, however late it came', async () => {
    const page = await browser();
    await page.signUp();
    const one = await page.client.createProject('one');
    const two = await page.client.createProject('two');
    await page.load(`#/projects/${one.id}/webhook`);
    await showing('Tell me when');
    const answer = page.hold('PUT ');
    type('Address', 'https://example.com/events');
    button('Add webhook').click();
    await go(`#/projects/${two.id}/webhook`, /two.*Tell me when/);
    answer();
    await seen(() => expect(status()).toMatch('Webhook of one saved with a new secret'));
    expect(location.hash).toBe(`#/projects/${two.id}/webhook`);
    await go(`#/projects/${two.id}/keys`, 'No keys yet');
    await go(`#/projects/${two.id}/webhook`, /Tell me when/);
    expect(main()).not.toContain('whsec_');
    await go(`#/projects/${one.id}/webhook`, /whsec_/);
  });

  it('reads what a second click will do before it does it', async () => {
    const page = await browser();
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.client.issueKey(id, 'backend');
    await page.client.putWebhook(id, { url: 'https://example.com/events' });
    await page.load(`#/projects/${id}/keys`);
    await showing('backend');
    button('Revoke').click();
    expect(button('Revoke for good')).toBeTruthy();
    expect(status()).toMatch(/backend stops working at once, for good.*once more/);
    await go(`#/projects/${id}/webhook`, 'Delete webhook');
    button('Issue a new secret').click();
    expect(status()).toMatch(/old secret stops working at once/);
    button('Delete webhook').click();
    expect(status()).toMatch(/no more events/);
  });
});

describe('agent profiles', () => {
  async function setup(operator = false) {
    const binding = textEchoBinding();
    const page = await browser({
      capabilities: [
        {
          ...binding,
          capability: {
            ...binding.capability,
            describe: () => ({
              required: ['text'],
              agentProfileKind: 'profile',
              connectionKinds: ['demo'],
              example: { text: 'Hello', tools: [{ name: 'example' }] },
            }),
          },
        },
      ],
      connectionKinds: [
        demoConnectionKind,
        {
          kind: 'profile',
          describe: () => ({
            title: 'Agent profile',
            description: 'Choose the tools available for a run.',
            fields: [
              { key: 'clock', type: 'boolean', label: 'Clock' },
              { key: 'counter', type: 'boolean', label: 'Counter' },
              { key: 'timeZone', type: 'text', label: 'Time zone' },
              { key: 'paid', type: 'boolean', label: 'Paid search', operatorOnly: true },
              { key: 'lookup', type: 'boolean', label: 'Lookup' },
              { key: 'reader', type: 'boolean', label: 'Reader', memberOnly: true },
              {
                key: 'consent',
                memberConsentFor: ['lookup', 'reader'],
                type: 'boolean',
                label: 'Allow external lookups',
                help: 'A query may leave this project and incur charges.',
              },
            ],
            secrets: { enabled: false, label: 'Secrets', help: '', example: '' },
          }),
          normalize: (config) => ({ config }),
        },
      ],
    });
    await page.signUp();
    if (operator) {
      await page.host.accounts.setRole((await page.client.account()).id, 'admin');
      await page.client.openSession(EMAIL, PASSWORD);
    }
    const { id } = await page.client.createProject('Tools');
    await page.client.putConnection(id, 'remote', {
      kind: 'demo',
      config: { endpoint: 'https://service.example' },
    });
    const tools = `#/projects/${id}/tools`;
    await page.load(tools);
    await showing('No agent profiles yet.');
    return { page, id, tools, playground: `#/projects/${id}/playground` };
  }

  it('stores independent selections across reload and edit without replacing a remote connection', async () => {
    const { page, id } = await setup();
    button('Add agent profile').click();
    expect(document.querySelector('input[type=password]')).toBeNull();
    expect(control('Paid search').disabled).toBe(true);
    type('Profile name', 'remote');
    control('Clock').click();
    button('Create profile').click();
    await showing('already uses this name');
    type('Profile name', 'morning');
    type('Time zone', '   ');
    button('Create profile').click();
    await showing('morning');
    await page.load();
    await showing('morning');
    button('Edit').click();
    expect(control('Clock').checked).toBe(true);
    expect((await page.client.listConnections(id))[0]?.config).not.toHaveProperty('timeZone');
    type('Time zone', 'Asia/Seoul');
    expect(control('Counter').checked).toBe(false);
    control('Counter').click();
    button('Save profile').click();
    await seen(() =>
      expect(document.querySelector('.connection .facts')?.textContent).toContain('CounterOn'),
    );
    button('Add agent profile').click();
    type('Profile name', 'evening');
    control('Counter').click();
    button('Create profile').click();
    await showing('evening');
    expect(await page.client.listConnections(id)).toMatchObject([
      { name: 'evening', config: { clock: false, counter: true } },
      { name: 'morning', config: { clock: true, counter: true, timeZone: 'Asia/Seoul' } },
      { name: 'remote', kind: 'demo', config: { endpoint: 'https://service.example' } },
    ]);
    await go(`#/projects/${id}/connections`, 'Add connection');
    expect(main()).toContain('remote');
    expect(main()).not.toContain('morning');
  });

  it('explains opt-in on the checkbox and lets the owner enable, revoke and delete it', async () => {
    const { page, id, tools } = await setup();
    await page.client.putConnection(id, 'catalog', { kind: 'profile', config: { clock: true } });
    await page.load(tools);
    await showing('catalog');
    button('Edit').click();
    const consent = control('Allow external lookups');
    expect(consent.checked).toBe(false);
    const description = document.getElementById(consent.getAttribute('aria-describedby') ?? '');
    expect(description?.textContent).toBe('A query may leave this project and incur charges.');
    consent.click();
    button('Save profile').click();
    await showing('Allow external lookupsOn');
    await page.load(tools);
    await showing('Allow external lookupsOn');
    button('Edit').click();
    expect(control('Allow external lookups').checked).toBe(true);
    control('Allow external lookups').click();
    button('Save profile').click();
    await showing('Allow external lookupsOff');
    const time = vi.spyOn(performance, 'now').mockReturnValue(0);
    button('Delete').click();
    time.mockReturnValue(1_000);
    button('Delete for good').click();
    time.mockRestore();
    await showing('No agent profiles yet.');
    expect((await page.client.listConnections(id)).map(({ name }) => name)).toEqual(['remote']);
  });

  it('marks unconsented tools as inactive and never lists a consent switch as a tool', async () => {
    const { page, id, tools, playground } = await setup();
    const profile = { kind: 'profile', config: { lookup: true, reader: true } };
    await page.client.putConnection(id, 'draft', profile);
    await page.client.putConnection(id, 'active', {
      ...profile,
      config: { ...profile.config, consent: true },
    });
    await page.load(tools);
    await showing('draft');
    expect(main()).toContain('LookupNeeds consent');
    expect(main()).toContain('ReaderNeeds consent');
    await go(playground, 'Edit as JSON');
    const select = control<HTMLSelectElement>('Agent profile');
    expect([...select.options].map((option) => option.textContent)).toEqual([
      'No profile',
      'active — Lookup, Reader',
      'draft — Needs consent',
    ]);
  });

  it('does not advertise a saved selection after the host restricts its use', async () => {
    const { page, id, tools, playground } = await setup();
    // Simulate a configuration saved while the project still had this option.
    await page.host.directory.putConnection(id, 'earlier', {
      kind: 'profile',
      config: { paid: true, removedSwitch: true },
    });
    await page.load(tools);
    await showing('earlier');
    expect(main()).toContain('Paid searchUnavailable');
    expect(main()).not.toContain('removedSwitch');
    await go(playground, 'Edit as JSON');
    expect(control<HTMLSelectElement>('Agent profile').options[1]?.textContent).toBe(
      'earlier — Unavailable',
    );
  });

  it('keeps operator profile tools independent of member consent', async () => {
    const { page, id, playground } = await setup(true);
    button('Add agent profile').click();
    expect(control('Lookup').disabled).toBe(false);
    expect(main()).not.toContain('Allow external lookups');
    expect(main()).not.toContain('Reader');
    await page.client.putConnection(id, 'catalog', { kind: 'profile', config: { lookup: true } });
    await go(playground, 'Edit as JSON');
    expect(control<HTMLSelectElement>('Agent profile').options[1]?.textContent).toBe(
      'catalog — Lookup',
    );
  });

  it('selects one profile separately from remote tools and omits only unmodified sample tools', async () => {
    const { page, id, playground } = await setup();
    await page.client.putConnection(id, 'morning', { kind: 'profile', config: { clock: true } });
    await go(playground, 'Edit as JSON');
    const select = control<HTMLSelectElement>('Agent profile');
    expect([...select.options].map((option) => option.value)).toEqual(['', 'morning']);
    expect(select.options[1]?.textContent).toContain('Clock');
    const request = () => {
      control('Edit as JSON').click();
      const body: unknown = JSON.parse(control('Request (JSON)').value);
      control('Edit as JSON').click();
      return body;
    };
    expect(request()).toEqual({ text: 'Hello', tools: [{ name: 'example' }] });
    select.value = 'morning';
    expect(request()).toEqual({ text: 'Hello', agentProfile: 'morning' });
    control('remote').click();
    type('Tools (JSON)', '[{"name":"example"},{"name":"custom"}]');
    expect(request()).toEqual({
      text: 'Hello',
      agentProfile: 'morning',
      tools: [{ name: 'custom' }],
      connections: ['remote'],
    });
    const other = await page.client.createProject('Other');
    await go(`#/projects/${other.id}/playground`, 'Create an agent profile');
    expect(main()).not.toContain('morning');
  });
});

describe('what a person typed', () => {
  const playground = async () => {
    const page = await browser({ capabilities: [textEchoBinding(), confirmedAddBinding()] });
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}/playground`);
    await showing('Edit as JSON');
    return { page, id, address: `#/projects/${id}/playground` };
  };

  it('is there again after another tab of the project, and apart for each project', async () => {
    const { page, id, address } = await playground();
    const other = await page.client.createProject('two');
    type('Text', 'my own words');
    await go(`#/projects/${id}/keys`, 'No keys yet');
    await go(address, 'Edit as JSON');
    expect(control('Text').value).toBe('my own words');
    await go(`#/projects/${other.id}/playground`, /two.*Edit as JSON/);
    expect(control('Text').value).toBe('hello');
  });

  it('keeps the capability chosen and the request edited as JSON', async () => {
    const { id, address } = await playground();
    const select = control<HTMLSelectElement>('Capability');
    select.value = CONFIRMED_ADD;
    for (const name of ['input', 'change'])
      select.dispatchEvent(new Event(name, { bubbles: true }));
    control('Edit as JSON').click();
    type('Request (JSON)', '{ "add": 41 }');
    await go(`#/projects/${id}/keys`, 'No keys yet');
    await go(address, 'Edit as JSON');
    expect(control<HTMLSelectElement>('Capability').value).toBe(CONFIRMED_ADD);
    expect(control('Edit as JSON').checked).toBe(true);
    expect(control('Request (JSON)').value).toBe('{ "add": 41 }');
    expect(control('Request (JSON)').closest('label')?.hidden).toBe(false);
  });

  it('survives a session that ended, and signing in leads back to it', async () => {
    const { page, address } = await playground();
    type('Text', 'my own words');
    page.endSession();
    button('Run').click();
    await showing('Sign in');
    expect(status()).toMatch(/Your session ended.*back/);
    await signIn();
    await showing('Edit as JSON');
    expect(location.hash).toBe(address);
    expect(control('Text').value).toBe('my own words');
  });

  it('stays in memory only, and not longer than its owner', async () => {
    const { page, address } = await playground();
    type('Text', 'a header with a secret');
    await go('#/account', 'Sign out');
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state])).not.toMatch(
      /header/,
    );
    button('Sign out').click();
    await seen(() => expect(location.hash).toBe('#/'));
    await page.client.openSession(EMAIL, PASSWORD);
    location.hash = '#/sign-in';
    await showing('Password');
    await signIn();
    await go(address, 'Edit as JSON');
    expect(control('Text').value).toBe('hello');
  });

  it('is there again when a session ended while answering a run', async () => {
    const { page, id } = await playground();
    await page.client.putProjectRun(id, 'run-answered', {
      capability: CONFIRMED_ADD,
      request: { add: 2 },
    });
    await go(`#/projects/${id}/runs/run-answered`, 'Your answer (JSON)');
    type('Your answer', '{ "ok": true }');
    page.endSession();
    button('Send and continue').click();
    await showing('Sign in');
    expect(status()).toMatch(/Your session ended.*back/);
    expect(status() + main()).not.toContain('credential');
    await signIn();
    await showing('Your answer (JSON)');
    expect(control('Your answer').value).toBe('{ "ok": true }');
    button('Send and continue').click();
    await showing(/Answer.*2/);
  });

  it('leads from a run answered in the playground back to that run', async () => {
    const { page, id } = await playground();
    const select = control<HTMLSelectElement>('Capability');
    select.value = CONFIRMED_ADD;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    button('Run').click();
    await showing('Your answer (JSON)');
    page.endSession();
    button('Send and continue').click();
    await showing('Sign in');
    await signIn();
    await showing('Your answer (JSON)');
    expect(location.hash).toMatch(new RegExp(`^#/projects/${id}/runs/run-`));
  });

  it('leads back after a detour through the pages of signing in', async () => {
    const { page, address } = await playground();
    page.endSession();
    await page.load();
    await showing('Sign in');
    await go('#/sign-up', 'Create your account');
    await go('#/sign-in', 'No account yet?');
    await signIn();
    expect(location.hash).toBe(address);
  });
});

describe('the page a mailed link opens', () => {
  const mailed = async () => {
    const { mailer, sent } = capturingMailer();
    const mails: Promise<unknown>[] = [];
    const page = await browser({
      accountMail: { mailer, publicUrl: 'https://console.example' },
      defer: (work) => void mails.push(work),
    });
    await page.client.signUp(EMAIL);
    await Promise.all(mails);
    const { token } = linkIn(sent[0]);
    await page.load(`#/confirm/${token}`);
    await showing('Choose a password');
    return { page, token };
  };

  it('still works after a reload, with the link out of the address', async () => {
    const { page, token } = await mailed();
    expect(location.href).not.toContain(token);
    await page.load();
    await showing('Choose a password');
    expect(location.href).not.toContain(token);
    type('Password', PASSWORD);
    button('Create account and sign in').click();
    await showing('Create a project');
  });

  it('forgets the link once it was used', async () => {
    const { page, token } = await mailed();
    type('Password', PASSWORD);
    button('Create account and sign in').click();
    await showing('Create a project');
    history.back();
    await showing('This link no longer works');
    expect(JSON.stringify(history.state)).not.toContain(token);
    expect(page.sent('POST /v1/accounts/confirm')).toBe(1);
  });
});

describe('the guide', () => {
  const guide = async () => {
    const page = await browser({
      capabilities: [textEchoBinding(), confirmedAddBinding()],
      clock,
    });
    await page.load('#/docs');
    await showing('What a run is');
    return page;
  };
  const commands = (): string[] =>
    [...document.querySelectorAll('figure.code')].flatMap((figure) =>
      /^(export|curl|RUN=)/.test(figure.querySelector('pre')?.textContent ?? '')
        ? [figure.querySelector('pre')?.textContent ?? '']
        : [],
    );

  // The commands are POSIX shell. Without bash or curl the test fails: these commands are what we show.
  it.skipIf(process.platform === 'win32')(
    'gives commands that work one after the other as they stand',
    async () => {
      await guide();
      const harness = await startHarness();
      const home = mkdtempSync(join(tmpdir(), 'console-guide-'));
      try {
        const { directory } = harness.host;
        const project = await directory.createProject('guide');
        const { secret } = await directory.issueKey(project.id, 'reader');
        const shown = commands();
        expect(shown.length).toBeGreaterThanOrEqual(3);
        const script = shown
          .join('\necho\n')
          .replaceAll(location.origin, harness.baseUrl)
          .replace('your project key', secret)
          .replaceAll('curl ', 'curl -fsS ');
        const { stdout } = await exec('bash', ['-c', script], {
          env: { PATH: process.env.PATH, HOME: home, NO_PROXY: '127.0.0.1' },
        });
        const answers = stdout.split(/\n(?=\{)/).map((line) => JSON.parse(line) as { id?: string });
        const [catalogue, submitted, read] = answers;
        expect(catalogue).toMatchObject({ contract: 'v1', capabilities: [{ id: TEXT_ECHO }] });
        expect(submitted?.id).toMatch(/^run-/);
        expect(read).toMatchObject({ id: submitted?.id, capability: TEXT_ECHO });
      } finally {
        rmSync(home, { recursive: true, force: true });
        await harness.close();
      }
    },
  );

  it('distinguishes public availability from project access and explains policy refusals', async () => {
    await guide();
    const discovery = document.getElementById('guide-discovery')?.closest('section');
    for (const field of ['/v1/capabilities', '/v1/project/capabilities', 'access']) {
      expect(discovery?.textContent).toContain(field);
    }
    for (const reason of ['project_restricted', 'deployment_disabled']) {
      expect(main()).toContain(reason);
    }
  });

  it('links retries to the v1 recovery example and distinguishes permanent retirement caps', async () => {
    await guide();
    const retry = document.getElementById('guide-ids')?.closest('section');
    expect(retry?.querySelector('a[href="#/docs/v1-recovery"]')).toBeTruthy();
    const example = document.getElementById('guide-v1-recovery')?.closest('section');
    for (const field of ['/retire', 'submission', 'present', 'run_conflict', '/cancel', 'DELETE']) {
      expect(example?.textContent).toContain(field);
    }
    expect(example?.querySelector('pre')?.textContent).toContain('v1-recovery.test.ts');
    const limits = document.getElementById('guide-limits')?.closest('section');
    for (const field of ['reason', 'resetsAt', 'project-retired-ids', 'service-retired-ids']) {
      expect(limits?.textContent).toContain(field);
    }
  });

  it('explains the UTC service report and when a cost is missing', async () => {
    await guide();
    const guideText = document.getElementById('guide-resources')?.closest('section')?.textContent;
    for (const term of [
      '/v1/usage/resources?from=',
      'UTC finish date',
      'quantityIncomplete',
      'costIncomplete',
      'null',
    ]) {
      expect(guideText).toContain(term);
    }
  });

  it('says how long a run really waits for an answer, and so does the guide to the hosted one', async () => {
    const page = await guide();
    const project = await page.host.directory.createProject('waits');
    const operator = new PlatformClient({
      baseUrl: location.origin,
      token: 'operator-token-for-tests',
    });
    const run = await operator.runInProject(project.id, 'run-waiting', {
      capability: CONFIRMED_ADD,
      request: { add: 1 },
    });
    const minutes = (Date.parse(run.action?.expiresAt ?? '') - clock().getTime()) / 60_000;
    expect(main()).toContain(`waits ${minutes} minutes`);
    const hosted = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../../../content/guide/hosted-platform.md',
      ),
      'utf8',
    ).replace(/\s+/g, ' ');
    expect(hosted).toContain(`waits ${minutes} minutes`);
  });
});

describe('how a run ended', () => {
  /** A page showing a run that said `texts` and then ended as `end` says. */
  const ended = async (texts: string[], end: () => TExecutionOutcome<unknown>) => {
    const capability = { ...textEcho, describe: () => ({ continues: true }) };
    const executor: ICapabilityExecutor<{ text: string }, unknown> = {
      capability: TEXT_ECHO,
      isAvailable: () => true,
      execute: async (_request, _signal, context) => {
        await context.report(texts.map((text) => ({ type: 'message', text })));
        return end();
      },
    };
    const page = await browser({
      capabilities: [defineBinding(capability, executor) as ICapabilityBinding],
    });
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.client.runInProject(id, 'run-ended', {
      capability: TEXT_ECHO,
      request: { text: 'hello' },
    });
    await page.load(`#/projects/${id}/runs/run-ended`);
    await seen(() => expect(document.querySelector('.timeline .end')).not.toBeNull());
    return [...document.querySelectorAll('.timeline > li')].map((entry) => entry.textContent);
  };
  const usage = { units: 1, detail: {}, status: 'reported' as const };

  it('shows lookup and browser counts alongside reported charges and unstated charges', async () => {
    await ended([], () => ({
      result: { output: 'Done' },
      usage: {
        ...usage,
        detail: {
          webLookupSearches: 3,
          webPages: 2,
          webBrowserPages: 1,
          webChargeMicroUsd: 1200,
          webUnstatedCharges: 1,
        },
      },
    }));
    const shown = document.querySelector('.run-page .facts')?.textContent;
    for (const value of [
      'web lookup searches 3',
      'web pages 2',
      'web browser pages 1',
      'web charge micro usd 1,200',
      'web unstated charges 1',
    ])
      expect(shown).toContain(value);
  });

  it('shows each text once when the result holds all that was said', async () => {
    const output = 'Let me look.\n\nIt arrives on Friday.';
    expect(
      await ended(['Let me look.', 'It arrives on Friday.\n'], () => ({
        result: { output },
        usage,
      })),
    ).toEqual(['MessageLet me look.', 'AnswerIt arrives on Friday.\n']);
  });

  it('says when an answer stops at its length limit', async () => {
    const shown = await ended(['We open at'], () => ({
      result: { output: 'We open at', cut: true },
      usage,
    }));
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatch(/We open at.*reached its length limit and stops here.*Continue/s);
    expect(
      (
        await ended(['We open at nine.'], () => ({ result: { output: 'We open at nine.' }, usage }))
      )[0],
    ).not.toContain('length limit');
  });

  it('gives the reason of a run that its limits stopped, with the work before it', async () => {
    const shown = await ended(['Let me look.'], () => {
      throw new ExecutionError('failed', 'It would use more units than its limits leave.', {
        reason: 'text.echo/unit-limit',
        usage,
      });
    });
    expect(shown[0]).toBe('MessageLet me look.');
    expect(shown[1]).toMatch(/more units than its limits leave.*Reason: text\.echo\/unit-limit/);
  });
});

describe('project usage over time', () => {
  afterEach(() => void vi.useRealTimers());

  it('follows public prices, a private quote and a saved simulated limit through the host', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-02T00:00:00Z'));
    const page = await browser({
      clock: () => new Date(),
      resources: {
        supply: {
          catalog,
          measure: (_cap, usage) => ({ quantities: { modelCall: usage.units }, incomplete: false }),
          application: () => ({ quantities: {}, incomplete: false }),
          ceiling: () => null,
        },
      },
    });
    await page.load('#/plan');
    await showing('Usage rates');
    expect(main()).toContain('$0.25');
    await page.signUp();
    const { id } = await page.client.createProject('My assistant');
    await page.client.runInProject(id, 'run-example', {
      capability: TEXT_ECHO,
      request: { text: 'hello' },
    });
    await page.load('#/projects/' + id + '/usage');
    await showing('Monthly quote and budgets');
    await go('#/account/budget', 'Simulate a budget');
    expect(main()).toContain('Usage before credit$0.0015');
    expect(main()).toContain('Amount due$0.00');
    type('Monthly limit (USD)', '0.29');
    button('Save simulated limit').click();
    await showing('Simulation saved.');
    expect(await page.client.statement()).toMatchObject({
      liveBilling: false,
      amountDueUsdCents: 0,
      budget: { capUsdCents: 29, recurring: false, balancePicoUsd: '0' },
    });
    await go('#/account', 'Sign out');
    expect(document.querySelector('a[href="#/account/budget"]')).not.toBeNull();
    await page.load('#/account/budget');
    await showing('Simulate a budget');
    expect(control('Monthly limit').value).toBe('0.29');
    type('Monthly limit', '0');
    button('Save simulated limit').click();
    await showing('Simulation saved.');
    expect((await page.client.statement()).budget.capUsdCents).toBe(0);
    await page.load('#/account/budget');
    await showing('Simulate a budget');
    expect(control('Monthly limit').value).toBe('0.00');
  });

  it('opens a separate report without replacing the daily allowance', async () => {
    const page = await browser({ clock });
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}`);
    await showing('Get your first answer');
    const link = document.querySelector(`a[href="#/projects/${id}/usage"]`);
    expect(link?.textContent).toBe('Usage');
  });

  it('shows the account API result for the selected dates, service and action without treating missing data as zero', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(clock());
    const page = await browser({
      clock,
      resources: {
        meters: {
          [TEXT_ECHO]: ({ units }) => [
            {
              service: 'render',
              action: 'encode',
              unit: 'frame',
              quantity: units,
              costMicroUsd: 1245,
            },
            { service: 'render', action: 'preview', unit: 'second', quantity: 0, costMicroUsd: 0 },
            {
              service: 'storage',
              action: 'copy',
              unit: 'byte',
              quantity: null,
              costMicroUsd: null,
            },
          ],
        },
      },
    });
    await page.signUp();
    const { id } = await page.client.createProject('one');
    const other = await page.client.createProject('other');
    for (const projectId of [id, other.id]) {
      await page.client.runInProject(projectId, 'run-example', {
        capability: TEXT_ECHO,
        request: { text: 'hello' },
      });
    }
    await page.load(`#/projects/${id}/usage`);
    await showing('$0.001245 (partial)');
    expect(control('From').value).toBe('2026-11-20');
    expect(control('Through').value).toBe('2026-12-19');
    const cells = () =>
      [...document.querySelectorAll('tbody tr')].map((row) =>
        [...row.querySelectorAll('td')].map((cell) => cell.textContent),
      );
    expect(cells()).toContainEqual([
      'render',
      'preview',
      'succeeded',
      'Platform',
      '0',
      'second',
      '$0.000000',
    ]);
    expect(cells()).toContainEqual([
      'storage',
      'copy',
      'succeeded',
      'Platform',
      'Unavailable',
      'byte',
      'Unavailable',
    ]);

    const query = { from: '2026-12-19', to: '2026-12-19', service: 'render', action: 'encode' };
    const report = await page.client.projectResourceUsage(id, query);
    type('From', query.from);
    const service = control<HTMLSelectElement>('Service');
    service.value = query.service;
    service.dispatchEvent(new Event('change'));
    const action = control<HTMLSelectElement>('Action');
    expect(action.textContent).not.toContain('copy');
    action.value = query.action;
    button('Apply').click();
    await showing('2026-12-19 to 2026-12-19 UTC · render · encode');
    const [row] = report.rows;
    expect(cells()).toEqual([
      [
        row?.service,
        row?.action,
        row?.outcome,
        'Platform',
        String(row?.quantity),
        row?.unit,
        '$0.001245',
      ],
    ]);
    expect(main()).not.toContain('(partial)');
    expect(service.textContent).toContain('storage');

    type('From', '2026-12-20');
    const release = page.hold(`GET /v1/projects/${id}/usage/resources`);
    button('Apply').click();
    await showing('Loading…');
    expect(cells()).toEqual([]);
    expect(service.disabled).toBe(true);
    release();
    await showing('Use an inclusive UTC range');
    expect(main()).not.toContain('$0.');
    expect(service.disabled).toBe(false);

    type('From', '2026-12-18');
    type('Through', '2026-12-18');
    button('Apply').click();
    await showing('No measurements for this selection');
    expect(main()).not.toContain('Use an inclusive UTC range');
    expect(cells()).toEqual([]);
    expect(main()).not.toContain('$0.');
  });
});

describe('what is left today', () => {
  const day = (units: number) => units.toLocaleString('en-US');
  const PROJECT_DAY = day(MEMBER_LIMITS.dailyUnitLimit);

  /** A member with two projects, where the limits of the deployment are what `memberCeilings` says. */
  const member = async (memberCeilings: IStandaloneHostOptions['memberCeilings']) => {
    const page = await browser({ clock, ...(memberCeilings ? { memberCeilings } : {}) });
    await page.signUp();
    const one = await page.client.createProject('one');
    const two = await page.client.createProject('two');
    const spend = (project: { id: string }, text: string) =>
      page.client.runInProject(project.id, `run-${crypto.randomUUID()}`, {
        capability: TEXT_ECHO,
        request: { text },
      });
    return { page, one, two, spend };
  };

  it('counts what the account used in its other projects', async () => {
    const { page, one, two, spend } = await member({ account: { units: 12, runs: 50 } });
    await spend(one, 'abc');
    await page.load(`#/projects/${one.id}`);
    await showing('9 of 12 characters left');
    await spend(two, 'abcdefg');
    await page.load();
    await showing('2 of 12 characters left');
    expect(main()).toContain('Your account used 10 of 12 over all its projects');
    expect(main()).toContain('Your account started 2 of 50 runs today');
    await spend(two, 'ab');
    await page.load();
    await showing('0 of 12 characters left');
    expect(main()).toContain('Your account used all it may today');
  });

  it('is nothing once the account started all its runs, whatever they used', async () => {
    const page = await browser({
      clock,
      memberCeilings: { account: { runs: 1 } },
      admission: memberRunCap(100, { perAccount: 1 }),
    });
    await page.signUp();
    const { id } = await page.client.createProject('one');
    await page.load(`#/projects/${id}/playground`);
    await showing('Edit as JSON');
    button('Run').click();
    await showing(/Answer.*hello/);
    button('Run').click();
    await showing(
      /Not started.*Your account started the one run.*limit of the day.*after 00:00 UTC/,
    );
    await go(`#/projects/${id}`, `0 of ${PROJECT_DAY} characters left`);
    expect(main()).toContain('Your account started all the runs it may today');
    expect(main()).toContain('Your account started 1 of 1 run today');
  });

  it('says when the capacity everyone shares is used up, also to a project that ran nothing', async () => {
    const { page, one, two, spend } = await member({ shared: { units: 5 } });
    await page.load(`#/projects/${two.id}`);
    await showing('Get your first answer');
    expect(main()).not.toContain('used up');
    await spend(one, 'hello');
    await page.load(`#/projects/${one.id}`);
    await showing(`0 of ${PROJECT_DAY} characters left`);
    expect(main()).toContain('The capacity everyone shares is used up for today');
    await go(`#/projects/${two.id}`, /Get your first answer/);
    expect(main()).toMatch(/The capacity everyone shares is used up for today.*00:00 UTC/);
  });

  it('is the project alone where nothing else bounds it', async () => {
    const { page, one, spend } = await member(undefined);
    await spend(one, 'hello');
    await page.load(`#/projects/${one.id}`);
    await showing(`${day(MEMBER_LIMITS.dailyUnitLimit - 5)} of ${PROJECT_DAY} characters left`);
    expect(main()).not.toContain('Your account');
  });

  it('is shown in the guide in the shape of a real answer', async () => {
    const { page, one, spend } = await member({ account: { units: 12, runs: 50 } });
    await spend(one, 'hello');
    const real = await page.client.projectUsage(one.id);
    const shape = (value: unknown): unknown =>
      value !== null && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([key, entry]) => [key, shape(entry)]),
          )
        : Array.isArray(value)
          ? 'list'
          : typeof value;
    expect(shape(JSON.parse(usageBody(TEXT_ECHO)))).toEqual(shape(real));
  });
});
