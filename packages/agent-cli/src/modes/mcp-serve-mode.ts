import type { ICliRuntimeContext } from '../product/runtime-context.js';
import { open, lstat, unlink } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import { buildRuntimeSession } from '@robota-sdk/agent-framework';
import { createAccessTokenVerifier } from '@robota-sdk/agent-transport/node';
import {
  createMcpHttpHost,
  createMcpRemoteHttpHost,
  createMcpTransport,
} from '@robota-sdk/agent-transport/mcp';

import { leaveSession, serveThenLeave } from './session-shutdown.js';
import { SECURE_SURFACES, startListener } from '@robota-sdk/agent-local-host';
import { productSecureMode } from '../product/session-sealing.js';
import { writeErrorText } from '../terminal-output/for-person.js';

import type { TServedOutput } from './mcp-stdio-output.js';
import type { TSessionShutdownTimer } from './session-shutdown.js';
import type { TInteractiveSessionOptions } from '@robota-sdk/agent-framework';
import type { TAccessTokenAlgorithm } from '@robota-sdk/agent-interface/transport';
import type { IMcpRemoteAuditRecord } from '@robota-sdk/agent-transport/mcp';

/** Every signature algorithm the verifier supports; each is still bound to its own key shape. */
export const ACCESS_TOKEN_ALGORITHMS: readonly TAccessTokenAlgorithm[] = ['RS256', 'ES256', 'EdDSA'];
function productSubmitTool(runtime: ICliRuntimeContext) { return { name: `${runtime.config.identity.cliName}_submit`, description: 'Submit a prompt to the agent and await its own turn' }; }

/** Remote resource-server settings for `the product mcp serve`; the bearer file never applies here. */
export interface IMcpServeRemoteOptions {
  /** Literal IP address to bind. */
  host: string;
  publicUrl: string;
  issuer: string;
  scopes: readonly string[];
  allowedSubjects: readonly string[];
  trustedProxies: readonly string[];
}

export interface IMcpServeHttpOptions {
  tokenFile?: string;
  port?: number;
  remote?: IMcpServeRemoteOptions;
}

interface IHttpCarrier<T> {
  start(): Promise<T>;
  stop(): Promise<void>;
  waitForClose(): Promise<void>;
}

/** One cleanup path for either HTTP carrier: signal, close or failure all stop, release, shut down. */
async function serveHttpCarrier<T>(
  productRuntime: ICliRuntimeContext,
  session: ReturnType<typeof buildRuntimeSession>,
  host: IHttpCarrier<T>,
  announce: (endpoint: T) => Promise<void>,
  release: () => Promise<void>,
  shutdownTimer?: TSessionShutdownTimer,
): Promise<void> {
  let onStop: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    onStop = resolve;
  });
  const signal = (): void => onStop?.();
  process.once('SIGINT', signal);
  process.once('SIGTERM', signal);
  await serveThenLeave({
    serve: async () => {
      try {
        const endpoint = await Promise.race([
          startListener(SECURE_SURFACES['mcp-http'], productSecureMode(productRuntime), () =>
            host.start(),
          ),
          stopped.then(() => undefined),
        ]);
        if (!endpoint) return;
        await announce(endpoint);
        await Promise.race([host.waitForClose(), stopped]);
      } finally {
        process.off('SIGINT', signal);
        process.off('SIGTERM', signal);
      }
    },
    steps: [
      { run: () => host.stop(), failed: 'the carrier did not stop' },
      { run: release, failed: 'the bearer token file was not removed' },
    ],
    session: () => session,
    message: 'MCP HTTP carrier closed',
    surface: 'MCP',
    startTimer: shutdownTimer,
  });
}

function auditToStderr(record: IMcpRemoteAuditRecord): void {
  writeErrorText(
    `MCP HTTP refused: ${record.refusal} (${record.remote}${record.throttled ? ', throttled' : ''})\n`,
  );
}

