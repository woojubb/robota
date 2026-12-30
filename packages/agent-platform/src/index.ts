/**
 * The platform kit. Everything here is platform-neutral (web-standard globals only); host code for Node
 * is in `@robota-sdk/agent-platform/node`, and a browser caller needs only `/client`.
 */
export * from './contracts/index.js';
export { DEFAULT_LIMITS, MEMBER_LIMITS, MEMBER_PROJECTS } from './contracts/defaults.js';
export {
  COMMAND_PROTOCOL_VERSION,
  EXECUTOR_DISPATCH_PATH,
  MAX_BACKUP_BYTES,
} from './contracts/internal.js';
export {
  parseAnswerRun,
  parseCreateProject,
  parseDeleteAccount,
  parseEnroll,
  parseRecover,
  parseTokenPassword,
  parsePutConnection,
  parseIssueKey,
  parseLimits,
  parseRetireRun,
  parseSubmitRun,
} from './contracts/schemas.js';
export { DomainError, type IErrorDetail } from './kernel/errors.js';
export { base64Url, stableStringify } from './kernel/ids.js';
export { systemClock, type TClock } from './kernel/clock.js';

export type {
  ICapability,
  ICapabilityContext,
  IConnectionKind,
  IConnectionSignIn,
  ISignInEndpoints,
  ISignInOutcome,
} from './domain/capability.js';
export {
  RECORD_SCHEMA_VERSION,
  type IAccount,
  type IApiKey,
  type IConnection,
  type IConnectionAttention,
  type IConnectionSecret,
  type TConnectionSummary,
  type IWebhook,
  type TWebhookSummary,
  summarizeConnection,
  type IDayTotals,
  type IProject,
  type IRun,
  type IRunRef,
} from './domain/records.js';
export { UNKNOWN_USAGE, addUsage, type ISettlement } from './domain/run.js';
export { previewResourceCharges, type IResourceRates } from './domain/resource-pricing.js';

export { withReservedCapacity } from './application/reserved-capacity.js';
export {
  deploymentRunCap,
  memberDailyCap,
  memberRunCap,
  projectLimitsPolicy,
} from './application/admission.js';
export { createRouteAuthorizer, isAdmin } from './application/authorization.js';
export { Accounts, isWellFormedEmail, normalizeEmail } from './application/accounts.js';
export {
  AccountMail,
  checkPublicUrl,
  type IAccountMailOptions,
} from './application/account-mail.js';
export { CapabilityRegistry } from './application/capabilities/registry.js';
export { Directory } from './application/directory.js';
export { Backup } from './application/backup.js';
export { Keyring } from './application/keyring.js';
export { Ledger, type ILedgerOptions } from './application/ledger.js';
export { priceBook } from './domain/supply.js';
export type { ISupplyPolicy } from './domain/supply.js';
export { Settlement } from './application/settlement.js';
export type { IResourcePolicy } from './application/resource-usage.js';
export { Members, type IDayCeiling, type IMemberCeilings } from './application/members.js';
export {
  ExecutionError,
  ExecutorBusyError,
  assertBinding,
  defineBinding,
  offerOf,
  type IAccess,
  type IAccountRecords,
  type IAccountsOptions,
  type IAdmissionInput,
  type IAdmissionPolicy,
  type IReservedCapacity,
  type TReservation,
  type IAuthorizer,
  type IMail,
  type IMailer,
  type ICapabilityBinding,
  type ICapabilityExecutor,
  type ICapabilityOffer,
  type IExecutionContext,
  type IDirectoryOptions,
  type IDirectoryRecords,
  type IRecordStorage,
  type IRecordTx,
  type IRefusal,
  type IRunDispatcher,
  type IRunRecords,
  type ITransactional,
  type TDefer,
  type TExecutionFailure,
  type TExecutionOutcome,
  type TPrincipal,
  type TReportError,
} from './application/ports.js';
export { RunService, type IRunServiceDeps } from './application/run-service.js';
export { RunWorker, type IRunWorkerConfig } from './application/run-worker.js';
export type {
  IAccounts,
  IAccountState,
  IBackup,
  IAdmitInput,
  IClaimedRun,
  IDayUsage,
  IDirectory,
  IKeyring,
  IMembers,
  IMemberUsage,
  IRunEvents,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
  IWebhooks,
} from './application/services.js';
export { createSweeper, type ISweeper } from './application/sweeper.js';
export {
  Webhooks,
  WEBHOOK_SIGNATURE_HEADER,
  type IWebhooksOptions,
} from './adapters/http/webhooks.js';

export { HttpDispatcher } from './adapters/dispatch/http.js';
export { InProcessDispatcher } from './adapters/dispatch/in-process.js';
export { createCommandClients, type TCommandReply, type TDataLink } from './adapters/rpc/client.js';
export {
  COMMANDS,
  EXECUTOR_FACES,
  GATEWAY_FACES,
  type ICommandGrant,
  type ICommandRequest,
  type ICommandTargets,
  type TFace,
} from './adapters/rpc/commands.js';
export { MAX_COMMAND_BYTES, createCommandHandler } from './adapters/rpc/server.js';
export { MemoryStorage } from './adapters/storage/memory.js';
export { SqliteStorage, type ISqlExecutor, type TSqlValue } from './adapters/storage/sqlite.js';
export { staticAssets, type TAssets, type TStaticFiles } from './adapters/transport/assets.js';
export {
  KeyAuthenticator,
  type IAuthenticator,
  type ISessions,
} from './adapters/transport/authenticator.js';
export {
  createExecutorEndpoint,
  type IExecutorEndpoint,
  type IExecutorEndpointOptions,
} from './adapters/transport/executor-endpoint.js';
export { readRetireRun } from './adapters/transport/retirement.js';
export { createGateway, type IGatewayDeps } from './adapters/transport/gateway.js';

export { createExecutorHost, type IExecutorHostOptions } from './hosts/executor.js';
export { assembleGateway, type IGatewayHost, type IGatewayOptions } from './hosts/gateway.js';
export {
  createDataHost,
  createGatewayHost,
  httpDataLink,
  type IDataHostOptions,
} from './hosts/split.js';
export { createStandaloneHost, type IStandaloneHostOptions } from './hosts/standalone.js';
