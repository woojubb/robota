import type { ICliRuntimeContext } from '../product/runtime-context.js';
import {
  createOtlpPromptEvents,
  createOtlpPromptRootTraces,
  createOtlpUsageSnapshot,
} from '@robota-sdk/agent-session-analytics';

import type { IInteractiveSessionStore } from '@robota-sdk/agent-interface/session';
import { createProductUserSessionStore } from '../product/session-stores.js';
import { readVersion, runtimeVersion } from '../startup/version.js';
import { forTerminal } from '../terminal-error.js';
import { enumerateUsageSnapshot, usageHelp } from './usage-command.js';

interface IUsageExportDependencies {
  readonly serviceName: string;
  readonly userSessionStore: IInteractiveSessionStore;
  readonly projectSessionStore?: IInteractiveSessionStore;
  readonly fetcher?: typeof fetch;
  readonly now?: Date;
  readonly version?: string;
}

interface IUsageExportResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_SIGNAL_REQUEST_BYTES = 8 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 5_000;
const PROTOJSON_INTEGER_STRING = /^-?(\d+)(?:\.(\d+))?(?:[eE][+-]?\d+)?$/;
type TExportSignal = 'metrics' | 'traces' | 'logs';

function invalid(message: string): IUsageExportResult {
  return { exitCode: 1, stdout: '', stderr: `${message}\n` };
}

const EXPORT_HELP =
  'Usage: usage export [--signal metrics|traces|logs] --endpoint http://127.0.0.1:4318\nExports content-free OTLP/HTTP JSON usage, prompt traces, or completion events to a loopback collector.\n';

function isHelpRequest(argv: readonly string[]): boolean {
  return argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h');
}

/**
 * The help a `usage` or `usage export` invocation asks for, or `undefined` when it asks for none.
 * Help reads no saved session, so the router prints it before it composes any session store.
 */
export function usageHelpFor(argv: readonly string[], cliName: string): string | undefined {
  if (argv[0] === 'export') return isHelpRequest(argv.slice(1)) ? EXPORT_HELP : undefined;
  return isHelpRequest(argv) ? usageHelp(cliName) : undefined;
}

function endpointFrom(
  argv: readonly string[],
): { readonly endpoint: URL; readonly signal: TExportSignal } | IUsageExportResult {
  if (isHelpRequest(argv)) return { exitCode: 0, stdout: EXPORT_HELP, stderr: '' };
  let endpointValue: string | undefined;
  let signal: TExportSignal = 'metrics';
  let signalSpecified = false;
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!value)
      return invalid(
        'Usage: usage export [--signal metrics|traces|logs] --endpoint http://127.0.0.1:4318',
      );
    if (flag === '--endpoint' && endpointValue === undefined) endpointValue = value;
    else if (
      flag === '--signal' &&
      !signalSpecified &&
      (value === 'metrics' || value === 'traces' || value === 'logs')
    ) {
      signal = value;
      signalSpecified = true;
    } else {
      return invalid(
        'Usage: usage export [--signal metrics|traces|logs] --endpoint http://127.0.0.1:4318',
      );
    }
  }
  if (!endpointValue)
    return invalid(
      'Usage: usage export [--signal metrics|traces|logs] --endpoint http://127.0.0.1:4318',
    );
  let url: URL;
  try {
    url = new URL(endpointValue);
  } catch {
    return invalid('Invalid OTLP endpoint URL.');
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    return invalid(
      'OTLP endpoint must be a loopback HTTP(S) origin without credentials or a path.',
    );
  }
  return { endpoint: url, signal };
}

