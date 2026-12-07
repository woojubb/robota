import type { IRunEvent } from '../contracts/index.js';
import {
  DEFAULT_WEBHOOK_EVENTS,
  webhookBinding,
  type IWebhook,
  type TWebhookSummary,
} from '../domain/records.js';
import { addMs, systemClock, type TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { hmacSign, newApiKeySecret } from '../kernel/ids.js';
import type { ISecretBox } from '../kernel/secret-box.js';
import type { IRecordStorage, TDefer, TReportError } from './ports.js';
import type { IWebhooks } from './services.js';

/** The header a delivery is signed in: `t=<unix seconds>,v1=<base64url HMAC-SHA-256 of "<t>.<body>">`. */
export const WEBHOOK_SIGNATURE_HEADER = 'robota-signature';

const RUN_EVENT_TYPES: readonly IRunEvent['type'][] = [
  'run.admitted',
  'run.started',
  'run.waiting',
  'run.answered',
  'run.finished',
];
const BATCH = 50;
/** Batches one delivery pass may send before it yields to the next project. */
const MAX_BATCHES = 10;
const TIMEOUT_MS = 10_000;
const FIRST_RETRY_MS = 10_000;
const MAX_RETRY_MS = 3_600_000;

export interface IWebhooksOptions {
  /** Opens and seals the signing secrets; without it the deployment cannot keep a webhook. */
  secretBox?: ISecretBox;
  /**
   * How deliveries leave the host. A deployment on a network with private addresses passes one that
   * refuses them; without it the deployment keeps no webhooks.
   */
  send?: typeof fetch;
  clock?: TClock;
  defer?: TDefer;
  report?: TReportError;
}

/**
 * Posts each project's run events to its webhook, signed with the project's secret, at least once and
 * in sequence order. It runs next to the data, so the secret is opened only where it is stored; a pass
 * starts when a run changes and again on every sweep, and a failing receiver is retried with growing
 * pauses without losing its place.
 */
export class Webhooks implements IWebhooks {
  private readonly clock: TClock;
  private readonly inFlight = new Set<string>();
  private readonly again = new Set<string>();

  constructor(
    private readonly storage: IRecordStorage,
    private readonly options: IWebhooksOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
  }

  async putWebhook(
    projectId: string,
    input: { url: string; events?: string[]; rotateSecret?: boolean },
  ): Promise<{ webhook: TWebhookSummary; secret?: string }> {
    const { secretBox, send } = this.options;
    if (!secretBox || !send) {
      throw new DomainError('invalid_request', 'This deployment does not deliver webhooks');
    }
    const events = input.events ?? [...DEFAULT_WEBHOOK_EVENTS];
    const unknown = events.find((type) => !RUN_EVENT_TYPES.includes(type as IRunEvent['type']));
    if (unknown !== undefined || events.length === 0) {
      throw new DomainError('invalid_request', `events: some of ${RUN_EVENT_TYPES.join(', ')}`);
    }
    const now = this.clock().toISOString();
    const fresh = newApiKeySecret('whsec_');
    const sealed = await secretBox.seal({ secret: fresh }, webhookBinding(projectId));
    return this.storage.transaction(async (tx) => {
      if (!(await tx.getProject(projectId)))
        throw new DomainError('not_found', 'Project not found');
      const existing = await tx.getWebhook(projectId);
      const rotate = !existing || input.rotateSecret === true;
      const moved = existing !== undefined && existing.url !== input.url;
      const webhook: IWebhook = {
        projectId,
        url: input.url,
        events: [...new Set(events)],
        sealedSecret: rotate ? sealed : existing.sealedSecret,
        // A new webhook starts from now: it reports what happens after it exists, not the history.
        after: existing?.after ?? (await tx.lastEventSeq()),
        failures: rotate || moved ? 0 : existing.failures,
        ...(!rotate && !moved && existing.nextAttemptAt
          ? { nextAttemptAt: existing.nextAttemptAt }
          : {}),
        ...(!rotate && !moved && existing.lastError ? { lastError: existing.lastError } : {}),
        ...(existing?.lastDeliveredAt ? { lastDeliveredAt: existing.lastDeliveredAt } : {}),
        createdAt: existing?.createdAt ?? now,
        updatedAt: rotate || moved ? now : existing.updatedAt,
      };
      await tx.putWebhook(webhook);
      return { webhook: summarize(webhook), ...(rotate ? { secret: fresh } : {}) };
    });
  }

  getWebhook(projectId: string): Promise<TWebhookSummary> {
    return this.storage.transaction(async (tx) => {
      const webhook = await tx.getWebhook(projectId);
      if (!webhook) throw new DomainError('not_found', 'The project has no webhook');
      return summarize(webhook);
    });
  }

  deleteWebhook(projectId: string): Promise<void> {
    return this.storage.transaction(async (tx) => {
      if (!(await tx.getWebhook(projectId)))
        throw new DomainError('not_found', 'The project has no webhook');
      await tx.deleteWebhook(projectId);
    });
  }

  /** Starts a delivery pass for one project without waiting for it; for the ledger's run changes. */
  notify(projectId: string): void {
    if (!this.options.send) return;
    const work = this.deliver(projectId).catch((error: unknown) =>
      this.options.report?.(error, 'webhook'),
    );
    this.options.defer?.(work);
  }

  /** Delivers to every webhook not pausing after a failure; returns how many events were delivered. */
  async deliverDue(): Promise<number> {
    if (!this.options.send) return 0;
    const now = this.clock().toISOString();
    const webhooks = await this.storage.transaction((tx) => tx.listWebhooks());
    let delivered = 0;
    for (const webhook of webhooks) {
      if (webhook.nextAttemptAt !== undefined && webhook.nextAttemptAt > now) continue;
      delivered += await this.deliver(webhook.projectId).catch((error: unknown) => {
        this.options.report?.(error, 'webhook');
        return 0;
      });
    }
    return delivered;
  }

  private async deliver(projectId: string): Promise<number> {
    if (this.inFlight.has(projectId)) {
      // Events logged while a pass runs are sent by that pass once it finds itself asked again.
      this.again.add(projectId);
      return 0;
    }
    this.inFlight.add(projectId);
    try {
      let delivered = 0;
      for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
        this.again.delete(projectId);
        const sent = await this.deliverBatch(projectId);
        if (sent === undefined && !this.again.has(projectId)) break;
        delivered += sent ?? 0;
      }
      return delivered;
    } finally {
      this.inFlight.delete(projectId);
      this.again.delete(projectId);
    }
  }

  /** One signed post; undefined when there was nothing to send or it failed. */
  private async deliverBatch(projectId: string): Promise<number | undefined> {
    const { secretBox, send } = this.options;
    if (!secretBox || !send) return undefined;
    const now = this.clock();
    const found = await this.storage.transaction(async (tx) => {
      const webhook = await tx.getWebhook(projectId);
      if (!webhook) return undefined;
      if (webhook.nextAttemptAt !== undefined && webhook.nextAttemptAt > now.toISOString())
        return undefined;
      const events = await tx.readProjectEvents(projectId, webhook.after, BATCH);
      // A short read holds every event of the project up to the end of the log, so the cursor may
      // move past the other projects' events too; a quiet project then never rereads a busy log.
      const last = events.length < BATCH ? await tx.lastEventSeq() : events.at(-1)!.seq;
      if (events.length === 0) {
        if (last > webhook.after) await tx.putWebhook({ ...webhook, after: last });
        return undefined;
      }
      return { webhook, events, last };
    });
    if (!found) return undefined;
    const { webhook, events, last } = found;
    const wanted = events.filter((event) => webhook.events.includes(event.type));
    let error: string | undefined;
    if (wanted.length > 0) {
      let signed: { body: string; signature: string } | undefined;
      try {
        const opened = await secretBox.open(webhook.sealedSecret, webhookBinding(projectId));
        const body = JSON.stringify({ projectId, events: wanted });
        const t = Math.floor(now.getTime() / 1000);
        signed = { body, signature: `t=${t},v1=${await hmacSign(opened.secret!, `${t}.${body}`)}` };
      } catch {
        // A secret that no longer opens (its key retired) pauses like a failing receiver.
        error = 'The signing secret could not be opened';
      }
      if (signed) {
        try {
          const response = await send(webhook.url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              [WEBHOOK_SIGNATURE_HEADER]: signed.signature,
            },
            body: signed.body,
            redirect: 'manual',
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          await response.body?.cancel().catch(() => undefined);
          if (response.status < 200 || response.status >= 300) error = `HTTP ${response.status}`;
        } catch {
          error = 'The receiver could not be reached';
        }
      }
    }
    const at = this.clock().toISOString();
    await this.storage.transaction(async (tx) => {
      const current = await tx.getWebhook(projectId);
      // A webhook deleted, moved or given a new secret meanwhile starts over on its own terms.
      if (!current || current.updatedAt !== webhook.updatedAt) return;
      const { nextAttemptAt: _wait, lastError: _error, ...rest } = current;
      if (error === undefined) {
        await tx.putWebhook({
          ...rest,
          after: Math.max(current.after, last),
          failures: 0,
          ...(wanted.length > 0 ? { lastDeliveredAt: at } : {}),
        });
      } else {
        const failures = current.failures + 1;
        const pause = Math.min(FIRST_RETRY_MS * 2 ** (failures - 1), MAX_RETRY_MS);
        await tx.putWebhook({
          ...rest,
          failures,
          nextAttemptAt: addMs(at, pause),
          lastError: error,
        });
      }
    });
    return error === undefined ? wanted.length : undefined;
  }
}

function summarize({ sealedSecret: _secret, after: _after, ...rest }: IWebhook): TWebhookSummary {
  return rest;
}
