/**
 * The channel a managed unit takes its host's maintenance requests on.
 *
 * It listens on the loopback address only, on the one port the contract fixes, and is bound before
 * anything the agent runs can exist, so no process of the unit's user can squat the port and answer in
 * the agent's place. A connection carries one signed request and gets one answer: the client sends a
 * single JSON object and closes its sending side. The unit answers with a status and, for a failed
 * stop, the step alone. Only the host holds the private key, so a request that does not verify, was made for another start of the
 * unit, is out of date or was seen before changes nothing.
 *
 * The channel never decides what a request means: it hands a verified one to the controller and
 * reports the controller's answer. A unit whose process is not protected from its own user answers
 * `unsupported` to everything, and a controller that is not wired yet is `busy`.
 */
import { verify } from 'node:crypto';
import { createServer } from 'node:net';

import { MAINTENANCE_PORT } from './maintenance-settings.js';

import type { KeyObject } from 'node:crypto';
import type { Server, Socket } from 'node:net';
import type { IMaintenanceController, TStopStep } from './maintenance-control.js';
import type { IMaintenanceSettings, TProtection } from './maintenance-settings.js';
import type { IUnitTimers } from './activity.js';

export const MAINTENANCE_ADDRESS = '127.0.0.1';
/** Domain separation: a signature made for anything else never verifies as a maintenance request. */
export const MAINTENANCE_SIGNING_DOMAIN = 'robota.personal-agent.maintenance.v1\n';

/**
 * What a request is answered with. Each answer means one thing: `conflict` is a request turned down
 * with nothing touched, so the unit goes on as it was, and `failed` is a stop that could not finish
 * after the listeners closed, so the unit ends.
 */
export type TMaintenanceStatus =
  'idle' | 'busy' | 'released' | 'stopping' | 'failed' | 'conflict' | 'unsupported' | 'denied';

const REQUEST_LIMIT_BYTES = 4_096;
const CONNECTION_LIMIT = 32;
const REQUEST_TIMEOUT_MS = 5_000;
/** A request is good until its expiry, which may be at most this far ahead of the unit's clock. */
const MAX_EXPIRY_AHEAD_MS = 300_000;
const MIN_LEASE_MS = 1_000;
const MAX_LEASE_MS = 300_000;
/** After an answer that ends the unit, how long it waits for the host's helper to take the answer and hang up. */
const EXIT_WAIT_MS = 2_000;
/** How often a held `stop` connection is probed for the client having gone. */
const PROBE_MS = 25;
/** More valid requests than this inside one expiry window are not the host: the next ones are refused. */
const NONCE_LIMIT = 4_096;
const ACCOUNT_ID_MAX = 128;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/u;
const FIELDS = [
  'version',
  'action',
  'accountId',
  'generation',
  'operationId',
  'nonce',
  'expiresAt',
  'leaseMs',
  'signature',
] as const;

type TAction = 'quiesce' | 'resume' | 'stop';

interface IRequest {
  readonly action: TAction;
  readonly accountId: string;
  readonly generation: string;
  readonly operationId: string;
  readonly nonce: string;
  readonly expiresAt: number;
  readonly leaseMs: number;
  readonly signature: string;
}

/** The request as an object of exactly the contract's fields, or `undefined` for anything else. */
function parseRequest(body: Buffer): IRequest | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch {
    // allow-fallback: text that is not JSON is simply not a request.
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== FIELDS.length) return undefined;
  if (!FIELDS.every((field) => Object.hasOwn(record, field))) return undefined;
  const { action, accountId, generation, operationId, nonce, expiresAt, leaseMs, signature } =
    record;
  if (record['version'] !== 1) return undefined;
  if (action !== 'quiesce' && action !== 'resume' && action !== 'stop') return undefined;
  if (typeof accountId !== 'string' || accountId === '' || accountId.length > ACCOUNT_ID_MAX) {
    return undefined;
  }
  if (typeof generation !== 'string' || !UUID.test(generation)) return undefined;
  if (typeof operationId !== 'string' || !UUID.test(operationId)) return undefined;
  if (typeof nonce !== 'string' || !UUID.test(nonce)) return undefined;
  if (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt)) return undefined;
  if (typeof leaseMs !== 'number' || !Number.isSafeInteger(leaseMs)) return undefined;
  const leaseAllowed =
    action === 'quiesce' ? leaseMs >= MIN_LEASE_MS && leaseMs <= MAX_LEASE_MS : leaseMs === 0;
  if (!leaseAllowed) return undefined;
  if (typeof signature !== 'string' || !SIGNATURE.test(signature)) return undefined;
  return { action, accountId, generation, operationId, nonce, expiresAt, leaseMs, signature };
}

