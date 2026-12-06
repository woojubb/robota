import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { adminPaths } from '../admin/paths.js';
import { adminDownload, adminRequest, adminUpload, UnreachableError } from '../admin/client.js';
import { EXIT, exitCodeFor } from '../admin/protocol.js';
import type { IProviderOperation } from '../accounts/provider-operation.js';
import type {
  IAccountView,
  IChangeProviderInput,
  IHealthReport,
  IProviderOperationDrain,
  IRestoreResult,
  IStatusReport,
  IUpgradeResult,
} from '../control-plane.js';
import { errorMessage, HostError } from '../errors.js';
import {
  formatAccount,
  formatHealth,
  formatList,
  formatRestore,
  formatStatus,
  formatUpgrade,
} from './format.js';
import { type ICliIo, readAll, readHidden, readLine } from './io.js';

export const USAGE = `Usage: personal-agent-host <command>

Commands:
  serve                       Run the control plane (see the guide for the required settings)
  check-config                Validate the environment
  add <id> --provider <type>  Add an account. The model key is read from stdin, or asked for
                              on a terminal without echo; it is never an argument.
      [--release <name@version>] [--model <name>] [--base-url <url>] [--backend container|vm]
                              (the host's own backend when not given)
      [--key-source account|operator|none]
      [--memory-mb <n>] [--cpus <n>] [--pids <n>]
  suspend <id>                Stop an account's unit and keep its state
  resume <id>                 Start a suspended account again
  delete <id> [--confirm <id>]
                              Remove an account and its state; the id must be typed back
  access-code <id>            Print the account's access code
  upgrade <id> | --all        Move accounts to the unit image now configured; each new image
                              is proven healthy first, else the previous one is restored
  set-release <id> --release <name@version> --expected-revision <UUID|legacy>
  rollback-release <id> --expected-revision <UUID>
  set-provider <id> --model <name> [--provider <type>] [--base-url <url> | --default-base-url]
                              Check and change an existing account's provider and model. A running
                              unit first finishes its admitted work. A change of the model alone
                              waits for that, up to --wait seconds (default 300); any other change
                              is refused with exit 7 while work is in flight. Interrupting the wait
                              (SIGINT, SIGTERM) cancels the change and exits 130 or 143.
      [--replace-key]         Read a replacement account key from stdin or a hidden prompt
      [--wait <seconds>]      How long a model-only change waits for the unit to settle (0 to 3600)
  backup <id> > file          Write a consistent copy of an account's state to stdout (the unit is
                              stopped for a moment). The file holds the access code and connector
                              tokens, not the model key: keep it like a secret.
  restore <id> < file         Replace an account's state with a backup read from stdin; the archive
      [--from-other-account]  is checked first and the previous state is put back on any failure.
                              A backup of another account needs --from-other-account.
  list | show <id> | status   Inspect accounts and the host
  health                      Exit 0 only when the guard is verified, the routes are current and every
                              active account's unit is running, healthy and on its recorded image;
                              otherwise exit 6 with one line per problem. For a monitor or a timer.

Options: --json prints the machine-readable result. The state directory comes from
PERSONAL_AGENT_HOST_STATE_DIR.

Exit codes: 0 done, 1 failed, 2 usage, 3 refused, 4 no such account, 5 control plane not reachable,
6 health found a problem, 7 the unit still has work in flight (nothing changed; retry later),
8 the unit's image cannot take a live change (upgrade the account's image), 9 the unit refused the
change (held by another operation: retry in two minutes; or the request was rejected: see the
message), 130 and 143 a change cancelled by SIGINT or SIGTERM.
`;

/** Set by the installed wrapper when the operator's own stdout is a terminal. */
export const OUTER_STDOUT_TTY = 'PERSONAL_AGENT_HOST_STDOUT_TTY';

class UsageError extends Error {}

/** The conventional exit statuses of a process that was told to stop. */
const INTERRUPTS = { SIGINT: 130, SIGTERM: 143 } as const;
type InterruptName = keyof typeof INTERRUPTS;

class Interrupted extends Error {
  constructor(readonly signal: InterruptName) {
    super(`Interrupted by ${signal}; the model change was cancelled`);
  }
}

