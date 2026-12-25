import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import koreanText from './__fixtures__/korean-text.json';
import {
  OrganizationLedger,
  OrganizationBroker,
  organizationSigningBytes,
  organizationOperationDigest,
} from '../index.js';
import type {
  TOrganizationSigningDomain,
  IOrganizationAction,
  IOrganizationApproval,
  IOrganizationBrokerOptions,
  IOrganizationBudget,
  IOrganizationCall,
  IOrganizationEnvelope,
  IOrganizationGrant,
  IOrganizationRequest,
  IOrganizationLedgerAnchor,
} from '../index.js';
import { manualScheduler } from './manual-scheduler.js';

/** `event`, or at once the end of `run` when it settles without reaching it. */
export function reached<T>(event: Promise<T>, run: Promise<unknown>): Promise<T> {
  return Promise.race([
    event,
    run.then((value): never => {
      throw new Error(`ended without reaching the awaited event: ${JSON.stringify(value)}`);
    }),
  ]);
}

/** Everything that is ready has run, however many promises it chains; nothing may be waiting for I/O. */
export function continuations(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function keys(): { publicKey: string; privateKey: KeyObject } {
  const pair = generateKeyPairSync('ed25519');
  return {
    publicKey: pair.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    privateKey: pair.privateKey,
  };
}

export function signed<T>(
  domain: TOrganizationSigningDomain,
  claims: T,
  key: KeyObject,
): IOrganizationEnvelope<T> {
  return {
    claims,
    signature: sign(null, organizationSigningBytes(domain, claims), key).toString('base64url'),
  };
}

export function fixture(
  options: {
    audience?: string;
    budget?: Partial<IOrganizationBudget>;
    constraints?: Partial<
      Record<'global' | 'tenant' | 'task' | 'grant', Partial<IOrganizationBudget>>
    >;
    now?: () => number;
    anchor?: IOrganizationLedgerAnchor;
  } = {},
) {
  const issuer = keys();
  const approver = keys();
  const worker = keys();
  const directory = mkdtempSync(join(tmpdir(), 'organization-policy-'));
  const path = join(directory, 'policy.sqlite');
  const instant = Date.now();
  // Proofs stay as valid as they were at the start, and no deadline passes, until the test moves time.
  const now = options.now ?? (() => instant);
  const scheduler = manualScheduler();
  const audience = options.audience ?? 'http://127.0.0.1:43121';
  const ledgerOptions = {
    path,
    audience,
    workloadPublicKey: issuer.publicKey,
    approvalPublicKey: approver.publicKey,
    now,
    // The longest SQLite takes: a slow disk under one process never refuses another one's write.
    writerWaitMs: 2_147_483_647,
    ...(options.anchor === undefined ? {} : { anchor: options.anchor }),
  };
  const ledger = new OrganizationLedger({ ...ledgerOptions, create: true });
  const limit = {
    tokens: 100,
    timeMs: 200_000,
    costMicros: 100,
    concurrency: 8,
    ...options.budget,
  };
  ledger.createGlobalBudget({ ...limit, ...options.constraints?.global });
  ledger.createTenant('company', { ...limit, ...options.constraints?.tenant });
  ledger.createTask('company', 'task', { ...limit, ...options.constraints?.task });
  const grant: IOrganizationGrant = {
    version: 1,
    id: 'root',
    tenant: 'company',
    task: 'task',
    actor: 'actor',
    role: 'operator',
    audience,
    parent: null,
    epoch: 1,
    notBefore: now() - 1000,
    expiresAt: now() + 200_000,
    publicKey: worker.publicKey,
    scopes: [{ resource: 'asset', operations: ['read', 'deploy'] }],
    budget: { ...limit, ...options.constraints?.grant },
  };
  ledger.registerGrant(signed('workload', grant, issuer.privateKey));
  const brokers: OrganizationBroker[] = [];
  return {
    issuer,
    approver,
    worker,
    directory,
    path,
    audience,
    ledger,
    ledgerOptions,
    grant,
    limit,
    now,
    scheduler,
    request(overrides: Partial<IOrganizationRequest> = {}): IOrganizationRequest {
      return {
        version: 1,
        grantId: grant.id,
        tenant: grant.tenant,
        task: grant.task,
        actor: grant.actor,
        audience,
        epoch: grant.epoch,
        nonce: randomUUID(),
        notBefore: now() - 100,
        expiresAt: now() + 20_000,
        operation: {
          idempotencyKey: randomUUID(),
          resource: 'asset',
          operation: 'read',
          environment: 'test',
          parameters: { message: `${koreanText.companyWordWithSmileEmoji}\n\u0000`, amount: 1 },
        },
        ...overrides,
      };
    },
    call(
      request: IOrganizationRequest,
      approval: IOrganizationEnvelope<IOrganizationApproval> | null = null,
      key = worker.privateKey,
    ): IOrganizationCall {
      return { request: signed('request', request, key), approval };
    },
    approval(
      request: IOrganizationRequest,
      overrides: Partial<IOrganizationApproval> = {},
    ): IOrganizationEnvelope<IOrganizationApproval> {
      return signed(
        'approval',
        {
          version: 1,
          id: randomUUID(),
          tenant: request.tenant,
          task: request.task,
          actor: request.actor,
          audience,
          epoch: request.epoch,
          environment: request.operation.environment,
          operationDigest: organizationOperationDigest(request),
          notBefore: now() - 100,
          expiresAt: now() + 20_000,
          ...overrides,
        },
        approver.privateKey,
      );
    },
    broker(
      actions?: readonly IOrganizationAction[],
      options: Partial<IOrganizationBrokerOptions> = {},
    ): OrganizationBroker {
      const broker = new OrganizationBroker({
        ledger,
        now,
        scheduler,
        actions: actions ?? [
          {
            resource: 'asset',
            operation: 'read',
            roles: ['operator'],
            requiresApproval: false,
            reserve: () => ({ tokens: 10, timeMs: 1000, costMicros: 10 }),
            execute: async (operation) => ({
              value: operation.parameters,
              usage: { tokens: 2, timeMs: 0, costMicros: 2 },
            }),
          },
        ],
        ...options,
      });
      brokers.push(broker);
      return broker;
    },
    cleanup(): void {
      for (const broker of brokers) broker.close();
      ledger.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