function signatureHolds(request: IRequest, publicKey: KeyObject): boolean {
  const signed = JSON.stringify([
    1,
    request.action,
    request.accountId,
    request.generation,
    request.operationId,
    request.nonce,
    request.expiresAt,
    request.leaseMs,
  ]);
  try {
    return verify(
      null,
      Buffer.from(MAINTENANCE_SIGNING_DOMAIN + signed, 'utf8'),
      publicKey,
      Buffer.from(request.signature, 'base64url'),
    );
  } catch {
    // allow-fallback: a signature that cannot even be checked does not hold.
    return false;
  }
}

export interface IMaintenanceChannel {
  /** The loopback port it listens on. */
  readonly port: number;
  /** Serves verified requests from this controller; until then each answers `busy`. */
  wire(controller: IMaintenanceController): void;
  close(): Promise<void>;
}

export interface IMaintenanceChannelOptions extends IMaintenanceSettings {
  /** The port to listen on; the contract's, unless a test needs a free one. */
  readonly port?: number;
  /** Whether this process is protected from its own user; decided once, as the channel is bound. */
  readonly protection: () => TProtection;
  /**
   * Ends the process. The channel never does so itself: it is called once after an answer that ends the
   * unit, with 0 after a `stop` and 1 after a stop that failed once the listeners were closed.
   */
  readonly exit: (code: number) => void;
  readonly now?: () => number;
  /** Where the connection and exit deadlines run. */
  readonly timers?: IUnitTimers;
  /** How many requests it remembers inside one expiry window; `NONCE_LIMIT`, unless a test fills a small one. */
  readonly nonceLimit?: number;
  /** Where the unit's own log lines go; never the channel. */
  readonly log?: (line: string) => void;
}

