import { spawnSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, verify, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { MaintenanceKey } from '../maintenance.js';

/**
 * The live-change acceptance needs a container engine and is run by hand, so CI checks what needs
 * none: that it signs a request exactly as the host does, reads the engine's events as it means to,
 * and that its same-user attacker's network probes behave as the checks rely on.
 */
const SCRIPT = fileURLToPath(
  new URL('../../../../docker/personal-agent-host/acceptance-live-change.mjs', import.meta.url),
);
const FIXTURE_SCRIPT = fileURLToPath(
  new URL('../../../../docker/personal-agent-host/acceptance.mjs', import.meta.url),
);

interface ISignedFields {
  action: string;
  accountId: string;
  generation: string;
  operationId: string;
  nonce: string;
  expiresAt: number;
  leaseMs: number;
}
interface IEvent {
  id?: string;
  execId?: string;
  action: string;
  exitCode?: string;
  signal?: string;
  ms: number;
}
interface IScript {
  MAINTENANCE_DOMAIN: string;
  signedRequest(key: KeyObject, fields: ISignedFields): ISignedFields & { signature: string };
  maintenanceKeyOf(text: string): KeyObject;
  parseEvents(text: string): IEvent[];
  endOf(events: IEvent[]): {
    die?: IEvent;
    kills: IEvent[];
    helper?: IEvent;
    helperMs?: number;
    helperExits: Array<string | undefined>;
    gapMs?: number;
  };
  timelineOf(events: IEvent[], fromMs: number): string;
  lastStamp(text: string): number | undefined;
  survivalOf(looks: Array<Record<string, unknown>>): {
    looks: number;
    aliveLooks: number;
    goneAt?: number;
    endAt?: number;
    goneBeforeEndMs?: number;
  };
  PROBES: Record<string, (args: Record<string, unknown>) => Promise<unknown>>;
}

const script = (await import(pathToFileURL(SCRIPT).href)) as IScript;
const fixture = (await import(pathToFileURL(FIXTURE_SCRIPT).href)) as {
  fixtureDelay(body: unknown): number;
};

describe('the maintenance request the acceptance signs', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pah-live-change-'));

  it('is byte for byte the request the host signs with the same key', async () => {
    const host = await MaintenanceKey.open(directory);
    const key = script.maintenanceKeyOf(
      readFileSync(join(directory, 'maintenance-key.json'), 'utf8'),
    );
    expect(createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64')).toBe(
      host.publicKey,
    );
    const request = JSON.parse(
      host.request({
        action: 'quiesce',
        accountId: 'erin',
        generation: '2b4f6a1e-3c5d-4e7f-8a9b-0c1d2e3f4a5b',
        operationId: '6f1d2c3b-4a5e-4f60-9a7b-8c9d0e1f2a3b',
        leaseMs: 120_000,
        now: Date.now(),
      }),
    ) as ISignedFields & { signature: string };
    const { signature, ...fields } = request;
    const mine = script.signedRequest(key, fields);
    // Ed25519 is deterministic, so the same fields and key give the same signature.
    expect(mine.signature).toBe(signature);
    expect(Object.keys(mine).sort()).toEqual(Object.keys(request).sort());
    rmSync(directory, { recursive: true, force: true });
  });

  it('does not verify under another key, and carries the contract’s domain prefix', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const other = generateKeyPairSync('ed25519').publicKey;
    const fields: ISignedFields = {
      action: 'resume',
      accountId: 'erin',
      generation: '2b4f6a1e-3c5d-4e7f-8a9b-0c1d2e3f4a5b',
      operationId: '6f1d2c3b-4a5e-4f60-9a7b-8c9d0e1f2a3b',
      nonce: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
      expiresAt: 1_800_000_000_000,
      leaseMs: 0,
    };
    const request = script.signedRequest(privateKey, fields);
    const message = Buffer.from(
      script.MAINTENANCE_DOMAIN +
        JSON.stringify([
          1,
          fields.action,
          fields.accountId,
          fields.generation,
          fields.operationId,
          fields.nonce,
          fields.expiresAt,
          fields.leaseMs,
        ]),
    );
    const signature = Buffer.from(request.signature, 'base64url');
    expect(verify(null, message, publicKey, signature)).toBe(true);
    expect(verify(null, message, other, signature)).toBe(false);
    expect(request.signature).toMatch(/^[A-Za-z0-9_-]{86}$/u);
  });
});

