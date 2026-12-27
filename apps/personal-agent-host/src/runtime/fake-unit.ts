import { createPublicKey, type KeyObject, verify } from 'node:crypto';

import { MAINTENANCE_SIGNING_DOMAIN, type MaintenanceAction } from '../maintenance.js';
import type { MaintenanceOutcome, StopStep } from './port.js';

/** What a unit's channel says back, as the maintenance protocol defines it. */
export type FakeAnswer =
  'idle' | 'busy' | 'released' | 'stopping' | 'failed' | 'conflict' | 'unsupported' | 'denied';

/** What a test decides about the unit behind the channel. */
export interface IFakeUnitControl {
  /** False stands for an image without live maintenance: every request is turned down. */
  supported: boolean;
  /** Admitted work that has not settled; the unit is busy while it is above zero. */
  work: number;
  /** A stop it takes cannot finish after its listeners closed: it answers `failed` and ends. */
  stopFails: boolean | StopStep;
  /** After it answers `stopping` or `failed` the container exits (as the real unit does) or stays up. */
  afterStop: 'exits' | 'lingers';
  /** The unit acts on these requests but its answer never reaches the host. */
  loseAnswersTo: MaintenanceAction[];
}

export function defaultUnitControl(): IFakeUnitControl {
  return { supported: true, work: 0, stopFails: false, afterStop: 'exits', loseAnswersTo: [] };
}

/** A request the unit accepted and what it answered, for a test to read. */
export interface IFakeMaintenanceCall {
  action: string;
  operationId: string;
  leaseMs: number;
  answer: FakeAnswer;
}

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
];
const MAX_AHEAD_MS = 300_000;

interface IRequest {
  action: MaintenanceAction;
  operationId: string;
  leaseMs: number;
}

/**
 * The receiving end of the maintenance protocol for one container: the same refusals and answers
 * as a real unit, so a request the control plane builds is checked the way a unit would check it.
 * Without a public key it only reads the request instead of verifying it.
 */
export class FakeUnitChannel {
  private lease: { operationId: string; expiresAt: number } | undefined;
  private readonly ended = new Set<string>();
  private readonly nonces = new Map<string, number>();
  private readonly key: KeyObject | undefined;

  constructor(
    private readonly account: string,
    private readonly generation: string,
    private readonly options: { publicKey?: string; now: () => number },
  ) {
    this.key =
      options.publicKey === undefined
        ? undefined
        : createPublicKey({
            key: Buffer.from(options.publicKey, 'base64'),
            format: 'der',
            type: 'spki',
          });
  }

  /** The lease a quiesce holds right now, for a test to read. */
  currentLease(): { operationId: string; expiresAt: number } | undefined {
    return this.lease && this.lease.expiresAt > this.options.now() ? this.lease : undefined;
  }

  private parse(text: string): IRequest | undefined {
    let data: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
      data = parsed as Record<string, unknown>;
    } catch {
      return undefined;
    }
    const { action, operationId, leaseMs } = data;
    if (
      Object.keys(data).length !== FIELDS.length ||
      !FIELDS.every((field) => field in data) ||
      data.version !== 1 ||
      (action !== 'quiesce' && action !== 'resume' && action !== 'stop') ||
      typeof operationId !== 'string' ||
      typeof leaseMs !== 'number'
    ) {
      return undefined;
    }
    if (this.key === undefined) return { action, operationId, leaseMs };
    const { accountId, generation, nonce, expiresAt, signature } = data;
    if (
      accountId !== this.account ||
      generation !== this.generation ||
      typeof nonce !== 'string' ||
      typeof expiresAt !== 'number' ||
      typeof signature !== 'string' ||
      !Number.isInteger(leaseMs) ||
      (action === 'quiesce' ? leaseMs < 1_000 || leaseMs > MAX_AHEAD_MS : leaseMs !== 0)
    ) {
      return undefined;
    }
    const now = this.options.now();
    if (expiresAt < now || expiresAt > now + MAX_AHEAD_MS) return undefined;
    for (const [seen, until] of this.nonces) if (until < now) this.nonces.delete(seen);
    if (this.nonces.has(nonce)) return undefined;
    const signed = JSON.stringify([
      1,
      action,
      accountId,
      generation,
      operationId,
      nonce,
      expiresAt,
      leaseMs,
    ]);
    const genuine = verify(
      null,
      Buffer.from(MAINTENANCE_SIGNING_DOMAIN + signed),
      this.key,
      Buffer.from(signature, 'base64url'),
    );
    if (!genuine) return undefined;
    this.nonces.set(nonce, expiresAt);
    return { action, operationId, leaseMs };
  }

  private decide(request: IRequest, control: IFakeUnitControl): FakeAnswer {
    const now = this.options.now();
    if (this.lease && this.lease.expiresAt <= now) this.lease = undefined;
    const { action, operationId, leaseMs } = request;
    if (action === 'resume') {
      if (this.lease?.operationId === operationId) this.lease = undefined;
      this.ended.add(operationId);
      return 'released';
    }
    if (action === 'quiesce') {
      if (this.ended.has(operationId) || (this.lease && this.lease.operationId !== operationId)) {
        return 'conflict';
      }
      this.lease = { operationId, expiresAt: now + leaseMs };
      return control.work > 0 ? 'busy' : 'idle';
    }
    if (this.lease?.operationId !== operationId) return 'conflict';
    if (control.work > 0) return 'busy';
    return control.stopFails ? 'failed' : 'stopping';
  }

  /** Handles one request; `exits` is true when the unit has just ended itself. */
  handle(
    text: string,
    control: IFakeUnitControl,
  ): { outcome: MaintenanceOutcome; exits: boolean; call?: IFakeMaintenanceCall } {
    const request = control.supported ? this.parse(text) : undefined;
    const answer: FakeAnswer = !control.supported
      ? 'unsupported'
      : request === undefined
        ? 'denied'
        : this.decide(request, control);
    const exits = (answer === 'stopping' || answer === 'failed') && control.afterStop === 'exits';
    const lost = request !== undefined && control.loseAnswersTo.includes(request.action);
    return {
      outcome: lost ? 'unknown' : outcomeOf(answer, control.stopFails),
      exits,
      ...(request && {
        call: {
          action: request.action,
          operationId: request.operationId,
          leaseMs: request.leaseMs,
          answer,
        },
      }),
    };
  }
}

/** The helper's exit status, as the contract maps an answer. */
export function outcomeOf(answer: FakeAnswer, failure?: boolean | StopStep): MaintenanceOutcome {
  if (answer === 'busy') return 'busy';
  if (answer === 'failed') {
    return typeof failure === 'string' ? { status: 'failed', failedAt: failure } : 'failed';
  }
  if (answer === 'conflict' || answer === 'unsupported' || answer === 'denied') return answer;
  return 'ok';
}
