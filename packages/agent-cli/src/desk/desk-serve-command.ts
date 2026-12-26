/** A paired computer serves owner-declared read-only stdio MCP tools to its own Desk account. */
import { existsSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

import { readDeskPairing } from './desk-pair-command.js';
import { callDeskLocalRead, discoverDeskLocalTools, type IDeskMcpLimits } from './desk-serve-mcp.js';
import {
  acknowledgeDeskResult, deskPairingIdentity, pendingDeskResults, readDeskJob, recordDeskClaim,
  recordDeskResult, retireDeskResult,
  type IDeskClaim,
} from './desk-serve-journal.js';
import { deskManifestPath, readDeskManifest, type IDeskLocalManifest } from './desk-serve-manifest.js';
import { writeErrorText, writeText } from '../terminal-output/for-person.js';

import type { ICliRuntimeContext } from '../product/runtime-context.js';

const TIMEOUT_MS = 10_000;
const POLL_MS = 2_000;
const MAX_REPLY_BYTES = 32 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const ALIAS = /^[a-z][a-z0-9-]{0,31}$/u;
const TOOL = /^[A-Za-z][A-Za-z0-9_.-]{0,127}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;
const MAX_CATALOG_BYTES = 48 * 1024;

class DeskHttpError extends Error {
  constructor(readonly status: number) { super('Desk refused the companion request.'); }
}

class DeskServeRefusal extends Error {}

interface IPairing { readonly origin: string; readonly id: string; readonly token: string }
interface IJob extends IDeskClaim {
  readonly service: string;
  readonly tool: string;
  readonly arguments: Record<string, unknown>;
  readonly expiresAt: string;
}

export interface IDeskServeDeps {
  fetchImpl?: typeof globalThis.fetch;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  signal?: AbortSignal;
  /** How long a local MCP server may take; the defaults when absent. */
  limits?: IDeskMcpLimits;
}

async function boundedJson(response: Response): Promise<Record<string, unknown>> {
  if (Number(response.headers.get('content-length') ?? 0) > MAX_REPLY_BYTES)
    throw new Error('Desk returned an oversized response.');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Desk returned no response.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_REPLY_BYTES) throw new Error('Desk returned an oversized response.');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => undefined); }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))); }
  catch { throw new Error('Desk returned an invalid response.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('Desk returned an invalid response.');
  return parsed as Record<string, unknown>;
}

async function post(
  pairing: IPairing, path: string, body: object, fetchImpl: typeof globalThis.fetch,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(`${pairing.origin}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${pairing.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    });
  } catch { throw new Error('Desk is unavailable.'); }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined);
    throw new DeskHttpError(response.status);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new DeskHttpError(response.status);
  }
  return boundedJson(response);
}

function jobOf(value: unknown): IJob | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const row = value as Partial<IJob>;
  if (typeof row.id !== 'string' || !ID.test(row.id) ||
      typeof row.attemptId !== 'string' || !ID.test(row.attemptId) ||
      typeof row.service !== 'string' || !ALIAS.test(row.service) ||
      typeof row.tool !== 'string' || !TOOL.test(row.tool) ||
      typeof row.manifestDigest !== 'string' || !DIGEST.test(row.manifestDigest) ||
      !row.arguments || typeof row.arguments !== 'object' || Array.isArray(row.arguments) ||
      Buffer.byteLength(JSON.stringify(row.arguments), 'utf8') > 8192 ||
      typeof row.expiresAt !== 'string' || !Number.isFinite(Date.parse(row.expiresAt)))
    return undefined;
  return row as IJob;
}

function manifestMatches(previous: IDeskLocalManifest, current: IDeskLocalManifest): boolean {
  return previous.services.length === current.services.length &&
    previous.services.every((service, index) =>
      current.services[index]?.manifestDigest === service.manifestDigest);
}

async function complete(
  pairing: IPairing, userRoot: string, claim: IDeskClaim,
  fetchImpl: typeof globalThis.fetch, signal: AbortSignal,
): Promise<void> {
  const receipt = readDeskJob(userRoot, claim.id);
  if (!receipt || receipt.state !== 'result' || receipt.attemptId !== claim.attemptId ||
      receipt.pairingIdentity !== claim.pairingIdentity)
    throw new Error('The local Desk result is unavailable.');
  if (receipt.pairingIdentity !== deskPairingIdentity(pairing)) {
    retireDeskResult(userRoot, claim);
    return;
  }
  let answer: Record<string, unknown>;
  try {
    answer = await post(pairing, `/api/companion/jobs/${claim.id}/complete`, {
      attemptId: claim.attemptId, output: receipt.output, isError: receipt.isError,
    }, fetchImpl, signal);
  } catch (error) {
    if (error instanceof DeskHttpError && [401, 403, 404, 409].includes(error.status)) {
      retireDeskResult(userRoot, claim);
      return;
    }
    throw error;
  }
  if (answer['accepted'] !== true) throw new Error('Desk did not acknowledge the local result.');
  acknowledgeDeskResult(userRoot, claim);
}

async function flushResults(
  pairing: IPairing, userRoot: string, fetchImpl: typeof globalThis.fetch, signal: AbortSignal,
): Promise<void> {
  const identity = deskPairingIdentity(pairing);
  for (const receipt of pendingDeskResults(userRoot)) {
    if (receipt.pairingIdentity !== identity) {
      retireDeskResult(userRoot, receipt);
      continue;
    }
    await complete(pairing, userRoot, receipt, fetchImpl, signal);
  }
}

async function register(
  pairing: IPairing, manifest: IDeskLocalManifest, userRoot: string,
  fetchImpl: typeof globalThis.fetch, signal: AbortSignal, limits: IDeskMcpLimits | undefined,
): Promise<void> {
  for (const service of manifest.services) {
    const tools = await discoverDeskLocalTools(service, userRoot, limits);
    const catalog = {
      alias: service.alias,
      displayName: service.displayName,
      manifestDigest: service.manifestDigest,
      tools,
    };
    if (Buffer.byteLength(JSON.stringify(catalog), 'utf8') > MAX_CATALOG_BYTES)
      throw new DeskServeRefusal('The local MCP catalog is too large for Desk. Select fewer or smaller read tools.');
    const answer = await post(pairing, '/api/companion/services', catalog, fetchImpl, signal);
    const accepted = answer['service'];
    if (!accepted || typeof accepted !== 'object' || Array.isArray(accepted) ||
        (accepted as Record<string, unknown>)['alias'] !== service.alias ||
        (accepted as Record<string, unknown>)['manifestDigest'] !== service.manifestDigest)
      throw new Error('Desk did not confirm the local service catalog.');
  }
}

async function handleJob(
  job: IJob, pairing: IPairing, manifest: IDeskLocalManifest, userRoot: string,
  fetchImpl: typeof globalThis.fetch, signal: AbortSignal, limits: IDeskMcpLimits | undefined,
): Promise<void> {
  const claim: IDeskClaim = {
    id: job.id, attemptId: job.attemptId, manifestDigest: job.manifestDigest,
    pairingIdentity: deskPairingIdentity(pairing),
  };
  const fresh = recordDeskClaim(userRoot, claim);
  if (!fresh) {
    const existing = readDeskJob(userRoot, job.id);
    if (existing?.state === 'result' && existing.pairingIdentity !== claim.pairingIdentity)
      retireDeskResult(userRoot, existing);
    else if (existing?.state === 'result' && existing.attemptId === job.attemptId)
      await complete(pairing, userRoot, claim, fetchImpl, signal);
    return;
  }
  const service = manifest.services.find((item) => item.alias === job.service);
  const admitted = service?.manifestDigest === job.manifestDigest &&
    service.readOnlyTools.includes(job.tool) && Date.parse(job.expiresAt) > Date.now() &&
    manifestMatches(manifest, readDeskManifest(userRoot));
  const result = admitted && service
    ? await callDeskLocalRead(service, userRoot, job.tool, job.arguments, limits)
    : { output: 'The local MCP service or read grant changed.', isError: true };
  recordDeskResult(userRoot, claim, result);
  await complete(pairing, userRoot, claim, fetchImpl, signal);
}

/** User-only command: it never accepts a cloud-provided process command or environment. */
export async function runDeskServeCommand(
  args: readonly string[], runtime: ICliRuntimeContext, deps: IDeskServeDeps = {},
): Promise<number> {
  const stdout = deps.stdout ?? writeText;
  const stderr = deps.stderr ?? writeErrorText;
  if (args.length > 0 && !(args.length === 1 &&
      (args[0] === '--once' || args[0] === '--example'))) {
    stderr(`Usage: ${runtime.config.identity.cliName} desk serve [--once|--example]\n`);
    return 1;
  }
  if (args[0] === '--example') {
    const path = deskManifestPath(runtime.layout.userRoot);
    const root = process.platform === 'win32' ? 'C:\\path\\to\\service' : '/absolute/path/to/service';
    stdout(`Create a private JSON manifest at ${path}:\n${JSON.stringify({
      version: 1,
      services: [{
        alias: 'my-service', displayName: 'My local service',
        command: process.platform === 'win32' ? 'C:\\path\\to\\server.exe' : '/absolute/path/to/server',
        args: [], root, cwd: root,
        environment: ['SERVICE_TOKEN'], readOnlyTools: ['read_item'],
      }],
    }, null, 2)}\nUse mode 0600 (or a private Windows ACL). Desk receives the service name and read-tool schemas, never this command, its arguments, its working directory, or local credential values.\n`);
    return 0;
  }
  const once = args[0] === '--once';
  const controller = new AbortController();
  const stop = () => controller.abort();
  deps.signal?.addEventListener('abort', stop, { once: true });
  if (deps.signal?.aborted) stop();
  if (!once) {
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }
  try {
    const pairing = readDeskPairing(runtime);
    if (!pairing) throw new Error('Pair this computer with Desk before serving local MCP tools.');
    const userRoot = runtime.layout.userRoot;
    if (!existsSync(deskManifestPath(userRoot))) {
      stderr(`No local MCP manifest at ${deskManifestPath(userRoot)}. Run ${runtime.config.identity.cliName} desk serve --example for its format.\n`);
      return 1;
    }
    const manifest = readDeskManifest(userRoot);
    const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
    await flushResults(pairing, userRoot, fetchImpl, controller.signal);
    await register(pairing, manifest, userRoot, fetchImpl, controller.signal, deps.limits);
    stdout(`Serving ${manifest.services.length} local MCP service(s). Choose read tools in Desk Settings.\n`);
    for (;;) {
      if (controller.signal.aborted) return 0;
      const stillPaired = readDeskPairing(runtime);
      if (!stillPaired || stillPaired.id !== pairing.id || stillPaired.token !== pairing.token)
        throw new Error('The local Desk pairing changed.');
      if (!manifestMatches(manifest, readDeskManifest(userRoot)))
        throw new Error('The local MCP manifest changed. Restart this command after reviewing it.');
      await flushResults(pairing, userRoot, fetchImpl, controller.signal);
      const answer = await post(pairing, '/api/companion/jobs/claim', {}, fetchImpl, controller.signal);
      if (answer['job'] !== null) {
        const job = jobOf(answer['job']);
        if (!job) throw new Error('Desk returned an invalid companion job.');
        await handleJob(job, pairing, manifest, userRoot, fetchImpl, controller.signal, deps.limits);
      }
      if (once) return 0;
      await wait(POLL_MS, undefined, { signal: controller.signal }).catch(() => undefined);
    }
  } catch (error) {
    if (controller.signal.aborted) return 0;
    // Child and service exceptions can include credentials; never print their messages.
    stderr(error instanceof DeskServeRefusal
      ? `${error.message}\n`
      : 'Desk companion stopped. Check pairing, the private manifest, local MCP access, and the network.\n');
    return 1;
  } finally {
    deps.signal?.removeEventListener('abort', stop);
    if (!once) {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }
}