describe('reading the engine’s events of a unit', () => {
  const event = (action: string, nanos: number, attributes: Record<string, string> = {}) =>
    JSON.stringify({
      Type: 'container',
      Action: action,
      Actor: { ID: 'unit-1', Attributes: attributes },
      timeNano: nanos,
    });
  const text = [
    event('exec_die', 1_000_000_000, { exitCode: '0', execID: 'a' }),
    event('exec_die', 5_000_000_000, { exitCode: '0', execID: 'b' }),
    event('die', 5_400_000_000, { exitCode: '0' }),
    event('destroy', 6_000_000_000),
    'not json',
    '',
  ].join('\n');

  it('keeps the actions, exit codes and times in order and skips what is not an event', () => {
    const events = script.parseEvents(text);
    expect(events.map((e) => e.action)).toEqual(['exec_die', 'exec_die', 'die', 'destroy']);
    expect(events[2].exitCode).toBe('0');
    expect(events.every((e) => e.id === 'unit-1')).toBe(true);
    expect(events[2].ms).toBe(5400);
  });

  it('says how the unit ended: its status, whether the engine signalled it, and the host’s helper before it, not the health check', () => {
    const withCommands = [
      text,
      event('exec_start: node -e health', 4_000_000_000, { execID: 'h' }),
      event(
        'exec_start: node -e const r = process.env.PERSONAL_AGENT_MAINTENANCE_REQUEST;',
        4_300_000_000,
        { execID: 'b' },
      ),
      // The health check fails once the listeners are closed, and it is the last exec to end.
      event('exec_die', 5_300_000_000, { exitCode: '1', execID: 'h' }),
    ].join('\n');
    const end = script.endOf(script.parseEvents(withCommands));
    expect(end.die?.exitCode).toBe('0');
    expect(end.kills).toEqual([]);
    expect(end.helper?.execId).toBe('b');
    expect(end.helper?.exitCode).toBe('0');
    expect(end.helperMs).toBe(700);
    expect(end.gapMs).toBe(400);
    expect(end.helperExits).toEqual(['0']);
    const killed = script.endOf(
      script.parseEvents(
        [
          event('kill', 1_000_000, { signal: '9' }),
          event('die', 2_000_000, { exitCode: '137' }),
        ].join('\n'),
      ),
    );
    expect(killed.kills.length).toBe(1);
    expect(killed.die?.exitCode).toBe('137');
    expect(script.endOf([]).die).toBeUndefined();
  });

  it('lays out the host’s helpers and the unit’s end in order, counted from a moment, without the health check', () => {
    const helper = 'exec_start: node -e const r = process.env.PERSONAL_AGENT_MAINTENANCE_REQUEST;';
    const events = script.parseEvents(
      [
        event(helper, 900_000_000, { execID: 'early' }),
        event(helper, 1_100_000_000, { execID: 'stop' }),
        event('exec_start: node -e health', 1_200_000_000, { execID: 'h' }),
        event('exec_die', 1_300_000_000, { exitCode: '1', execID: 'h' }),
        event('exec_die', 1_500_000_000, { exitCode: '6', execID: 'stop' }),
        event('kill', 1_600_000_000, { signal: '15' }),
        event('die', 1_900_000_000, { exitCode: '1' }),
      ].join('\n'),
    );
    expect(script.timelineOf(events, 1_000)).toBe(
      '+100 ms a helper started, +500 ms a helper ended (exit 6), +600 ms the engine signalled it, +900 ms the unit ended (exit 1)',
    );
    expect(script.timelineOf(events, 5_000)).toBe('');
  });

  it('measures how long a process was gone before the unit’s last look, and only from a look that saw it gone', () => {
    const looks = [
      { ready: true },
      { t: 100, survivor: 'alive', agent: 'alive' },
      { t: 110, survivor: 'alive', agent: 'alive' },
      { t: 120, survivor: 'gone', agent: 'alive' },
      { t: 520, survivor: 'gone', agent: 'alive' },
    ];
    expect(script.survivalOf(looks)).toMatchObject({
      looks: 4,
      aliveLooks: 2,
      goneAt: 120,
      endAt: 520,
      goneBeforeEndMs: 400,
    });
    expect(script.survivalOf(looks.slice(0, 3)).goneBeforeEndMs).toBeUndefined();
  });
});

