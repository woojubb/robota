import { z } from 'zod';

import type {
  IAccounts,
  IBackup,
  IDirectory,
  IKeyring,
  IMembers,
  IRunEvents,
  IRunExecution,
  IRunIntake,
  IRunRecovery,
  IWebhooks,
} from '../../application/services.js';
import { backupBody, partialLimits, remoteBrowserNetwork } from '../../contracts/schemas.js';

/**
 * The command protocol between the hosts of a split deployment. A data host runs the rules next to the
 * data and serves these, never raw storage. Each face is granted separately, so an executor, the most
 * exposed host, can claim and settle runs but cannot touch projects or keys.
 */
export interface ICommandTargets {
  directory: IDirectory;
  accounts: IAccounts;
  members: IMembers;
  intake: IRunIntake;
  execution: IRunExecution;
  recovery: IRunRecovery;
  events: IRunEvents;
  webhooks: IWebhooks;
  keyring: IKeyring;
  backup: IBackup;
}
export type TFace = keyof ICommandTargets;

/** The faces a gateway needs, and the one an executor needs. */
export const GATEWAY_FACES: readonly TFace[] = [
  'directory',
  'accounts',
  'members',
  'intake',
  'recovery',
  'events',
  'webhooks',
  'keyring',
  'backup',
];
export const EXECUTOR_FACES: readonly TFace[] = ['execution'];

type TOp<F extends TFace> = {
  face: F;
  method: keyof ICommandTargets[F] & string;
  /** The names arguments travel under, in call order. */
  args: readonly string[];
  /** What the data host accepts, checked before any rule runs. */
  input: z.ZodType;
};
const op = <F extends TFace>(
  face: F,
  method: keyof ICommandTargets[F] & string,
  shape: z.ZodRawShape = {},
): TOp<F> => ({ face, method, args: Object.keys(shape), input: z.object(shape).strict() });

// Types only: values, ranges and sizes stay with the rules and the body cap, so a split deployment
// answers a bad argument exactly as a single process does (an unknown id or secret is not found, a page
// size is clamped).
const id = z.string();
const runId = id;
const label = z.string();
const ref = z.object({ projectId: id, runId }).strict();
const owner = z.string();
const ms = z.number();
const count = z.number();
// The settlement's shape is a ledger rule (`isValidSettlement`), so it is checked there once.
const settlement = z.unknown();