const defaultTimers: IUnitTimers = {
  set: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

// A step identifies the cause after the container is removed. Its message stays in the unit.
const answerOf = ({ status, step }: IAnswer): string => JSON.stringify({ status, step });

interface IAnswer {
  readonly status: TMaintenanceStatus;
  readonly step?: Exclude<TStopStep, 'lease'>;
  /** Present when the unit ends after this answer: the status it exits with. */
  readonly exitCode?: number;
}

/** Binds the channel on the loopback address, or rejects when it cannot (a managed unit then does not start). */
export async function startMaintenanceChannel(
  options: IMaintenanceChannelOptions,
): Promise<IMaintenanceChannel> {
  const now = options.now ?? Date.now;
  const timers = options.timers ?? defaultTimers;
  const nonceLimit = options.nonceLimit ?? NONCE_LIMIT;
  const log = options.log ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const protection = options.protection();
  if (!protection.protected) {
    log(
      `Maintenance channel: every request answers "unsupported" and the unit takes no live changes. ${protection.reason}`,
    );
  }
  let controller: IMaintenanceController | undefined;
  /** Nonces of requests already acted on, each kept until its request could no longer be accepted. */
  const nonces = new Map<string, number>();
  const sockets = new Set<Socket>();
  /** The connections of `stop` answers, held open so the helper can take the answer before the exit. */
  const lingering = new Set<Socket>();
  let exitTimer: unknown;
  /** The status the unit exits with, set by the first answer that ends it. */
  let exitCode: number | undefined;
  let exited = false;

  const exitNow = (code: number): void => {
    if (exited) return;
    exited = true;
    if (exitTimer !== undefined) timers.clear(exitTimer);
    for (const socket of lingering) socket.destroy();
    options.exit(exitCode ?? code);
  };
  /**
   * Holds the connection of an answer that ends the unit open until the client has taken the answer and
   * hung up. A client
   * that already closed its sending side leaves nothing to observe when it later closes the rest, so the
   * connection is probed with whitespace, which a JSON reader ignores after the answer: a write to a
   * connection the client has closed fails, and that is how its close is seen.
   */
  const linger = (socket: Socket, code: number): void => {
    exitCode ??= code;
    lingering.add(socket);
    let probe: unknown;
    const check = (): void => {
      if (!socket.writable) return;
      socket.write(' ');
      probe = timers.set(check, PROBE_MS);
    };
    socket.once('close', () => {
      if (probe !== undefined) timers.clear(probe);
      lingering.delete(socket);
      if (lingering.size === 0) exitNow(code);
    });
    probe = timers.set(check, PROBE_MS);
    exitTimer ??= timers.set(() => exitNow(code), EXIT_WAIT_MS);
  };

  const fresh = (nonce: string, expiresAt: number, at: number): boolean => {
    if (nonces.has(nonce)) return false;
    // What can no longer pass the expiry check cannot be replayed, so it need not be remembered.
    for (const [seen, until] of nonces) if (until < at) nonces.delete(seen);
    if (nonces.size >= nonceLimit) return false;
    nonces.set(nonce, expiresAt);
    return true;
  };

  /** What the controller answers to a request that passed every check, and the status the unit ends with, if it does. */
  const dispatch = async (request: IRequest): Promise<IAnswer> => {
    if (controller === undefined) return { status: 'busy' };
    if (request.action === 'quiesce') {
      return { status: await controller.quiesce(request.operationId, request.leaseMs) };
    }
    if (request.action === 'resume') return { status: controller.resume(request.operationId) };
    const outcome = await controller.stop(request.operationId);
    if (outcome.status === 'stopping') return { status: 'stopping', exitCode: 0 };
    if (outcome.status === 'busy') return { status: 'busy' };
    const refused = `A stop was refused at "${outcome.failure.step}": ${outcome.failure.message}`;
    if (outcome.status === 'conflict') {
      log(refused);
      return { status: 'conflict' };
    }
    // The unit no longer takes clients and cannot again, so it says that it ends, and is started anew.
    log(`${refused}. The unit's listeners are closed, so it ends.`);
    return { status: 'failed', step: outcome.failure.step, exitCode: 1 };
  };

  const answerFor = async (body: Buffer): Promise<IAnswer> => {
    if (!protection.protected) return { status: 'unsupported' };
    const request = parseRequest(body);
    if (request === undefined) return { status: 'denied' };
    const at = now();
    if (request.generation !== options.generation) return { status: 'denied' };
    if (request.expiresAt < at || request.expiresAt - at > MAX_EXPIRY_AHEAD_MS) {
      return { status: 'denied' };
    }
    if (!signatureHolds(request, options.publicKey)) return { status: 'denied' };
    // Only a request the host signed is remembered, so nothing else can fill the cache.
    if (!fresh(request.nonce, request.expiresAt, at)) return { status: 'denied' };
    return dispatch(request);
  };

  const serve = (socket: Socket): void => {
    sockets.add(socket);
    const chunks: Buffer[] = [];
    let size = 0;
    let oversized = false;
    const deadline = timers.set(() => socket.destroy(), REQUEST_TIMEOUT_MS);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      timers.clear(deadline);
      sockets.delete(socket);
    });
    socket.on('data', (chunk: Buffer) => {
      if (oversized) return;
      size += chunk.length;
      if (size > REQUEST_LIMIT_BYTES) {
        // Refused at once; what the client still sends is read and dropped until it hangs up.
        oversized = true;
        chunks.length = 0;
        socket.end(answerOf({ status: 'denied' }));
        return;
      }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      if (oversized) return;
      timers.clear(deadline);
      void answerFor(Buffer.concat(chunks)).then(
        (answer) => {
          if (answer.exitCode !== undefined) {
            // A unit that ends has nothing left to serve, so it exits even when the client is already gone.
            exitCode ??= answer.exitCode;
            if (!socket.writable) return exitNow(answer.exitCode);
            linger(socket, answer.exitCode);
            socket.write(answerOf(answer));
          } else if (socket.writable) {
            socket.end(answerOf(answer));
          }
        },
        (error: unknown) => {
          // No answer is an unknown outcome to the host, which then looks at the container itself.
          log(
            `The maintenance channel could not answer: ${error instanceof Error ? error.message : String(error)}`,
          );
          socket.destroy();
        },
      );
    });
  };

  const server: Server = createServer({ allowHalfOpen: true }, serve);
  server.maxConnections = CONNECTION_LIMIT;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: MAINTENANCE_ADDRESS, port: options.port ?? MAINTENANCE_PORT }, () => {
      server.off('error', reject);
      resolve();
    });
  });
  // A failure to accept one connection (descriptors exhausted, say) must not take the unit down.
  server.on('error', (error) => log(`The maintenance channel could not accept: ${error.message}`));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('The maintenance channel did not bind a port');
  }
  let closed: Promise<void> | undefined;
  return {
    port: address.port,
    wire(next) {
      controller = next;
    },
    close() {
      closed ??= new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
      return closed;
    },
  };
}