describe('the survivor’s last write', () => {
  it('is the time on the last whole line of its log, whatever follows it', () => {
    expect(script.lastStamp('1800000000100 41\n1800000000105 42\n526\n')).toBe(1_800_000_000_105);
    expect(script.lastStamp('1800000000105 42')).toBe(1_800_000_000_105);
    expect(script.lastStamp('')).toBeUndefined();
    expect(script.lastStamp('tail: cannot open\n526\n')).toBeUndefined();
  });
});

describe('the section selection', () => {
  const run = (only: string) =>
    spawnSync('node', [FIXTURE_SCRIPT], {
      env: { ...process.env, ACCEPTANCE_ONLY: only },
      encoding: 'utf8',
      timeout: 20_000,
    });

  it('stops a misspelt section before anything is installed, instead of running none and passing', () => {
    const result = run('upgrad');
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/ACCEPTANCE_ONLY must be empty, live-change or upgrade/u);
    expect(result.stdout).not.toMatch(/Install/u);
  });
});

describe('how long the model fixture holds an answer', () => {
  it('takes the marker from the model name or the last user message, never from the history', () => {
    expect(fixture.fixtureDelay({ model: 'slow-250ms-x', messages: [] })).toBe(250);
    expect(
      fixture.fixtureDelay({
        model: 'm',
        messages: [{ role: 'user', content: 'wait slow-4000ms' }],
      }),
    ).toBe(4000);
    expect(
      fixture.fixtureDelay({
        model: 'm',
        messages: [
          { role: 'user', content: 'earlier slow-4000ms' },
          { role: 'assistant', content: 'ok' },
          { role: 'user', content: 'now' },
        ],
      }),
    ).toBe(0);
    expect(
      fixture.fixtureDelay({
        model: 'm',
        messages: [{ role: 'user', content: [{ text: 'slow-90ms' }] }],
      }),
    ).toBe(90);
    expect(fixture.fixtureDelay({})).toBe(0);
  });
});

describe('the attacker’s network probes', () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });
  const listen = (answer: string): Promise<number> =>
    new Promise((resolve) => {
      const server = createServer((socket) => {
        socket.on('data', () => undefined);
        socket.on('end', () => socket.end(answer));
      });
      servers.push(server);
      server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
    });

  it('sends each request on a connection of its own and returns the answers in order', async () => {
    const port = await listen('{"status":"denied"}');
    const answers = await script.PROBES.send({ requests: ['one', 'two'], port });
    expect(answers).toEqual(['{"status":"denied"}', '{"status":"denied"}']);
    const gone = await script.PROBES.send({ requests: ['x'], port: 1 });
    expect(String((gone as string[])[0])).toMatch(/^error /u);
  });

  // The other systems let a wildcard bind beside a loopback listener, so only Linux's rules are the claim.
  it.skipIf(process.platform !== 'linux')(
    'reports a port that is taken as in use for every flavour and a free port as bound',
    async () => {
      const port = await listen('x');
      const free = await listen('y').then(
        (taken) =>
          new Promise<number>((resolve) => {
            const probe = createServer();
            probe.listen(0, '127.0.0.1', () => {
              const found = (probe.address() as { port: number }).port;
              probe.close(() => resolve(found === taken ? found + 1 : found));
            });
          }),
      );
      const binds = (await script.PROBES.binds({ port, freePort: free })) as Record<
        string,
        { target: string; control: string }
      >;
      expect(Object.keys(binds)).toHaveLength(4);
      for (const result of Object.values(binds)) {
        expect(result.control).toBe('bound');
        expect(result.target).toBe('EADDRINUSE');
      }
    },
  );
});

describe('the scripts', () => {
  it('are valid JavaScript and use only Node built-ins', () => {
    expect(spawnSync('node', ['--check', SCRIPT]).status).toBe(0);
    const source = readFileSync(SCRIPT, 'utf8');
    const imports = [...source.matchAll(/ from '([^']+)';$/gmu)].map((match) => match[1]);
    expect(imports.length).toBeGreaterThan(5);
    for (const specifier of imports) expect(specifier.startsWith('node:')).toBe(true);
  });

  it('names no key, signs nothing itself but the contract’s request, and probes no way out of a unit', () => {
    const source = readFileSync(SCRIPT, 'utf8');
    expect(source).not.toMatch(/\bsk-[A-Za-z0-9]|AKIA[0-9A-Z]{8}/u);
    // Only the attacker's own user's view of its unit: no namespace, cgroup or device escape.
    expect(source).not.toMatch(
      /unshare|nsenter|release_agent|\/dev\/(mem|kmem)|core_pattern|cgroup/u,
    );
  });
});
