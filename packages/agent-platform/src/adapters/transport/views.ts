import type { IAccountState, IDayUsage, IMemberUsage } from '../../application/services.js';
import type { ICapabilityOffer } from '../../application/ports.js';
import type {
  IAccountView,
  ICapabilityView,
  IConnectionView,
  IIssuedKey,
  IKeyView,
  IProjectView,
  IRunView,
  IUsageView,
  IWebhookView,
} from '../../contracts/index.js';
import type {
  IApiKey,
  IProject,
  IRun,
  TConnectionSummary,
  TWebhookSummary,
} from '../../domain/records.js';

export const projectView = (project: IProject): IProjectView => ({ ...project });

/** Strips what only the gateway needs (the session version) from an account. */
export const accountView = (account: IAccountState | IAccountView): IAccountView => ({
  id: account.id,
  email: account.email,
  role: account.role,
  status: account.status,
  createdAt: account.createdAt,
});

export const keyView = (key: IApiKey): IKeyView => ({
  id: key.id,
  projectId: key.projectId,
  label: key.label,
  prefix: key.prefix,
  createdAt: key.createdAt,
  ...(key.revokedAt !== undefined ? { revokedAt: key.revokedAt } : {}),
});

export const issuedKeyView = (key: IApiKey, secret: string): IIssuedKey => ({
  ...keyView(key),
  secret,
});

export const runView = (run: IRun): IRunView => ({
  id: run.id,
  projectId: run.projectId,
  capability: run.capability,
  status: run.status,
  createdAt: run.createdAt,
  ...(run.startedAt !== undefined ? { startedAt: run.startedAt } : {}),
  ...(run.finishedAt !== undefined ? { finishedAt: run.finishedAt } : {}),
  ...(run.result !== undefined ? { result: run.result } : {}),
  ...(run.error !== undefined ? { error: run.error } : {}),
  ...(run.usage !== undefined ? { usage: run.usage } : {}),
  ...(run.steps !== undefined ? { steps: run.steps } : {}),
  ...(run.action !== undefined ? { action: run.action } : {}),
  ...(run.previousRunId !== undefined ? { previousRunId: run.previousRunId } : {}),
  ...(run.endUserId !== undefined ? { endUserId: run.endUserId } : {}),
  // `state` and `answer` are the executor's private continuation and never leave the data host this way.
});

export const usageView = (
  project: IProject,
  usage: IDayUsage,
  member: IMemberUsage | undefined,
): IUsageView => ({
  projectId: project.id,
  day: usage.day,
  dailyUnitLimit: project.limits.dailyUnitLimit,
  capabilities: usage.capabilities,
  ...member,
});

export function capabilityView(offer: ICapabilityOffer, project?: IProject): ICapabilityView {
  const { capability } = offer;
  const view: ICapabilityView = {
    id: capability.id,
    unit: capability.unit,
    available: offer.isAvailable(),
    detail: capability.describe(),
  };
  if (project && capability.describeAccess) {
    const { id: projectId, ownerId } = project;
    view.access = capability.describeAccess(
      { projectId, ...(ownerId !== undefined ? { ownerId } : {}) },
      view.available,
    );
  }
  return view;
}

export const connectionView = (connection: TConnectionSummary): IConnectionView => ({
  name: connection.name,
  kind: connection.kind,
  config: connection.config,
  secretNames: connection.secretNames,
  ...(connection.attention ? { attention: connection.attention } : {}),
  createdAt: connection.createdAt,
  updatedAt: connection.updatedAt,
});

export const webhookView = (webhook: TWebhookSummary): IWebhookView => ({
  url: webhook.url,
  events: webhook.events,
  failures: webhook.failures,
  ...(webhook.nextAttemptAt ? { nextAttemptAt: webhook.nextAttemptAt } : {}),
  ...(webhook.lastError ? { lastError: webhook.lastError } : {}),
  ...(webhook.lastDeliveredAt ? { lastDeliveredAt: webhook.lastDeliveredAt } : {}),
  createdAt: webhook.createdAt,
  updatedAt: webhook.updatedAt,
});