const CLIENT_COMMANDS = [
  'add',
  'suspend',
  'resume',
  'delete',
  'access-code',
  'upgrade',
  'set-release',
  'rollback-release',
  'set-provider',
  'backup',
  'restore',
  'list',
  'show',
  'status',
  'health',
] as const;
type ClientCommand = (typeof CLIENT_COMMANDS)[number];

export function isClientCommand(value: string | undefined): value is ClientCommand {
  return CLIENT_COMMANDS.includes(value as ClientCommand);
}

const OPTIONS = {
  json: { type: 'boolean' },
  provider: { type: 'string' },
  model: { type: 'string' },
  release: { type: 'string' },
  'expected-revision': { type: 'string' },
  'base-url': { type: 'string' },
  'default-base-url': { type: 'boolean' },
  'replace-key': { type: 'boolean' },
  wait: { type: 'string' },
  backend: { type: 'string' },
  'key-source': { type: 'string' },
  'memory-mb': { type: 'string' },
  cpus: { type: 'string' },
  pids: { type: 'string' },
  confirm: { type: 'string' },
  all: { type: 'boolean' },
  'from-other-account': { type: 'boolean' },
} as const;

const ALLOWED: Record<ClientCommand, readonly string[]> = {
  add: [
    'json',
    'provider',
    'release',
    'model',
    'base-url',
    'backend',
    'key-source',
    'memory-mb',
    'cpus',
    'pids',
  ],
  delete: ['json', 'confirm'],
  suspend: ['json'],
  resume: ['json'],
  'access-code': ['json'],
  upgrade: ['json', 'all'],
  'set-release': ['json', 'release', 'expected-revision'],
  'rollback-release': ['json', 'expected-revision'],
  'set-provider': [
    'json',
    'provider',
    'model',
    'base-url',
    'default-base-url',
    'replace-key',
    'wait',
  ],
  backup: [],
  restore: ['json', 'from-other-account'],
  list: ['json'],
  show: ['json'],
  status: ['json'],
  health: ['json'],
};

const NEEDS_ID: ReadonlySet<ClientCommand> = new Set<ClientCommand>([
  'add',
  'suspend',
  'resume',
  'delete',
  'access-code',
  'set-release',
  'rollback-release',
  'set-provider',
  'backup',
  'restore',
  'show',
]);

