import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { createStandaloneHost, type ICapability } from '@robota-sdk/agent-platform';
import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { serveFetch } from '@robota-sdk/agent-platform/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ICapabilityGuide, ICapabilityLanding, ICodeSample } from '../guides.js';
import {
  createAgentRunCapability,
  createAgentTurnCapability,
  fixtureAgentRun,
  fixtureAgentTurn,
} from '../index.js';

const run = promisify(execFile);
const MODELS = { models: ['a'], defaultModel: 'a' };
const agentRun = createAgentRunCapability(MODELS);
const agentTurn = createAgentTurnCapability(MODELS);
const guideOf = (capability: ICapability<never>) =>
  capability.describe().guide as unknown as ICapabilityGuide;
const guide = guideOf(agentRun as ICapability<never>);
const turnGuide = guideOf(agentTurn as ICapability<never>);
const landing = agentRun.describe().landing as ICapabilityLanding;

const codesOf = (parts: { code?: ICodeSample[] }[]): ICodeSample[] =>
  parts.flatMap((part) => part.code ?? []);
const everySample = [
  ...codesOf(guide.steps),
  ...codesOf(turnGuide.steps),
  ...landing.exchange,
  ...codesOf(landing.points),
];
const sample = (codes: ICodeSample[], title: string): string => {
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

async function works(command: string): Promise<boolean> {
  return run(command, ['--version']).then(
    () => true,
    () => false,
  );
}
const python = await works('python3');
const shell =
  process.platform !== 'win32' && (await works('bash')) && (await works('curl')) ? 'bash' : '';

describe('what the agent capabilities say about themselves', () => {
  let server: Server;
  let api: string;
  let key: string;
  let client: PlatformClient;
  let folder: string;

  beforeAll(async () => {
    const host = createStandaloneHost({
      capabilities: [fixtureAgentRun(), fixtureAgentTurn()],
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

  const env = () => ({ ...process.env, ROBOTA_API_KEY: key });
  const filled = (source: string) =>
    source.replaceAll('{{api}}', api).replaceAll('{{key}}', '$ROBOTA_API_KEY');
  const program = async (command: string, file: string, source: string) => {
    const path = join(folder, file);
    writeFileSync(path, filled(source));
    return run(command, [path], { env: env() });
  };
  const bash = (source: string, extra: Record<string, string> = {}) =>
    run(shell, ['-c', filled(source)], { env: { ...env(), ...extra } });

  it('gives a JavaScript program that serves its own tool as it stands', async () => {
    const source = sample(codesOf(guide.steps), 'agent.mjs');
    const { stdout } = await program(process.execPath, 'agent.mjs', source);
    // The fixture agent calls the tool and repeats what it returned.
    expect(stdout).toContain('find_order says:');
    expect(stdout).toContain('"status":"shipped"');
  });

  it.skipIf(!python)('gives the same program in Python', async () => {
    const source = sample(codesOf(guide.steps), 'agent.py');
    const { stdout } = await program('python3', 'agent.py', source);
    expect(stdout).toContain('find_order says:');
    expect(stdout).toContain('"status":"shipped"');
  });

  it('prints the refusal when the key is wrong, in both programs', async () => {
    const wrong = { env: { ...process.env, ROBOTA_API_KEY: 'sk_wrong' } };
    const codes = codesOf(guide.steps);
    writeFileSync(join(folder, 'wrong.mjs'), filled(sample(codes, 'agent.mjs')));
    await expect(run(process.execPath, [join(folder, 'wrong.mjs')], wrong)).rejects.toThrow(
      /unauthenticated/,
    );
    if (!python) return;
    writeFileSync(join(folder, 'wrong.py'), filled(sample(codes, 'agent.py')));
    await expect(run('python3', [join(folder, 'wrong.py')], wrong)).rejects.toThrow(
      /unauthenticated/,
    );
  });

  it.skipIf(!shell)('gives shell commands that submit, read and continue a run', async () => {
    const codes = codesOf(guide.steps);
    const { stdout } = await bash(`${sample(codes, 'Submit')} -s -o /dev/null && echo "$RUN"`);
    const id = stdout.trim();
    await client.waitForRun(id);
    const read = JSON.parse((await bash(sample(codes, 'Read'), { RUN: id })).stdout) as object;
    expect(read).toMatchObject({ id, status: 'succeeded' });
    expectWithin(JSON.parse(sample(codes, 'The finished run, shortened')), read);

    await bash(sample(codes, 'A follow-up question'), { RUN: id });
    expect(await client.waitForRun(`${id}-next`)).toMatchObject({
      status: 'succeeded',
      previousRunId: id,
    });
  });

  it.skipIf(!shell)('shows a landing exchange and a single turn that are real', async () => {
    await bash(sample(landing.exchange, 'You send'));
    expectWithin(
      JSON.parse(sample(landing.exchange, 'You read')),
      await client.waitForRun('run-0001'),
    );
    const codes = codesOf(turnGuide.steps);
    const { stdout } = await bash(`${sample(codes, 'Submit')} -s -o /dev/null && echo "$RUN"`);
    expectWithin(
      JSON.parse(sample(codes, 'The finished run, shortened')),
      await client.waitForRun(stdout.trim()),
    );
  });

  it('shows requests and answers the capability accepts', () => {
    const context = { projectId: 'p_test', connections: [{ name: 'catalog', kind: 'mcp' }] };
    for (const code of everySample.filter(({ language }) => language === 'json')) {
      const value = JSON.parse(code.source) as { capability?: string; request?: unknown };
      if (value.capability) void agentRun.normalize(value.request, context);
    }
    const codes = codesOf(guide.steps);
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

  it('names only failure reasons the code can give', () => {
    const sources = ['model-failure', 'mcp-tools', 'agent-loop', 'length-bound']
      .map((name) => readFileSync(new URL(`../${name}.ts`, import.meta.url), 'utf8'))
      .join('\n');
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
