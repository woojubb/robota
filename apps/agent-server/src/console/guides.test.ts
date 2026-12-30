import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { createStandaloneHost } from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import type { ICode } from '@robota-sdk/agent-platform-console';
import {
  createAgentRunCapability,
  createAgentTurnCapability,
  fixtureAgentRun,
  fixtureAgentTurn,
} from '@robota-sdk/agent-platform-robota';
import sdk from '@robota-sdk/agent-platform-robota/package.json' with { type: 'json' };
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { projectWebLimits } from '../web-offer.js';
import {
  agentRunGuide as guide,
  agentRunLanding as landing,
  agentTurnGuide as turnGuide,
  capabilityDetails,
} from './guides.js';

const run = promisify(execFile);
const MODELS = { models: ['a'], defaultModel: 'a' };
const agentRun = createAgentRunCapability({ ...MODELS, forecast: true, web: 'operator-projects' });
const agentTurn = createAgentTurnCapability(MODELS);

const codesOf = (parts: { code?: ICode[] }[]): ICode[] => parts.flatMap((part) => part.code ?? []);
const everySample = [
  ...codesOf(guide.steps),
  ...codesOf(turnGuide.steps),
  ...landing.exchange,
  ...codesOf(landing.points),
];
const sample = (codes: ICode[], title: string): string => {
  const found = codes.find((code) => code.title === title);
  if (!found) throw new Error(`No sample titled ${title}`);
  return found.source;
};

/** A sample may leave fields out; what it shows must be in the real answer, with the same type. */
function expectWithin(shown: unknown, real: unknown, at = 'run'): void {
  if (Array.isArray(shown)) {
    expect(Array.isArray(real), at).toBe(true);
    shown.forEach((entry, index) =>
      expectWithin(entry, (real as unknown[])[index], `${at}.${index}`),
    );
  } else if (shown !== null && typeof shown === 'object') {
    for (const [key, value] of Object.entries(shown))
      expectWithin(value, (real as Record<string, unknown> | undefined)?.[key], `${at}.${key}`);
  } else expect(typeof real, at).toBe(typeof shown);
}

// The shell samples are POSIX shell. A missing tool fails its test: these samples are what we ship.
const posix = process.platform !== 'win32';
const python = process.platform === 'win32' ? 'python' : 'python3';

