import { Worker } from 'node:worker_threads';

import { REQUEST_TIMEOUT_MS, checkBrokerTimeout } from './workspace-root-broker.js';

import type {
  IHoldWorkspaceWriterRequest,
  IWorkspaceRootBrokerRequestOptions,
  TWorkspaceRootBrokerRequest,
  TWorkspaceRootBrokerResponse,
} from './workspace-root-broker.js';

const RESPONSE_BYTES = 8 * 1_024 * 1_024;
/** The worker answers for a silent broker; this is how much later its own answer may come. */
const WORKER_MS = 2_000;

// The worker is deliberately self-contained: source runs under tsx, and bundled Node/Bun entry
// points use the same code without relying on a separately copied worker asset.
const WORKER_SOURCE = String.raw`
  const { parentPort } = require('node:worker_threads');
  const { createConnection } = require('node:net');
  const { lstatSync } = require('node:fs');
  const { dirname } = require('node:path');
  // Keep only the connection and lease id, never a request's shared response buffer.
  const writers = new Map();
  function keepWriter(socket, id) {
    writers.set(id, socket);
    socket.once('error', () => socket.destroy());
    socket.once('end', () => socket.destroy());
    socket.once('close', () => writers.delete(id));
  }
  parentPort.on('message', ({ endpoint, request, shared, timeoutMs }) => {
    const state = new Int32Array(shared, 0, 2);
    const output = new Uint8Array(shared, 8);
    let settled = false;
    let chunks = [];
    let length = 0;
    let socket;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      const encoded = Buffer.from(JSON.stringify(value), 'utf8');
      if (request.op === 'holdWriter' && value?.status === 'writerLease' &&
          typeof value.writerLease === 'string' && encoded.length <= output.length) {
        socket.setTimeout(0);
        socket.off('timeout', timeout);
        socket.off('error', failed);
        socket.off('end', ended);
        socket.off('data', receive);
        keepWriter(socket, value.writerLease);
      } else {
        socket?.destroy();
      }
      // End our hold even when the explicit release request failed.
      if (request.op === 'writerLeaseRelease') writers.get(request.writerLease)?.destroy();
      if (encoded.length > output.length) {
        Atomics.store(state, 0, -1);
      } else {
        output.set(encoded);
        Atomics.store(state, 1, encoded.length);
        Atomics.store(state, 0, 1);
      }
      Atomics.notify(state, 0);
    };
    const timeout = () => finish({ status: 'refused', reason: 'timeout' });
    const failed = () => finish({ status: 'refused', reason: 'connection' });
    const ended = () => finish({ status: 'refused', reason: 'closed' });
    const receive = (chunk) => {
      length += chunk.length;
      if (length > output.length) return finish({ status: 'refused', reason: 'frame-size' });
      chunks.push(chunk);
      const newline = chunk.indexOf(10);
      if (newline < 0) return;
      const frame = Buffer.concat(chunks, length);
      const end = frame.indexOf(10);
      if (end !== frame.length - 1) return finish({ status: 'refused', reason: 'malformed' });
      try { finish(JSON.parse(frame.subarray(0, end).toString('utf8'))); }
      catch { finish({ status: 'refused', reason: 'malformed' }); }
    };
    try {
      if (process.platform === 'win32') {
        if (!/^\\\\\.\\pipe\\robota-root-[0-9a-f]{24}$/.test(endpoint)) {
          throw new Error('The broker pipe name is invalid.');
        }
      } else {
        const parent = lstatSync(dirname(endpoint));
        const entry = lstatSync(endpoint);
        if (!parent.isDirectory() || parent.isSymbolicLink() ||
            parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0 ||
            !entry.isSocket() || entry.uid !== process.getuid?.()) {
          throw new Error('The broker endpoint is not owner-private.');
        }
      }
      socket = createConnection(endpoint);
      socket.setTimeout(timeoutMs, timeout);
      socket.once('error', failed);
      socket.once('connect', () => socket.write(JSON.stringify({ version: 1, ...request }) + '\n'));
      socket.on('data', receive);
      socket.once('end', ended);
    } catch {
      finish({ status: 'refused', reason: 'connection' });
    }
  });
`;

/**
 * A synchronous bridge for framework project operations that cannot become promises. Its caller is
 * blocked for as long as the broker may stay silent: ten seconds, or as `timeoutMs` says.
 */
export class SyncWorkspaceRootBrokerClient {
  readonly #endpoint: string;
  readonly #timeoutMs: number;
  #worker: Worker | undefined;
  #dead = false;

  constructor(endpoint: string, { timeoutMs = REQUEST_TIMEOUT_MS }: IWorkspaceRootBrokerRequestOptions = {}) {
    checkBrokerTimeout('timeoutMs', timeoutMs);
    this.#endpoint = endpoint;
    this.#timeoutMs = timeoutMs;
  }

  /** `stop` is left out: its answer is over only when the connection ends, which this bridge does not await. */
  request(
    request: Exclude<TWorkspaceRootBrokerRequest, { readonly op: 'stop' }> | IHoldWorkspaceWriterRequest,
  ): TWorkspaceRootBrokerResponse {
    if (this.#dead) throw new Error('The workspace root broker client is unavailable.');
    const worker = this.#worker ?? new Worker(WORKER_SOURCE, { eval: true });
    if (this.#worker === undefined) {
      this.#worker = worker;
      worker.unref();
      worker.once('error', () => { this.#dead = true; });
      worker.once('exit', () => { this.#dead = true; });
    }
    const shared = new SharedArrayBuffer(RESPONSE_BYTES + 8);
    const state = new Int32Array(shared, 0, 2);
    const timeoutMs = this.#timeoutMs;
    worker.postMessage({ endpoint: this.#endpoint, request, shared, timeoutMs });
    Atomics.wait(state, 0, 0, timeoutMs === 0 ? Infinity : timeoutMs + WORKER_MS);
    if (Atomics.load(state, 0) !== 1) {
      this.#dead = true;
      void worker.terminate();
      throw new Error('The workspace root broker response is unconfirmed.');
    }
    const size = Atomics.load(state, 1);
    if (size < 1 || size > RESPONSE_BYTES) {
      this.#dead = true;
      void worker.terminate();
      throw new Error('The workspace root broker response is malformed.');
    }
    const value: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(shared, 8, size)));
    if (typeof value !== 'object' || value === null || !('status' in value) ||
        typeof value.status !== 'string') {
      throw new Error('The workspace root broker response is malformed.');
    }
    return value as TWorkspaceRootBrokerResponse;
  }

  close(): void {
    this.#dead = true;
    if (this.#worker !== undefined) void this.#worker.terminate();
  }
}