/** One product session, one MCP carrier; process signals and exit policy belong to this shell. */
export async function runMcpServeMode(
  productRuntime: ICliRuntimeContext,
  sessionOptions: TInteractiveSessionOptions,
  version: string,
  output: TServedOutput,
  http: IMcpServeHttpOptions = {},
  askClient = false,
  /** The timer that bounds the session's shutdown; the system's without it. */
  shutdownTimer?: TSessionShutdownTimer,
): Promise<void> {
  if (http.remote !== undefined) {
    if (http.tokenFile !== undefined) {
      throw new Error('MCP HTTP token file is not accepted with remote authorization');
    }
    const remote = http.remote;
    const verifier = createAccessTokenVerifier({
      issuer: remote.issuer,
      resource: remote.publicUrl,
      algorithms: ACCESS_TOKEN_ALGORITHMS,
      requiredScopes: remote.scopes,
      allowedSubjects: remote.allowedSubjects,
    });
    const session = buildRuntimeSession(sessionOptions);
    let host: ReturnType<typeof createMcpRemoteHttpHost>;
    try {
      host = createMcpRemoteHttpHost({
        name: productRuntime.config.identity.mcpClientName,
        version,
        session,
        host: remote.host,
        port: http.port,
        submitTool: productSubmitTool(productRuntime),
        ...(askClient ? { askClient: true } : {}),
        authorization: {
          publicUrl: remote.publicUrl,
          issuer: remote.issuer,
          scopes: remote.scopes,
          verifier,
          trustedProxies: remote.trustedProxies,
          audit: auditToStderr,
        },
      });
    } catch (error) {
      const reason = 'MCP HTTP carrier refused its configuration';
      await leaveSession(session, reason, 'MCP', shutdownTimer);
      throw error;
    }
    return serveHttpCarrier(
      productRuntime,
      session,
      host,
      async (endpoint) => {
        writeErrorText(
          `MCP HTTP listening on ${endpoint.listening} for ${endpoint.url}; authorization server: ${remote.issuer}\n`,
        );
      },
      async () => undefined,
      shutdownTimer,
    );
  }
  if (http.tokenFile !== undefined && !isAbsolute(http.tokenFile)) {
    throw new Error('MCP HTTP token file must be an absolute path');
  }
  if (http.port !== undefined && http.tokenFile === undefined) {
    throw new Error('MCP HTTP port requires a token file');
  }
  const session = buildRuntimeSession(sessionOptions);
  if (http.tokenFile !== undefined) {
    const tokenFile = http.tokenFile;
    const host = createMcpHttpHost({
      name: productRuntime.config.identity.mcpClientName,
      version,
      session,
      port: http.port,
      submitTool: productSubmitTool(productRuntime),
      ...(askClient ? { askClient: true } : {}),
    });
    let createdFile: { dev: number; ino: number } | undefined;
    await serveHttpCarrier(
      productRuntime,
      session,
      host,
      async (endpoint) => {
        const file = await open(tokenFile, 'wx', 0o600);
        try {
          await file.chmod(0o600);
          const stat = await file.stat();
          createdFile = { dev: stat.dev, ino: stat.ino };
          await file.writeFile(`${endpoint.token}\n`, 'utf8');
        } finally {
          await file.close();
        }
        writeErrorText(
          `MCP HTTP listening at ${endpoint.url}; bearer token file: ${tokenFile}\n`,
        );
      },
      async () => {
        if (!createdFile) return;
        const current = await lstat(tokenFile).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (current?.dev === createdFile.dev && current.ino === createdFile.ino) {
          await unlink(tokenFile);
        }
      },
      shutdownTimer,
    );
    return;
  }
  const transport = createMcpTransport({
    name: productRuntime.config.identity.mcpClientName,
    version,
    stdout: output.protocol,
    submitTool: productSubmitTool(productRuntime),
    ...(askClient ? { askClient: true } : {}),
  });
  transport.attach(session);
  let onStop: (() => void) | undefined;
  const stopped = new Promise<void>((resolve) => {
    onStop = resolve;
  });
  const signal = (): void => onStop?.();
  process.once('SIGINT', signal);
  process.once('SIGTERM', signal);
  await serveThenLeave({
    serve: async () => {
      try {
        // A signal or peer close during async catalog validation must reach teardown immediately.
        // The transport's stop() cancels the pending startup rather than waiting for it.
        await Promise.race([transport.start(), transport.waitForClose(), stopped]);
        await Promise.race([transport.waitForClose(), stopped]);
      } finally {
        process.off('SIGINT', signal);
        process.off('SIGTERM', signal);
      }
    },
    isClose: output.readerIsGone,
    steps: [{ run: () => transport.stop(), failed: 'the carrier did not stop' }],
    session: () => session,
    message: 'MCP stdio carrier closed',
    surface: 'MCP',
    startTimer: shutdownTimer,
  });
}