function parse(command: ClientCommand, args: string[]) {
  // A key on the command line would sit in the process list and the shell history.
  if (args.some((a) => /^--(?:api-?key|key|secret|token)(?:=|$)/u.test(a))) {
    throw new UsageError(
      'The model key is never an argument: pipe it on stdin, or run on a terminal to be asked',
    );
  }
  let parsed;
  try {
    parsed = parseArgs({ args, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    throw new UsageError(errorMessage(error));
  }
  for (const name of Object.keys(parsed.values)) {
    if (!ALLOWED[command].includes(name)) {
      throw new UsageError(`--${name} does not apply to ${command}`);
    }
  }
  if (
    (command === 'set-release' || command === 'rollback-release') &&
    !parsed.values['expected-revision']
  )
    throw new UsageError(command + ' needs --expected-revision');
  if (command === 'set-release' && !parsed.values.release)
    throw new UsageError('set-release needs --release');
  if (command === 'set-provider') {
    if (!parsed.values.model) throw new UsageError('set-provider needs --model <name>');
    if (parsed.values['base-url'] !== undefined && parsed.values['default-base-url']) {
      throw new UsageError('Use either --base-url or --default-base-url');
    }
    waitSeconds(parsed.values);
  }
  if (command === 'upgrade' && (parsed.values.all === true) === parsed.positionals.length > 0) {
    throw new UsageError('upgrade needs one account id, or --all');
  }
  const expected =
    command === 'upgrade' ? parsed.positionals.length : NEEDS_ID.has(command) ? 1 : 0;
  if (parsed.positionals.length !== expected) {
    throw new UsageError(
      expected === 1 ? `${command} needs exactly one account id` : `${command} takes no arguments`,
    );
  }
  return { id: parsed.positionals[0] as string | undefined, values: parsed.values };
}

function limit(values: Record<string, unknown>, name: string): number | undefined {
  const raw = values[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (typeof raw !== 'string' || raw.trim() === '' || !Number.isFinite(value)) {
    throw new UsageError(`--${name} must be a number`);
  }
  return value;
}

async function readKey(io: ICliIo): Promise<string> {
  return io.stdin.isTTY === true ? readHidden(io, 'Model key (input is hidden): ') : readAll(io);
}

async function addBody(values: Record<string, unknown>, id: string, io: ICliIo) {
  if (typeof values.provider !== 'string') throw new UsageError('add needs --provider <type>');
  const keySource = (values['key-source'] as string | undefined) ?? 'account';
  const limits = {
    ...(limit(values, 'memory-mb') !== undefined ? { memoryMb: limit(values, 'memory-mb') } : {}),
    ...(limit(values, 'cpus') !== undefined ? { cpus: limit(values, 'cpus') } : {}),
    ...(limit(values, 'pids') !== undefined ? { pids: limit(values, 'pids') } : {}),
  };
  return {
    id,
    ...(values.release !== undefined ? { release: values.release } : {}),
    ...(values.backend !== undefined ? { backend: values.backend } : {}),
    provider: {
      type: values.provider,
      ...(values.model !== undefined ? { model: values.model } : {}),
      ...(values['base-url'] !== undefined ? { baseUrl: values['base-url'] } : {}),
    },
    keySource,
    ...(keySource === 'account' ? { apiKey: await readKey(io) } : {}),
    ...(Object.keys(limits).length > 0 ? { limits } : {}),
  };
}

async function providerChangeBody(
  values: Record<string, unknown>,
  current: IAccountView,
  io: ICliIo,
): Promise<IChangeProviderInput> {
  const type = typeof values.provider === 'string' ? values.provider : current.provider.type;
  const model = values.model;
  if (typeof model !== 'string') throw new UsageError('set-provider needs --model <name>');
  const baseUrl =
    typeof values['base-url'] === 'string'
      ? values['base-url']
      : type === current.provider.type && values['default-base-url'] !== true
        ? current.provider.baseUrl
        : undefined;
  return {
    provider: { type, model, ...(baseUrl !== undefined && { baseUrl }) },
    expectedRevision: current.providerRevision,
    ...(values['replace-key'] === true && { apiKey: await readKey(io) }),
  };
}

const DEFAULT_WAIT_SECONDS = 300;
const MAX_WAIT_SECONDS = 3600;
const DRAIN_POLL_MS = 5_000;

/** A change the durable model operation can carry: the model alone, on the saved provider and key. */
function modelOnly(values: Record<string, unknown>, current: IAccountView): boolean {
  return (
    current.keySource === 'account' &&
    values['replace-key'] !== true &&
    values['base-url'] === undefined &&
    values['default-base-url'] !== true &&
    (values.provider === undefined || values.provider === current.provider.type)
  );
}

function waitSeconds(values: Record<string, unknown>): number {
  const raw = values.wait;
  if (raw === undefined) return DEFAULT_WAIT_SECONDS;
  if (typeof raw !== 'string' || !/^\d+$/u.test(raw) || Number(raw) > MAX_WAIT_SECONDS) {
    throw new UsageError(`--wait must be a whole number of seconds from 0 to ${MAX_WAIT_SECONDS}`);
  }
  return Number(raw);
}

/**
 * Listens for SIGINT and SIGTERM until released. A signal cuts the wait short but does not kill the
 * process, so the change can be cancelled first; a second one, with the listeners spent, does.
 */
function watchInterrupts(io: ICliIo) {
  const emitter = io.signals ?? process;
  const stop = new AbortController();
  let received: InterruptName | undefined;
  const listeners = (Object.keys(INTERRUPTS) as InterruptName[]).map((name) => {
    const listener = (): void => {
      received ??= name;
      stop.abort();
    };
    emitter.once(name, listener);
    return [name, listener] as const;
  });
  return {
    /** Throws once a signal has arrived. */
    check(): void {
      if (received !== undefined) throw new Interrupted(received);
    },
    wait:
      io.sleep ??
      ((ms: number) => sleep(ms, undefined, { signal: stop.signal }).catch(() => undefined)),
    release(): void {
      for (const [name, listener] of listeners) emitter.off(name, listener);
    },
  };
}

/** Asks the unit to settle until it says idle; each call is short, the waiting happens in the unit. */
async function drainUntilIdle(
  socket: string,
  operation: string,
  seconds: number,
  interrupts: ReturnType<typeof watchInterrupts>,
): Promise<void> {
  const polls = Math.floor((seconds * 1000) / DRAIN_POLL_MS);
  for (let attempt = 0; ; attempt += 1) {
    interrupts.check();
    const { state } = await adminRequest<IProviderOperationDrain>(
      socket,
      'POST',
      `${operation}/drain`,
      {},
    );
    interrupts.check();
    if (state === 'idle') return;
    if (attempt >= polls) {
      throw new HostError(
        'unit-busy',
        `The account still had work in flight after ${seconds} seconds. Nothing was changed and it ` +
          'is open to new work again; retry later or raise --wait',
      );
    }
    await interrupts.wait(DRAIN_POLL_MS);
  }
}

/** Prepares, drains and executes a model change, and never leaves a prepared operation behind. */
async function changeModel(
  socket: string,
  current: IAccountView,
  model: string,
  seconds: number,
  io: ICliIo,
): Promise<IAccountView> {
  const path = `/v1/accounts/${current.id}`;
  const operation = `${path}/provider-operations/${randomUUID()}`;
  const interrupts = watchInterrupts(io);
  try {
    await adminRequest(socket, 'PUT', operation, {
      model,
      expectedRevision: current.providerRevision,
      accountCreatedAt: current.createdAt,
    });
  } catch (error) {
    interrupts.release();
    throw error;
  }
  try {
    await drainUntilIdle(socket, operation, seconds, interrupts);
    // From here the host runs the change to its end whatever the CLI does, so it cannot be cancelled.
    interrupts.release();
    const done = await adminRequest<IProviderOperation>(socket, 'POST', `${operation}/execute`, {});
    if (done.status !== 'committed') {
      throw new HostError(
        'runtime-failed',
        done.status === 'rolled_back'
          ? 'The model change failed and was rolled back; the previous model is running'
          : `The model change did not finish (${done.status})`,
      );
    }
  } catch (error) {
    interrupts.release();
    // A prepared operation would hold every other command on the account.
    await adminRequest(socket, 'POST', `${operation}/cancel`, {}).catch(() => undefined);
    throw error;
  }
  return adminRequest<IAccountView>(socket, 'GET', path);
}

async function confirmation(values: Record<string, unknown>, id: string, io: ICliIo) {
  if (typeof values.confirm === 'string') return values.confirm;
  if (io.stdin.isTTY === true) {
    return readLine(io, `Deleting ${id} wipes its state. Type the account id to confirm: `);
  }
  throw new HostError(
    'confirmation-required',
    `Deleting ${id} wipes its state; repeat the account id with --confirm ${id}`,
  );
}

async function execute(
  command: ClientCommand,
  id: string | undefined,
  values: Record<string, unknown>,
  socket: string,
  io: ICliIo,
  stdoutIsTerminal: boolean,
): Promise<{ result: unknown; text: string; to?: 'stderr'; exit?: number }> {
  const path = `/v1/accounts/${id ?? ''}`;
  const account = (result: unknown): { result: unknown; text: string } => ({
    result,
    text: formatAccount(result as IAccountView),
  });
  switch (command) {
    case 'add':
      return account(
        await adminRequest(socket, 'POST', '/v1/accounts', await addBody(values, id ?? '', io)),
      );
    case 'suspend':
    case 'resume':
      return account(await adminRequest(socket, 'POST', `${path}/${command}`));
    case 'show':
      return account(await adminRequest(socket, 'GET', path));
    case 'set-release':
      return account(
        await adminRequest(socket, 'PUT', path + '/release', {
          release: values.release,
          expectedRevision:
            values['expected-revision'] === 'legacy' ? null : values['expected-revision'],
        }),
      );
    case 'rollback-release':
      return account(
        await adminRequest(socket, 'POST', path + '/rollback-release', {
          expectedRevision: values['expected-revision'],
        }),
      );
    case 'set-provider': {
      const current = await adminRequest<IAccountView>(socket, 'GET', path);
      if (modelOnly(values, current) && typeof values.model === 'string') {
        return account(await changeModel(socket, current, values.model, waitSeconds(values), io));
      }
      if (values.wait !== undefined) {
        throw new UsageError('--wait applies only to a change of the model alone');
      }
      const input = await providerChangeBody(values, current, io);
      return account(await adminRequest(socket, 'PUT', `${path}/provider`, input));
    }
    case 'delete': {
      const result = await adminRequest(socket, 'POST', `${path}/delete`, {
        confirmation: await confirmation(values, id ?? '', io),
      });
      return { result, text: `Deleted ${id}\n` };
    }
    case 'upgrade': {
      const result = await adminRequest<IUpgradeResult>(
        socket,
        'POST',
        id === undefined ? '/v1/upgrade' : `${path}/upgrade`,
      );
      return { result, text: formatUpgrade(result) };
    }
    case 'backup': {
      // The archive is the output, so nothing else may be written to stdout.
      if (stdoutIsTerminal) {
        throw new UsageError(
          `backup writes an archive; redirect it to a file: personal-agent-host backup ${id} > ${id}.tar`,
        );
      }
      const bytes = await adminDownload(socket, `${path}/backup`, io.stdout);
      return {
        result: { account: id, bytes },
        text:
          `Backed up ${id}: ${bytes} bytes. The archive holds the account's access code and ` +
          'connector tokens, so keep it like a secret.\n',
        to: 'stderr',
      };
    }
    case 'restore': {
      if (io.stdin.isTTY === true) {
        throw new UsageError(
          `restore reads an archive from stdin; redirect a file: personal-agent-host restore ${id} < ${id}.tar`,
        );
      }
      const flag = values['from-other-account'] === true ? '?from-other-account=true' : '';
      const result = await adminUpload<IRestoreResult>(socket, `${path}/restore${flag}`, io.stdin);
      return { result, text: formatRestore(result) };
    }
    case 'access-code': {
      const result = await adminRequest<{ code: string }>(socket, 'POST', `${path}/access-code`);
      return { result, text: `${result.code}\n` };
    }
    case 'list': {
      const result = await adminRequest<IAccountView[]>(socket, 'GET', '/v1/accounts');
      return { result, text: formatList(result) };
    }
    case 'status': {
      const result = await adminRequest<IStatusReport>(socket, 'GET', '/v1/status');
      return { result, text: formatStatus(result) };
    }
    case 'health': {
      const result = await adminRequest<IHealthReport>(socket, 'GET', '/v1/health');
      return {
        result,
        text: formatHealth(result),
        exit: result.healthy ? EXIT.ok : EXIT.unhealthy,
      };
    }
  }
}

/** Runs one client command against the admin socket and returns its exit code. */
export async function runClient(
  command: ClientCommand,
  args: string[],
  env: NodeJS.ProcessEnv,
  io: ICliIo,
): Promise<number> {
  try {
    const { id, values } = parse(command, args);
    const { socket } = adminPaths(env);
    // Inside a container the CLI's own stdout is a pipe even when the operator's is a terminal; the
    // installed wrapper says so, so a backup still refuses to write an archive to a screen.
    const stdoutIsTerminal = io.stdout.isTTY === true || env[OUTER_STDOUT_TTY] === '1';
    const { result, text, to, exit } = await execute(
      command,
      id,
      values,
      socket,
      io,
      stdoutIsTerminal,
    );
    (to === 'stderr' ? io.stderr : io.stdout).write(
      values.json === true ? `${JSON.stringify(result, null, 2)}\n` : text,
    );
    return exit ?? EXIT.ok;
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr.write(`${error.message}\nRun "personal-agent-host" without arguments for usage.\n`);
      return EXIT.usage;
    }
    if (error instanceof Interrupted) {
      io.stderr.write(`${error.message}\n`);
      return INTERRUPTS[error.signal];
    }
    io.stderr.write(`${errorMessage(error)}\n`);
    if (error instanceof UnreachableError) return EXIT.unreachable;
    return error instanceof HostError ? exitCodeFor(error.code) : EXIT.failed;
  }
}
