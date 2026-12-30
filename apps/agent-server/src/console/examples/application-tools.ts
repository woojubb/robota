/** A host application's private journal. No database transaction crosses a network request. */
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { stableStringify } from '@robota-sdk/agent-platform';
import type { IRunView, PlatformClient } from '@robota-sdk/agent-platform/client';
import {
  AGENT_RUN,
  answerWith,
  askedOf,
  type IAgentRunAnswer,
  type IAgentToolCall,
  type IAgentToolResult,
} from '@robota-sdk/agent-platform-robota/contract';

interface IScope {
  projectId: string;
  endUserId: string;
  runId: string;
  actionId: string;
}

export interface IReply {
  ticket: string;
  decision: 'approved' | 'declined' | 'expired' | 'cancelled';
}

type TOutcome = { status: 'done'; value: string } | { status: 'failed' };
type TPolicy = { mode: 'review' | 'allow' | 'deny'; version: string };

export interface IHost {
  now(): number;
  /** Validate arguments and read the current app permissions, preference and resource version. */
  policy(call: IAgentToolCall): TPolicy;
  /** Check authority and the expected version atomically at the destination. Use key for idempotency. */
  execute(call: IAgentToolCall, key: string, version: string): Promise<TOutcome | undefined>;
  lookup(key: string): Promise<TOutcome | undefined>;
}

interface IEntry {
  ticket: string;
  toolCallId: string;
  policy: TPolicy;
  decision?: IReply['decision'] | 'blocked';
  operation?: string;
  outcome?: TOutcome;
}

interface IPlan {
  fingerprint: string;
  entries: IEntry[];
  answer?: IAgentRunAnswer;
}

function result(entry: IEntry, call: IAgentToolCall): IAgentToolResult {
  const { toolCallId, decision, outcome } = entry;
  if (call.server !== undefined) {
    return decision === 'approved'
      ? { toolCallId, approve: true }
      : { toolCallId, approve: false, reason: decision };
  }
  if (decision === 'approved' && !outcome) throw new Error('Unconfirmed outcome');
  if (outcome?.status === 'done') return { toolCallId, output: outcome.value };
  return { toolCallId, isError: true, output: { status: outcome?.status ?? decision } };
}

type TStopped = 'stale' | 'expired' | 'cancelled' | 'advanced';

function current(run: IRunView, scope: IScope, now: number): TStopped | { fingerprint: string } {
  if (
    run.projectId !== scope.projectId ||
    run.endUserId !== scope.endUserId ||
    run.id !== scope.runId ||
    run.capability !== AGENT_RUN
  )
    return 'stale';
  if (run.status === 'cancelled') return 'cancelled';
  if (run.error?.code === 'expired') return 'expired';
  if (run.status !== 'requires_action' || run.action?.id !== scope.actionId) return 'advanced';
  if (!(now < Date.parse(run.action.expiresAt))) return 'expired';
  // The same action ID must still mean exactly the same work, including the target and arguments.
  return {
    fingerprint: createHash('sha256')
      .update(stableStringify([run.createdAt, run.action]))
      .digest('hex'),
  };
}

function journal(db: DatabaseSync, key: string, initial: () => IPlan) {
  db.exec('CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const read = () => db.prepare('SELECT body FROM actions WHERE id = ?').get(key)?.body;
  if (read() === undefined)
    db.prepare('INSERT OR IGNORE INTO actions VALUES (?, ?)').run(key, JSON.stringify(initial()));
  let before = String(read());
  const plan = JSON.parse(before) as IPlan;
  return {
    plan,
    save() {
      const next = JSON.stringify(plan);
      const saved = db
        .prepare('UPDATE actions SET body = ? WHERE id = ? AND body = ?')
        .run(next, key, before);
      if (saved.changes !== 1)
        throw new Error('Another worker advanced this action. Read it again.');
      before = next;
    },
  };
}

type TProgress =
  | { status: TStopped | 'unknown' }
  | { status: 'waiting'; tickets: { ticket: string; toolCallId: string }[] }
  | { status: 'answered'; run: IRunView };

/** Resolve scope from the signed-in session and the app's original run record. Never take it from the model or a button. */
export async function resume(
  db: DatabaseSync,
  client: Pick<PlatformClient, 'getRun' | 'answerRun'>,
  host: IHost,
  scope: IScope,
  reply?: IReply,
): Promise<TProgress> {
  const { projectId, endUserId, runId, actionId } = scope;
  const run = await client.getRun(runId);
  let state = current(run, scope, host.now());
  if (typeof state === 'string') return { status: state };
  const { fingerprint } = state;
  const expired = () => !(host.now() < Date.parse(run.action!.expiresAt));
  const calls = askedOf(run)?.toolCalls ?? [];
  if (!calls.length || new Set(calls.map((call) => call.id)).size !== calls.length)
    return { status: 'stale' };
  const key = stableStringify([projectId, endUserId, runId, actionId]);
  const { plan, save } = journal(db, key, () => ({
    fingerprint,
    entries: calls.map((call) => {
      const policy = host.policy(call);
      const ticket = randomUUID();
      return {
        toolCallId: call.id,
        ticket,
        policy,
        ...(policy.mode === 'review'
          ? {}
          : {
              decision: policy.mode === 'allow' ? 'approved' : 'blocked',
            }),
      };
    }),
  }));
  if (plan.fingerprint !== fingerprint) return { status: 'stale' };
  const { entries } = plan;

  if (reply) {
    const entry = entries.find((e) => e.ticket === reply.ticket);
    if (
      !entry ||
      entry.decision ||
      !['approved', 'declined', 'expired', 'cancelled'].includes(reply.decision)
    )
      return { status: 'stale' };
    entry.decision = reply.decision;
  }
  // A receipt describes the past. A pending grant can still be revoked.
  const changed = () =>
    entries.some((entry, i) => {
      if (entry.operation || (entry.decision && entry.decision !== 'approved')) return false;
      const policy = host.policy(calls[i]!);
      return policy.version !== entry.policy.version || policy.mode !== entry.policy.mode;
    });
  if (changed()) return { status: 'stale' };
  if (expired()) return { status: 'expired' };
  if (reply) save();
  const tickets = entries
    .filter((e) => !e.decision)
    .map(({ ticket, toolCallId }) => ({ ticket, toolCallId }));
  if (tickets.length) return { status: 'waiting', tickets };

  for (const [i, call] of calls.entries()) {
    const entry = entries[i]!;
    if (call.server !== undefined || entry.decision !== 'approved' || entry.outcome) continue;
    let outcome: TOutcome | undefined;
    if (entry.operation) {
      outcome = await host.lookup(entry.operation);
    } else {
      entry.operation = randomUUID();
      save();
      if (expired()) return { status: 'expired' };
      outcome = await host.execute(call, entry.operation, entry.policy.version);
    }
    if (!outcome) return { status: 'unknown' };
    entry.outcome = outcome;
    save();
    state = current(await client.getRun(runId), scope, host.now());
    if (typeof state === 'string') return { status: state };
    if (state.fingerprint !== fingerprint || changed()) return { status: 'stale' };
  }
  if (!plan.answer) {
    plan.answer = answerWith(calls.map((call, i) => result(entries[i]!, call)));
    save();
  }
  if (expired()) return { status: 'expired' };
  return {
    status: 'answered',
    run: await client.answerRun(runId, { actionId, answer: plan.answer }),
  };
}
