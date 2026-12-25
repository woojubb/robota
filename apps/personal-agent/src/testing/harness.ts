/**
 * Start the personal agent's local mode against a scripted model in a disposable state directory,
 * and talk to it over its HTTP API the way a script or a remote app would.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createConnectedWebSearchTool } from '../connectors/tools.js';

import { loadConfig, saveConfig } from '../settings/config.js';
import { startLocalMode } from '../base/server/local-mode.js';
import { createProviderFromProfile } from '../settings/provider.js';
import { createPersonalCapabilities } from '../compose.js';
import { startScriptedModel } from './scripted-model.js';

import type { ILocalMode } from '../base/server/local-mode.js';
import type { IPersonalCapabilities } from '../compose.js';
import type { IScriptedModel } from './scripted-model.js';
import type { TSleep, TWait } from '../base/host/host.js';
import type { IUnitActivity } from '../base/unit/activity.js';
import { PERSONAL_CONTRIBUTIONS } from '../compose.js';

export interface IHarness {
  readonly stateDir: string;
  readonly model: IScriptedModel;
  readonly local: ILocalMode;
  readonly capabilities: IPersonalCapabilities;
  /** Submit a prompt over the HTTP API and return the SSE events it streamed. */
  submit(prompt: string): Promise<ISubmitResult>;
  /**
   * Submit as a client that answers permission prompts: each one is shown to `decide`, and its
   * answer is sent back. Returns the turn and the prompts that were asked.
   */
  submitAnswering(
    prompt: string,
    decide: (event: IPromptEvent) => boolean,
  ): Promise<ISubmitResult & { prompts: IPromptEvent[] }>;
  get(path: string): Promise<{ status: number; body: unknown }>;
  close(): Promise<void>;
}

export interface IPromptEvent {
  readonly id: string;
  readonly toolName?: string;
  readonly [key: string]: unknown;
}

export interface ISubmitEvent {
  readonly event: string;
  readonly data: unknown;
}

export interface ISubmitResult {
  readonly status: number;
  readonly events: readonly ISubmitEvent[];
  readonly text: string;
}

export function parseSse(raw: string): ISubmitEvent[] {
  const events: ISubmitEvent[] = [];
  for (const block of raw.split('\n\n')) {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (data.length === 0) continue;
    const joined = data.join('\n');
    let parsed: unknown = joined;
    try {
      parsed = JSON.parse(joined);
    } catch {
      // Plain text data stays a string.
    }
    events.push({ event, data: parsed });
  }
  return events;
}

/** What the agent's own requests meet unless a test brings a network: no name resolves, nothing is sent. */
const CLOSED_NETWORK = {
  lookup: async (host: string): Promise<never> => {
    throw new Error(`This test gives the agent no network to resolve ${host}`);
  },
  fetch: async (): Promise<never> => {
    throw new Error('This test gives the agent no network to send a request');
  },
};