describe('Console guidance for the hosted agent capabilities', () => {
  let server: Server;
  let api: string;
  let key: string;
  let client: PlatformClient;
  let folder: string;

  beforeAll(async () => {
    const host = createStandaloneHost({
      capabilities: [fixtureAgentRun(), fixtureAgentTurn()],
      capabilityDetails,
      operatorTokens: ['operator-token-for-guides'],
    });
    server = await serveFetch((request) => host.fetch(request), { port: 0, bind: '127.0.0.1' });
    api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const project = await host.directory.createProject('guides');
    key = (await host.directory.issueKey(project.id, 'reader')).secret;
    client = new PlatformClient({ baseUrl: api, token: key });
    folder = mkdtempSync(join(tmpdir(), 'guide-'));
  });
  afterAll(async () => {
    rmSync(folder, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  });

  // Nothing of the machine reaches a sample. Naming NO_PROXY also keeps Python off the system proxy.
  const env = (apiKey = key) => ({
    PATH: process.env.PATH,
    HOME: folder,
    NO_PROXY: '127.0.0.1',
    ROBOTA_API_KEY: apiKey,
  });
  const filled = (source: string) =>
    source.replaceAll('{{api}}', api).replaceAll('{{key}}', '$ROBOTA_API_KEY');
  const program = async (command: string, file: string, source: string, apiKey?: string) => {
    const path = join(folder, file);
    writeFileSync(path, filled(source));
    return run(command, [path], { env: env(apiKey) });
  };
  // -f: a refused request fails the command instead of passing for an answer.
  const bash = (source: string, extra: Record<string, string> = {}) =>
    run('bash', ['-c', filled(source).replaceAll('curl ', 'curl -fsS ')], {
      env: { ...env(), ...extra },
    });
  /** Runs a Submit sample under an id of the test: its own names the run after the current second. */
  const submit = (codes: ICode[], id: string) => {
    const source = sample(codes, 'Submit');
    const assignment = 'RUN="run-$(date +%s)"';
    expect(source).toContain(assignment);
    return bash(source.replace(assignment, `RUN="${id}"`));
  };

  it('adds guidance to public and project discovery without changing the capabilities', async () => {
    const descriptions = [await client.capabilities(), await client.projectCapabilities()];
    for (const capability of [agentRun, agentTurn]) {
      expect(capability.describe()).not.toHaveProperty('guide');
      expect(capability.describe()).not.toHaveProperty('landing');
      for (const { capabilities } of descriptions) {
        const offer = capabilities.find(({ id }) => id === capability.id);
        expect(offer?.detail).toMatchObject(
          capability === agentRun ? { guide, landing } : { guide: turnGuide },
        );
      }
    }
    expect(guide.steps[7].title).toBe('Decide and resume each call');
  });

  it.runIf(posix)('reads web access with a project key before choosing a tool', async () => {
    const source = sample(codesOf(guide.steps), 'Check web access');
    const { stdout } = await bash(source);
    expect(JSON.parse(stdout)).toMatchObject({
      capabilities: expect.arrayContaining([
        expect.objectContaining({
          id: 'agent.run@1',
          access: {
            web: expect.objectContaining({
              search: { allowed: true, maxPerRun: 8, defaultPerRun: 3 },
            }),
          },
        }),
      ]),
    });
  });

  it('uses one opted-in profile to authorize the published project lookup', () => {
    const codes = codesOf(guide.steps);
    const { request } = JSON.parse(sample(codes, 'Request body for one web search')) as {
      request: unknown;
    };
    const capability = createAgentRunCapability({
      ...MODELS,
      web: 'operator-projects',
      projectWeb: projectWebLimits,
    });
    const config = { webSearch: true, readPage: true, projectWebConsent: true };
    const context = {
      projectId: 'p_test',
      ownerId: 'account',
      connections: [
        {
          kind: 'agent-profile',
          name: 'research',
          config,
        },
      ],
    };
    expect(capability.normalize(request, context)).toMatchObject({
      projectWeb: { profile: 'research', searches: 1, pages: 2 },
    });
    config.projectWebConsent = false;
    expect(() => capability.normalize(request, context)).toThrow(
      expect.objectContaining({ code: 'forbidden' }),
    );
  });

  it('gives a JavaScript program that serves its own tool as it stands', async () => {
    const source = sample(codesOf(guide.steps), 'agent.mjs');
    const { stdout } = await program(process.execPath, 'agent.mjs', source);
    // The fixture agent calls the tool and repeats what it returned.
    expect(stdout).toContain('find_order says:');
    expect(stdout).toContain('"status":"shipped"');
  });

  it('gives the same program in Python', async () => {
    const source = sample(codesOf(guide.steps), 'agent.py');
    const { stdout } = await program(python, 'agent.py', source);
    expect(stdout).toContain('find_order says:');
    expect(stdout).toContain('"status":"shipped"');
  });

  it('prints the refusal when the key is wrong, in both programs', async () => {
    const codes = codesOf(guide.steps);
    await expect(
      program(process.execPath, 'wrong.mjs', sample(codes, 'agent.mjs'), 'sk_wrong'),
    ).rejects.toThrow(/unauthenticated/);
    await expect(
      program(python, 'wrong.py', sample(codes, 'agent.py'), 'sk_wrong'),
    ).rejects.toThrow(/unauthenticated/);
  });

  it.runIf(posix)('gives shell commands that submit, read and continue a run', async () => {
    const codes = codesOf(guide.steps);
    const id = 'shell-agent-run';
    await submit(codes, id);
    expect(await client.waitForRun(id)).toMatchObject({ capability: 'agent.run@1' });
    const read = JSON.parse((await bash(sample(codes, 'Read'), { RUN: id })).stdout) as object;
    expect(read).toMatchObject({ id, status: 'succeeded' });
    expectWithin(JSON.parse(sample(codes, 'The finished run, shortened')), read);

    await bash(sample(codes, 'A follow-up question'), { RUN: id });
    expect(await client.waitForRun(`${id}-next`)).toMatchObject({
      status: 'succeeded',
      previousRunId: id,
    });
  });

  it.runIf(posix)('shows a landing exchange and a single turn that are real', async () => {
    await bash(sample(landing.exchange, 'You send'));
    expectWithin(
      JSON.parse(sample(landing.exchange, 'You read')),
      await client.waitForRun('run-0001'),
    );
    const codes = codesOf(turnGuide.steps);
    await submit(codes, 'shell-agent-turn');
    const turn = await client.waitForRun('shell-agent-turn');
    expect(turn).toMatchObject({ capability: 'agent.turn@1' });
    expectWithin(JSON.parse(sample(codes, 'The finished run, shortened')), turn);
  });

  it('shows requests and answers the capability accepts', () => {
    const context = {
      projectId: 'p_test',
      connections: [
        { name: 'catalog', kind: 'mcp' },
        { name: 'morning', kind: 'agent-profile', config: { weather: true, dailyFortune: true } },
      ],
    };
    for (const code of everySample.filter(({ language }) => language === 'json')) {
      const value = JSON.parse(code.source) as { capability?: string; request?: unknown };
      if (value.capability) void agentRun.normalize(value.request, context);
    }
    const codes = codesOf(guide.steps);
    const saved = JSON.parse(sample(codes, 'Request body for a saved profile')) as {
      request: unknown;
    };
    expect(agentRun.normalize(saved.request, context)).toMatchObject({
      agentProfile: 'morning',
      builtins: { weather: true, dailyFortune: true },
    });
    expect(() => agentRun.normalize(saved.request, { ...context, connections: [] })).toThrow();
    const asked = JSON.parse(sample(codes, 'What the waiting run asks')) as unknown;
    const { answer } = JSON.parse(sample(codes, 'Your decision, posted to /answer')) as {
      answer: unknown;
    };
    expect(agentRun.normalizeAnswer!(answer, asked)).toEqual(answer);

    const points = codesOf(landing.points);
    const { action } = JSON.parse(sample(points, 'The run asks')) as {
      action: { id: string; request: unknown };
    };
    const given = JSON.parse(sample(points, 'You answer')) as { actionId: string; answer: unknown };
    expect(given.actionId).toBe(action.id);
    expect(agentRun.normalizeAnswer!(given.answer, action.request)).toEqual(given.answer);
    const decision = JSON.parse(sample(points, 'Your decision on one call')) as unknown;
    expect(agentRun.normalizeAnswer!({ toolResults: [decision] }, asked)).toBeTruthy();
  });

  it('accepts the saved batch in the application approval example unchanged', () => {
    const body = JSON.parse(sample(codesOf(guide.steps), 'Saved answer for a mixed action')) as {
      actionId: string;
      answer: unknown;
    };
    const asked = {
      toolCalls: [
        { id: 'a', name: 'return_item', arguments: { item: 4 } },
        { id: 'b', name: 'return_item', arguments: { item: 5 } },
        { id: 'c', name: 'catalog__list', server: 'catalog', arguments: {} },
      ],
    };
    expect(body.actionId).toBe('act_returns');
    expect(agentRun.normalizeAnswer!(body.answer, asked)).toEqual(body.answer);
  });

  it('names only failure reasons the deployed capability can give', async () => {
    const { outputFiles } = await build({
      absWorkingDir: import.meta.dirname,
      entryPoints: [sdk.name],
      conditions: ['source'],
      platform: 'node',
      external: Object.keys(sdk.dependencies),
      bundle: true,
      write: false,
    });
    const sources = outputFiles[0].text;
    const named = new Set(JSON.stringify(guide).match(/(?<=agent\.run\/)[a-z-]+/g));
    expect(named.size).toBeGreaterThan(3);
    for (const reason of named) expect(sources, reason).toContain(reason);
  });

  it('marks required fields that its example fills', () => {
    for (const capability of [agentRun, agentTurn]) {
      const { required, example } = capability.describe() as {
        required: string[];
        example: Record<string, unknown>;
      };
      expect(Object.keys(example)).toEqual(expect.arrayContaining(required));
    }
  });

  it('keeps code within the width of the page, and on the landing page of its panel', () => {
    for (const { source } of [...landing.exchange, ...codesOf(landing.points)])
      for (const line of source.replaceAll('{{api}}', 'https://api.example.com').split('\n'))
        expect(line.length, line).toBeLessThanOrEqual(58);
    for (const { title, language, source } of everySample)
      for (const line of source.split('\n'))
        expect(line.length, `${title ?? language}: ${line}`).toBeLessThanOrEqual(90);
  });
});