/** Every operation by name, with its arguments and the shape the data host accepts for them. */
export const COMMANDS = {
  'directory.createProject': op('directory', 'createProject', {
    name: label,
    limits: partialLimits.optional(),
    ownerId: id.optional(),
  }),
  'directory.listProjects': op('directory', 'listProjects', { ownerId: id.optional() }),
  'directory.getProject': op('directory', 'getProject', { id }),
  'directory.setLimits': op('directory', 'setLimits', { id, limits: partialLimits }),
  'directory.setRemoteBrowserNetwork': op('directory', 'setRemoteBrowserNetwork', {
    id,
    network: remoteBrowserNetwork,
  }),
  'directory.setStatus': op('directory', 'setStatus', {
    id,
    status: z.enum(['active', 'suspended']),
  }),
  'directory.issueKey': op('directory', 'issueKey', { projectId: id, label }),
  'directory.listKeys': op('directory', 'listKeys', { projectId: id }),
  'directory.revokeKey': op('directory', 'revokeKey', { projectId: id, keyId: id }),
  'directory.resolveKey': op('directory', 'resolveKey', { secret: z.string() }),
  'directory.listConnections': op('directory', 'listConnections', { projectId: id }),
  'directory.putConnection': op('directory', 'putConnection', {
    projectId: id,
    name: label,
    input: z
      .object({
        kind: z.string(),
        config: z.record(z.string(), z.unknown()),
        secrets: z.record(z.string(), z.string()).optional(),
        keepSecrets: z.array(z.string()).optional(),
      })
      .strict(),
  }),
  'directory.deleteConnection': op('directory', 'deleteConnection', { projectId: id, name: label }),
  'directory.removeProject': op('directory', 'removeProject', { id }),
  'accounts.signUp': op('accounts', 'signUp', { email: label, password: label }),
  'accounts.enroll': op('accounts', 'enroll', { email: label }),
  'accounts.create': op('accounts', 'create', { email: label, password: label }),
  'accounts.verify': op('accounts', 'verify', { email: label, password: label }),
  'accounts.get': op('accounts', 'get', { id }),
  'accounts.list': op('accounts', 'list'),
  'accounts.setRole': op('accounts', 'setRole', { id, role: z.enum(['member', 'admin']) }),
  'accounts.changePassword': op('accounts', 'changePassword', {
    id,
    current: label,
    next: label,
  }),
  'accounts.confirm': op('accounts', 'confirm', {
    id,
    sessionVersion: count,
    password: label,
  }),
  'accounts.resetPassword': op('accounts', 'resetPassword', {
    id,
    sessionVersion: count,
    next: label,
  }),
  'accounts.claimMail': op('accounts', 'claimMail', {
    email: label,
    kind: z.enum(['link', 'signup']).optional(),
  }),
  'accounts.remove': op('accounts', 'remove', { id, password: label.optional() }),
  'accounts.setDisabled': op('accounts', 'setDisabled', {
    account: label,
    disabled: z.boolean(),
  }),
  'accounts.dropUnconfirmed': op('accounts', 'dropUnconfirmed', { before: z.string() }),
  'accounts.signUpOpen': op('accounts', 'signUpOpen'),
  'members.usage': op('members', 'usage', { projectId: id, capabilities: z.array(z.string()) }),
  'keyring.state': op('keyring', 'state'),
  'keyring.reseal': op('keyring', 'reseal'),
  'backup.export': op('backup', 'export'),
  'backup.size': op('backup', 'size'),
  'backup.restore': op('backup', 'restore', { backup: backupBody }),
  'intake.admit': op('intake', 'admit', {
    input: z
      .object({
        projectId: id,
        runId,
        capability: z.string(),
        request: z.unknown(),
        requestDigest: z.string(),
        submissionIdentity: z.string().optional(),
        previousRunId: runId.optional(),
        endUserId: id.optional(),
      })
      .strict(),
  }),
  'intake.retire': op('intake', 'retire', {
    input: z
      .object({
        projectId: id,
        runId,
        identity: z.string(),
        requestDigest: z.string().optional(),
        legacy: z.object({ capability: z.string(), endUserId: id }).strict().optional(),
      })
      .strict(),
  }),
  'intake.get': op('intake', 'get', { projectId: id, runId }),
  'intake.watch': op('intake', 'watch', { projectId: id, runId, waitMs: ms }),
  'intake.list': op('intake', 'list', {
    projectId: id,
    options: z.object({ limit: count, before: z.string().optional() }).strict(),
  }),
  'intake.cancel': op('intake', 'cancel', { projectId: id, runId }),
  'intake.discard': op('intake', 'discard', { projectId: id, runId }),
  'intake.discardOfEndUser': op('intake', 'discardOfEndUser', { projectId: id, endUserId: id }),
  'intake.answer': op('intake', 'answer', {
    projectId: id,
    runId,
    actionId: id,
    answer: z.unknown(),
  }),
  'intake.usage': op('intake', 'usage', { projectId: id }),
  'intake.pricing': op('intake', 'pricing'),
  'intake.statement': op('intake', 'statement', { accountId: id, month: z.string().optional() }),
  'intake.setBudget': op('intake', 'setBudget', { accountId: id, input: z.unknown() }),
  'intake.quote': op('intake', 'quote', { projectId: id, month: z.string().optional() }),
  'intake.resourceUsage': op('intake', 'resourceUsage', { projectId: id, query: z.unknown() }),
  'intake.recordResource': op('intake', 'recordResource', { projectId: id, event: z.unknown() }),
  'execution.claim': op('execution', 'claim', { ref, owner, leaseMs: ms }),
  'execution.heartbeat': op('execution', 'heartbeat', { ref, owner, leaseMs: ms }),
  // The usage is a ledger rule (`isValidUsage`), like the settlement's.
  'execution.spending': op('execution', 'spending', { ref, owner, usage: z.unknown() }),
  // Steps are bounded by a ledger rule (`measureProgress`), like the settlement.
  'execution.progress': op('execution', 'progress', { ref, owner, steps: z.array(z.unknown()) }),
  'execution.settle': op('execution', 'settle', { ref, owner, settlement }),
  'execution.connection': op('execution', 'connection', { ref, owner, name: label }),
  'execution.flagConnection': op('execution', 'flagConnection', {
    ref,
    owner,
    name: label,
    attention: z.object({ reason: z.string(), detail: z.string().optional() }).strict().optional(),
  }),
  'execution.claimConnectionRenewal': op('execution', 'claimConnectionRenewal', {
    ref,
    owner,
    name: label,
    ms,
  }),
  'execution.saveConnectionSecrets': op('execution', 'saveConnectionSecrets', {
    ref,
    owner,
    name: label,
    secrets: z.record(z.string(), z.string()),
    since: z.string(),
  }),
  'recovery.recover': op('recovery', 'recover', { limit: count }),
  'events.readEvents': op('events', 'readEvents', { after: count, limit: count }),
  'webhooks.putWebhook': op('webhooks', 'putWebhook', {
    projectId: id,
    input: z
      .object({
        url: z.string(),
        events: z.array(z.string()).optional(),
        rotateSecret: z.boolean().optional(),
      })
      .strict(),
  }),
  'webhooks.getWebhook': op('webhooks', 'getWebhook', { projectId: id }),
  'webhooks.deleteWebhook': op('webhooks', 'deleteWebhook', { projectId: id }),
  'webhooks.deliverDue': op('webhooks', 'deliverDue'),
} as const satisfies Record<string, { [F in TFace]: TOp<F> }[TFace]>;
export type TCommandName = keyof typeof COMMANDS;

export interface ICommandRequest {
  /** The protocol version; a host refuses one it does not speak. */
  v: number;
  op: string;
  input: Record<string, unknown>;
}

/** A token (several, for rotation) and the faces it opens. */
export interface ICommandGrant {
  tokens: readonly string[];
  faces: readonly TFace[];
}