export async function startHarness(
  options: {
    gui?: boolean;
    webRoot?: string;
    stateDir?: string;
    browserAllowedHosts?: readonly string[];
    /** The network of the connectors and the notifications; without one they reach nothing. */
    connectorNetwork?: import('../compose.js').IPersonalCapabilityOptions['connectorNetwork'];
    /** Exact hostnames the owner names as reachable although they are loopback or private. */
    connectorAllowedHosts?: readonly string[];
    connectorClientMetadataUrl?: string;
    /** The clock the connectors read a credential's lifetime against. */
    connectorClock?: () => number;
    /** Where the add form looks for services; none unless a test names one. */
    connectorRegistryUrl?: string | null;
    server?: import('../base/server/local-mode.js').IServerExposure;
    guiPort?: number;
    providerManaged?: boolean;
    /** The window the serving provider states for the model, when it states one. */
    contextWindow?: number;
    /** The clock delivery goes by. */
    deliveryClock?: () => Date;
    /** How the time passes that a delivery may take; it never passes unless a test lets it. */
    deliveryWait?: TWait;
    /** Whether the agent's own browser can run, instead of looking for a Chromium on this machine. */
    browserAvailable?: () => boolean;
    /** The connector tools the host verified, instead of the product's own (empty) table. */
    connectorBindingSpecs?: import('../compose.js').IPersonalCapabilityOptions['connectorBindingSpecs'];
    /** What the host can start and what each capability lets a run use, instead of the product's own. */
    taskLaunch?: import('../compose.js').IPersonalCapabilityOptions['taskLaunch'];
    /** A managed unit's admission, shared by the capabilities and the local mode as `main` shares it. */
    activity?: IUnitActivity;
    /** How often the digest is looked at; 0 (the default) only when a test asks. */
    deliveryTickMs?: number;
    /** How a wait for a state lock passes; in real time unless a test decides it. */
    lockSleep?: TSleep;
    /** How long turning a sync off waits for its run; asked for once the run has been told to stop. */
    haltWait?: () => Promise<void>;
    /** How long allowing a tool for case requests waits for its connection; never over unless a test ends it. */
    confirmWait?: import('../compose.js').IPersonalCapabilityOptions['confirmWait'];
  } = {},
): Promise<IHarness> {
  const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), 'personal-agent-'));
  const opened: {
    model?: IScriptedModel;
    capabilities?: IPersonalCapabilities;
    local?: ILocalMode;
  } = {};
  /** Closes what is open, in this order; a folder the caller passed is the caller's to remove. */
  const closing: readonly (() => Promise<void>)[] = [
    async () => opened.capabilities?.dispose(),
    async () => opened.local?.stop(),
    async () => opened.model?.close(),
    async () => {
      if (options.stateDir === undefined) rmSync(stateDir, { recursive: true, force: true });
    },
  ];
  const open = async () => {
    const model = await startScriptedModel();
    opened.model = model;
    // The agent's browser looks for Chromium in this environment, which is not the process's. The tests
    // decide whether to run from the process, so the one variable that points at a Chromium goes along.
    const chromiumOverride = process.env['PERSONAL_AGENT_CHROMIUM'];
    const environment = {
      HOME: stateDir,
      SCRIPTED_KEY: 'scripted-key',
      ...(chromiumOverride !== undefined && { PERSONAL_AGENT_CHROMIUM: chromiumOverride }),
    };
    const profile = {
      type: 'openai',
      model: 'scripted-model',
      baseURL: model.baseURL,
      apiKeyEnv: 'SCRIPTED_KEY',
    };
    // Saved the way `personal-agent configure` saves it, so settings read what this run uses.
    saveConfig(stateDir, { ...loadConfig(stateDir), provider: profile });
    const capabilities = createPersonalCapabilities({
      stateDir,
      environment,
      providerAuthority: {
        managed: options.providerManaged ?? false,
        active: profile,
        ...(options.contextWindow !== undefined && { contextWindow: options.contextWindow }),
      },
      // Goals run when a test asks, never on a timer.
      goalTickMs: 0,
      // So does the digest.
      deliveryTickMs: options.deliveryTickMs ?? 0,
      ...(options.activity !== undefined && { activity: options.activity }),
      ...(options.deliveryClock !== undefined && { deliveryClock: options.deliveryClock }),
      ...(options.browserAvailable !== undefined && { browserAvailable: options.browserAvailable }),
      ...(options.connectorBindingSpecs !== undefined && {
        connectorBindingSpecs: options.connectorBindingSpecs,
      }),
      ...(options.taskLaunch !== undefined && { taskLaunch: options.taskLaunch }),
      ...(options.browserAllowedHosts !== undefined && {
        browserAllowedHosts: options.browserAllowedHosts,
      }),
      lockSleep: options.lockSleep,
      haltWait: options.haltWait,
      connectorClock: options.connectorClock,
      // A case's answer gets the authority it is due however slow the machine is.
      captureWait: () => new Promise<void>(() => undefined),
      // Nor is a delivery given up because the machine is slow.
      deliveryWait: options.deliveryWait ?? (() => new Promise<void>(() => undefined)),
      confirmWait: options.confirmWait ?? (() => new Promise<void>(() => undefined)),
      connectorNetwork: { ...CLOSED_NETWORK, ...options.connectorNetwork },
      connectorRegistryUrl: options.connectorRegistryUrl ?? null,
      ...(options.connectorAllowedHosts !== undefined && {
        connectorAllowedHosts: options.connectorAllowedHosts,
      }),
      ...(options.connectorClientMetadataUrl !== undefined && {
        connectorClientMetadataUrl: options.connectorClientMetadataUrl,
      }),
    });
    opened.capabilities = capabilities;
    const local = await startLocalMode({
      contributions: PERSONAL_CONTRIBUTIONS,
      stateDir,
      provider: createProviderFromProfile(profile, environment),
      model: profile.model,
      tools: capabilities.tools,
      chatTools: [createConnectedWebSearchTool(capabilities.connectors)],
      instructions: capabilities.instructions,
      gui: options.gui ?? false,
      api: capabilities.api,
      landing: capabilities.landing,
      ...(options.activity !== undefined && { activity: options.activity }),
      ...(options.webRoot !== undefined && { webRoot: options.webRoot }),
      ...(options.server !== undefined && { server: options.server }),
      ...(options.guiPort !== undefined && { guiPort: options.guiPort }),
    });
    opened.local = local;
    await capabilities.attach(local.agent, { conversations: local.conversations });
    return { model, capabilities, local };
  };
  const { model, capabilities, local } = await open().catch(async (error: unknown) => {
    // The test is told why the start failed, not what closing the rest came to.
    for (const close of closing) await close().catch(() => undefined);
    throw error;
  });
  const auth = { authorization: `Bearer ${local.httpToken}` };
  /** One turn. With `onPrompt` the client takes the permission prompts, each as the stream brings it. */
  async function takeTurn(
    prompt: string,
    onPrompt?: (event: IPromptEvent) => Promise<void>,
  ): Promise<ISubmitResult> {
    const res = await fetch(`${local.httpUrl}/submit`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, ...(onPrompt !== undefined && { receivePrompts: true }) }),
    });
    const events: ISubmitEvent[] = [];
    const decoder = new TextDecoder();
    let unread = '';
    const read = async (arrived: string): Promise<void> => {
      for (const event of parseSse(arrived)) {
        events.push(event);
        if (event.event === 'permission_request') await onPrompt?.(event.data as IPromptEvent);
      }
    };
    for await (const chunk of res.body ?? []) {
      unread += decoder.decode(chunk, { stream: true });
      const whole = unread.lastIndexOf('\n\n') + 2;
      if (whole < 2) continue;
      const arrived = unread.slice(0, whole);
      unread = unread.slice(whole);
      await read(arrived);
    }
    await read(unread);
    const text = events
      .filter((event) => event.event === 'text_delta')
      .map((event) => {
        const data = event.data as { delta?: string; text?: string } | string;
        return typeof data === 'string' ? data : (data.delta ?? data.text ?? '');
      })
      .join('');
    return { status: res.status, events, text };
  }
  return {
    stateDir,
    model,
    local,
    capabilities,
    submit: (prompt) => takeTurn(prompt),
    async submitAnswering(prompt, decide) {
      const prompts: IPromptEvent[] = [];
      const turn = await takeTurn(prompt, async (event) => {
        prompts.push(event);
        await fetch(`${local.httpUrl}/prompts/${encodeURIComponent(event.id)}`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ result: decide(event) }),
        });
      });
      return { ...turn, prompts };
    },
    async get(path) {
      const res = await fetch(`${local.httpUrl}${path}`, { headers: auth });
      const raw = await res.text();
      let body: unknown = raw;
      try {
        body = JSON.parse(raw);
      } catch {
        // Not JSON.
      }
      return { status: res.status, body };
    },
    async close() {
      for (const close of closing) await close();
    },
  };
}

