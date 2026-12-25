/**
 * A stdio MCP server is a program a repository may configure. In secure mode it runs in its own
 * session, its close ends everything it started, and when this process dies without running any
 * code (SIGKILL) the server ends on stdin EOF, as the MCP stdio convention requires. In plain mode it
 * runs exactly as before, in this process's group.
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { enableOwnChildSessions } from '@robota-sdk/agent-core/node';
import { openChildBeacon, resetChildSessionsForTesting } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { MCPDefinitionRegistry } from '../definition/registry.js';
import { MCPActivationAdmissionService } from '../mcp-activation.js';
import { createStdioAdapter } from '../node/stdio.js';
import { MCPStdioTransport } from '../node/stdio-transport.js';

import type { IChildBeacon } from '@robota-sdk/agent-core/testing';

const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/**
 * Not MCP servers: the transport only starts and stops the program, and these cases are about that.
 * `eof` ends when its input ends, as the MCP stdio convention requires; `group` starts a second
 * program and does not, so its close has to end it by signal.
 */
const STUBS = {
  eof: (program: string): string =>
    `process.stdin.on('end', () => process.exit(0)).resume();${program}`,
  group: (program: string): string =>
    `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(program)}], { stdio: 'ignore' });${program}`,
};

let root: string;
let beacon: IChildBeacon;

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-stdio-session-')));
  beacon = await openChildBeacon();
  // A close waits for the server on this clock, which only the test moves.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(async () => {
  vi.useRealTimers();
  resetChildSessionsForTesting();
  await beacon.close();
  rmSync(root, { recursive: true, force: true });
});

function writeStub(kind: keyof typeof STUBS): string {
  const stub = join(root, `${kind}.cjs`);
  writeFileSync(stub, STUBS[kind](beacon.program));
  return stub;
}

/**
 * Whether `pid`, a process that runs, leads a process group. A group's id is the pid of its leader, so
 * a group of this number exists only if it does.
 */
function leadsGroup(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function transportFor(kind: keyof typeof STUBS): Promise<MCPStdioTransport> {
  const stub = writeStub(kind);
  const definition = {
    name: 'stub',
    source: 'project' as const,
    origin: 'stub',
    transport: 'stdio' as const,
    command: process.execPath,
    args: [stub],
    unsetVariables: [],
  };
  const request = new MCPDefinitionRegistry(
    [
      {
        name: 'stub',
        source: 'project',
        origin: 'stub',
        status: 'resolved',
        definition,
        shadowed: [],
      },
    ],
    { workspace: { repositoryKey: root, trustState: 'trusted', generation: 1 } },
  ).list()[0];
  if (request === undefined) throw new Error('missing request');
  const service = new MCPActivationAdmissionService();
  service.approve(request);
  const adapter = createStdioAdapter({
    admission: service,
    authority: {
      allowedRoot: root,
      generation: '1',
      executables: [{ command: process.execPath, args: [[stub]] }],
      environment: { HOME: root },
    },
  });
  const admission = await adapter.admit({ definition, activation: request });
  if (!admission.ok) throw new Error(`admission failed: ${admission.reason}`);
  const transport = adapter.construct(admission.admitted);
  if (!(transport instanceof MCPStdioTransport)) throw new Error('wrong transport');
  return transport;
}

// Process groups and sessions are POSIX: Windows has neither.
describe.skipIf(process.platform === 'win32')('a stdio MCP server and the terminal session', () => {
  it('runs in this process group in plain mode, as before (guard)', async () => {
    const transport = await transportFor('eof');
    await transport.start();
    const server = await beacon.next();

    expect(leadsGroup(server.pid)).toBe(false);

    await transport.close();
  });

  it('leads its own session and group in secure mode', async () => {
    enableOwnChildSessions();
    const transport = await transportFor('eof');
    await transport.start();
    const server = await beacon.next();

    expect(leadsGroup(server.pid)).toBe(true);

    await transport.close();
  });

  it('ends everything the server started when it is closed in secure mode', async () => {
    enableOwnChildSessions();
    const transport = await transportFor('group');
    await transport.start();
    const started = [await beacon.next(), await beacon.next()];

    const closed = transport.close();
    vi.advanceTimersToNextTimer(); // the time a server has to end once its input has ended

    await closed;
    await Promise.all(started.map(({ gone }) => gone));
  });

  it('ends on stdin EOF when this process is SIGKILLed in secure mode (guard)', async () => {
    const here = (path: string): string =>
      JSON.stringify(pathToFileURL(fileURLToPath(new URL(path, import.meta.url))).href);
    const script = [
      "import { enableOwnChildSessions } from '@robota-sdk/agent-core/node';",
      `import { MCPDefinitionRegistry } from ${here('../definition/registry.ts')};`,
      `import { MCPActivationAdmissionService } from ${here('../mcp-activation.ts')};`,
      `import { createStdioAdapter } from ${here('../node/stdio.ts')};`,
      'enableOwnChildSessions();',
      `const root = ${JSON.stringify(root)};`,
      `const args = [${JSON.stringify(writeStub('eof'))}];`,
      "const definition = { name: 'stub', source: 'project', origin: 'stub', transport: 'stdio', command: process.execPath, args, unsetVariables: [] };",
      "const request = new MCPDefinitionRegistry([{ name: 'stub', source: 'project', origin: 'stub', status: 'resolved', definition, shadowed: [] }], { workspace: { repositoryKey: root, trustState: 'trusted', generation: 1 } }).list()[0];",
      'const service = new MCPActivationAdmissionService();',
      'service.approve(request);',
      "const adapter = createStdioAdapter({ admission: service, authority: { allowedRoot: root, generation: '1', executables: [{ command: process.execPath, args: [args] }], environment: { HOME: root } } });",
      'const admission = await adapter.admit({ definition, activation: request });',
      'await adapter.construct(admission.admitted).start();',
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const parent = spawn(
      process.execPath,
      ['--conditions=source', '--import', tsx, '--input-type=module', '-e', script],
      {
        cwd: fileURLToPath(new URL('../..', import.meta.url)),
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    onTestFinished(() => void parent.kill('SIGKILL'));
    let stderr = '';
    parent.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    const server = await Promise.race([
      beacon.next(),
      once(parent, 'close').then(() => {
        throw new Error(`the parent never started the server: ${stderr}`);
      }),
    ]);
    expect(leadsGroup(server.pid)).toBe(true);

    parent.kill('SIGKILL');

    await server.gone;
  });
});
