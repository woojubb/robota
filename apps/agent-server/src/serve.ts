import { MAX_BACKUP_BYTES, MAX_COMMAND_BYTES } from '@robota-sdk/agent-platform';
import { serveFetch } from '@robota-sdk/agent-platform/node';

import { readConfig, type IServerConfig } from './config.js';

export const report = (error: unknown, context: string): void => {
  console.error(`${context} failed:`, error instanceof Error ? error.message : 'unknown error');
};

/** The served handler, and for an executor what to finish before the process stops. */
export interface IComposed {
  fetch: (req: Request) => Promise<Response>;
  drain?: () => Promise<void>;
}

/** Inside the fifteen minutes a host gives a stopping process, past the ten a segment may run. */
const DRAIN_LIMIT_MS = 14 * 60_000;

async function start(compose: (config: IServerConfig) => IComposed): Promise<void> {
  const config = readConfig(process.env);
  const host = compose(config);
  const server = await serveFetch(host.fetch, {
    port: config.port,
    bind: config.bind,
    // A data host takes whole commands, such as a run's outcome, and a gateway takes a backup to
    // restore; both may exceed an ordinary request, whose routes keep their own smaller limit.
    ...(config.role === 'data' ? { maxBodyBytes: MAX_COMMAND_BYTES } : {}),
    ...(config.role === 'gateway' || config.role === 'standalone'
      ? { maxBodyBytes: MAX_BACKUP_BYTES }
      : {}),
  });
  console.log(
    `robota-agent-server role=${config.role} executor=${config.executor} port=${config.port}`,
  );
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    // An executor first settles the segments it took, which end within their time limit; the listener
    // stays open meanwhile so new dispatches get its refusal rather than a dropped connection.
    setTimeout(() => process.exit(0), DRAIN_LIMIT_MS).unref();
    void (host.drain?.() ?? Promise.resolve())
      .catch((error: unknown) => report(error, 'drain'))
      .finally(() => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 10_000).unref();
      });
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

/** Serves what `compose` builds from the environment's configuration, and drains it when stopped. */
export function serve(compose: (config: IServerConfig) => IComposed): void {
  start(compose).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'startup failed');
    process.exit(1);
  });
}