async function readBoundedResponse(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error('OTLP response exceeded the size limit.');
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

function rejectedByCollector(body: string, signal: TExportSignal): boolean {
  if (!body) return true;
  const parsed: unknown = JSON.parse(body);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return true;
  const partial = (parsed as { partialSuccess?: unknown }).partialSuccess;
  if (partial === undefined) return false;
  if (typeof partial !== 'object' || partial === null || Array.isArray(partial)) return true;
  const { rejectedDataPoints, rejectedSpans, rejectedLogRecords, errorMessage } = partial as {
    rejectedDataPoints?: unknown;
    rejectedSpans?: unknown;
    rejectedLogRecords?: unknown;
    errorMessage?: unknown;
  };
  const rejectedCount =
    signal === 'traces'
      ? rejectedSpans
      : signal === 'logs'
        ? rejectedLogRecords
        : rejectedDataPoints;
  if (
    rejectedCount !== undefined &&
    typeof rejectedCount !== 'string' &&
    typeof rejectedCount !== 'number'
  )
    return true;
  let rejected = false;
  if (typeof rejectedCount === 'number') {
    if (!Number.isSafeInteger(rejectedCount) || rejectedCount < 0) return true;
    rejected = rejectedCount > 0;
  } else if (typeof rejectedCount === 'string') {
    const match = PROTOJSON_INTEGER_STRING.exec(rejectedCount);
    if (!match) return true;
    // A nonzero mantissa must never underflow to an apparently accepted zero via Number().
    rejected = /[1-9]/.test(`${match[1]}${match[2] ?? ''}`);
  }
  return (
    rejected ||
    (errorMessage !== undefined && typeof errorMessage !== 'string') ||
    (typeof errorMessage === 'string' && errorMessage.length > 0)
  );
}

export async function executeUsageExportCommand(
  argv: readonly string[],
  dependencies: IUsageExportDependencies,
): Promise<IUsageExportResult> {
  const args = endpointFrom(argv);
  if ('exitCode' in args) return args;
  const { endpoint, signal } = args;

  let snapshot: ReturnType<typeof enumerateUsageSnapshot>;
  try {
    snapshot = enumerateUsageSnapshot(dependencies);
  } catch {
    return invalid('Unable to read configured session stores.');
  }
  if (snapshot.corruptSessionIds.length > 0 || snapshot.unsupportedSessionIds.length > 0) {
    return invalid(
      'Stored sessions include unreadable or unsupported records; no incomplete snapshot was sent.',
    );
  }
  if (snapshot.lockedSessionCount > snapshot.noKeysSessionCount) {
    return invalid(
      'Stored sessions include sealed records that are locked; unlock to include them. No incomplete snapshot was sent.',
    );
  }
  if (snapshot.noKeysSessionCount > 0) {
    return invalid(
      'Stored sessions include sealed records this process has no keys for. No incomplete snapshot was sent.',
    );
  }
  if (snapshot.records.length === 0) return invalid('No readable sessions to export.');

  const version = dependencies.version ?? readVersion();
  const traces =
    signal === 'traces' ? createOtlpPromptRootTraces(snapshot.records, version, dependencies.serviceName) : undefined;
  let logs: ReturnType<typeof createOtlpPromptEvents> | undefined;
  if (signal === 'logs') {
    try {
      logs = createOtlpPromptEvents(snapshot.records, version, dependencies.now ?? new Date(), dependencies.serviceName);
    } catch {
      return invalid('Unable to project recorded completion events.');
    }
  }
  if (traces && traces.coverage.exported === 0) {
    return invalid(
      `No valid prompt root traces to export (missing ${traces.coverage.missing}, invalid ${traces.coverage.invalid}, duplicate ${traces.coverage.duplicate}; provider children orphaned ${traces.coverage.providerChildren.orphaned}, tool children orphaned ${traces.coverage.toolChildren.orphaned}).`,
    );
  }
  if (logs && logs.exported === 0) {
    return invalid(
      `No valid completion events to export (roots missing ${logs.coverage.missing}, invalid ${logs.coverage.invalid}, duplicate ${logs.coverage.duplicate}; provider children invalid ${logs.coverage.providerChildren.invalid}, orphaned ${logs.coverage.providerChildren.orphaned}, duplicate ${logs.coverage.providerChildren.duplicate}; tool children invalid ${logs.coverage.toolChildren.invalid}, orphaned ${logs.coverage.toolChildren.orphaned}, duplicate ${logs.coverage.toolChildren.duplicate}).`,
    );
  }
  const payload =
    logs?.payload ??
    traces?.payload ??
    createOtlpUsageSnapshot(snapshot.records, dependencies.now ?? new Date(), version, dependencies.serviceName);
  const body = JSON.stringify(payload);
  if ((traces || logs) && Buffer.byteLength(body, 'utf8') > MAX_SIGNAL_REQUEST_BYTES) {
    return invalid('OTLP request exceeded the size limit; nothing was sent.');
  }
  try {
    const response = await (dependencies.fetcher ?? fetch)(new URL(`/v1/${signal}`, endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
    });
    if (response.status !== 200) return invalid(`OTLP collector returned HTTP ${response.status}.`);
    if (
      response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
      'application/json'
    ) {
      return invalid('OTLP collector returned a non-JSON response.');
    }
    const responseBody = await readBoundedResponse(response);
    if (rejectedByCollector(responseBody, signal))
      return invalid('OTLP collector rejected part of the export.');
  } catch {
    return invalid('OTLP export failed; check the loopback collector and response format.');
  }
  return {
    exitCode: 0,
    stdout: logs
      ? `Exported ${logs.exported} completion event(s) to loopback collector (roots exported ${logs.coverage.exported}, missing ${logs.coverage.missing}, invalid ${logs.coverage.invalid}, duplicate ${logs.coverage.duplicate}; provider children exported ${logs.coverage.providerChildren.exported}, invalid ${logs.coverage.providerChildren.invalid}, orphaned ${logs.coverage.providerChildren.orphaned}, duplicate ${logs.coverage.providerChildren.duplicate}; tool children exported ${logs.coverage.toolChildren.exported}, invalid ${logs.coverage.toolChildren.invalid}, orphaned ${logs.coverage.toolChildren.orphaned}, duplicate ${logs.coverage.toolChildren.duplicate}).\n`
      : traces
        ? `Exported ${traces.coverage.exported} prompt root trace(s), ${traces.coverage.providerChildren.exported} provider child span(s), and ${traces.coverage.toolChildren.exported} tool child span(s) to loopback collector (roots missing ${traces.coverage.missing}, invalid ${traces.coverage.invalid}, duplicate ${traces.coverage.duplicate}; provider children invalid ${traces.coverage.providerChildren.invalid}, orphaned ${traces.coverage.providerChildren.orphaned}, duplicate ${traces.coverage.providerChildren.duplicate}; tool children invalid ${traces.coverage.toolChildren.invalid}, orphaned ${traces.coverage.toolChildren.orphaned}, duplicate ${traces.coverage.toolChildren.duplicate}).\n`
        : 'Exported OTLP usage snapshot to loopback collector.\n',
    stderr: '',
  };
}

export async function runUsageExportCommand(
  argv: readonly string[],
  runtime: ICliRuntimeContext,
  projectSessionStore?: IInteractiveSessionStore,
): Promise<number> {
  const result = await executeUsageExportCommand(argv, {
    serviceName: runtime.config.identity.telemetryServiceName,
    userSessionStore: createProductUserSessionStore(runtime),
    ...(projectSessionStore ? { projectSessionStore } : {}),
    version: runtimeVersion(runtime),
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(forTerminal(result.stderr));
  return result.exitCode;
}
