/**
 * The platform kit. Everything here is platform-neutral (web-standard globals only); host code for Node
 * is in `@robota-sdk/agent-platform/node`, and a browser caller needs only `/client`.
 */
export * from './contracts/index.js';
export * from './contracts/schemas.js';
export { DomainError } from './kernel/errors.js';
export { systemClock, type TClock } from './kernel/clock.js';

export type { ICapability } from './domain/capability.js';
export type { IApiKey, IDayTotals, IProject, IRun, IRunRef } from './domain/records.js';
export { UNKNOWN_USAGE, type ISettlement } from './domain/run.js';

export { KeyAuthenticator } from './application/authenticator.js';
export { CapabilityRegistry } from './application/capabilities/registry.js';
export { Directory } from './application/directory.js';
export type {
  IDayUsage,
  IDirectory,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
} from './application/faces.js';
export { Ledger, type ILedgerConfig } from './application/ledger.js';
export {
  ExecutionError,
  offerOf,
  type IAuthenticator,
  type ICapabilityBinding,
  type ICapabilityOffer,
  type TPrincipal,
  type TReportError,
  type ICapabilityExecutor,
  type IRecordStorage,
  type IRecordTx,
  type IRunDispatcher,
  type TExecutionFailure,
} from './application/ports.js';
export { RunWorker, type IRunWorkerConfig } from './application/run-worker.js';

export { HttpDispatcher } from './adapters/dispatch/http.js';
export { InProcessDispatcher } from './adapters/dispatch/in-process.js';
export { createCommandClients, type TCommandReply } from './adapters/rpc/client.js';
export { COMMAND_METHODS, type ICommandTargets } from './adapters/rpc/commands.js';
export { createCommandHandler } from './adapters/rpc/server.js';
export { MemoryStorage } from './adapters/storage/memory.js';
export { SqliteStorage, type ISqlExecutor, type TSqlValue } from './adapters/storage/sqlite.js';
export { staticAssets, type TAssets, type TConsoleFiles } from './adapters/transport/assets.js';
export { createExecutorEndpoint } from './adapters/transport/executor-endpoint.js';
export { createGateway, type IGateway, type IGatewayDeps } from './adapters/transport/gateway.js';

export { consoleAssets } from './hosts/console.js';
export { createExecutorHost, type IExecutorHostOptions } from './hosts/executor.js';
export {
  createDataHost,
  createGatewayHost,
  httpDataLink,
  type IGatewayHostOptions,
  type TDataLink,
} from './hosts/split.js';
export { createStandaloneHost, type IStandaloneHostOptions } from './hosts/standalone.js';