/** A stand-in for the built GUI: an index page and one asset, enough to test the server around it. */
export function createFixtureWebRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'personal-agent-web-'));
  writeFileSync(
    join(root, 'index.html'),
    '<!doctype html><html><head><title>fixture</title></head><body></body></html>',
  );
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'assets', 'app.js'), 'export {};');
  return root;
}

export interface IApiReply {
  readonly status: number;
  readonly body: unknown;
}

/** Log in with the access code the way a browser does; each call can leave out the cookie or the write header. */
export async function loginClient(started: IHarness) {
  const gui = started.local.gui!;
  const login = await fetch(new URL('/__monitor_login', gui.url), {
    method: 'POST',
    body: new URLSearchParams({ code: gui.accessCode }),
    redirect: 'manual',
  });
  const base = new URL(`${login.headers.get('location')!}api/`, gui.url);
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  return {
    send: async (
      method: string,
      path: string,
      body?: unknown,
      { cookie: withCookie = true, write = true } = {},
    ): Promise<IApiReply> => {
      const response = await fetch(new URL(path, base), {
        method,
        headers: {
          ...(withCookie && { cookie }),
          ...(body !== undefined && { 'content-type': 'application/json' }),
          ...(write && method !== 'GET' && { 'x-robota-api': '1' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json().catch(() => null) };
    },
  };
}
