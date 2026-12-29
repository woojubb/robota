import {
  END_USER_ID_PATTERN,
  END_USER_ID_RULE,
  RUN_ID_PATTERN,
  RUN_ID_RULE,
  type IAnswerRunBody,
  type IRunDeletionView,
  type IRetireRunBody,
  type IRetireRunView,
  type ISubmitRunBody,
} from '../contracts/index.js';
import type { ICapabilityContext } from '../domain/capability.js';
import type { IProject, IRun } from '../domain/records.js';
import { parseSubmitRun } from '../contracts/schemas.js';
import { DomainError, isOptionRefusal } from '../kernel/errors.js';
import { sha256Hex, stableStringify } from '../kernel/ids.js';
import type { CapabilityRegistry } from './capabilities/registry.js';
import {
  reportDispatchFailure,
  type IRunDispatcher,
  type TDefer,
  type TReportError,
} from './ports.js';
import type { IRunIntake } from './services.js';

export interface IRunServiceDeps {
  intake: IRunIntake;
  /** Public connection settings that a capability can resolve at admission. */
  connections?: (projectId: string) => Promise<ICapabilityContext['connections']>;
  capabilities: CapabilityRegistry;
  dispatcher: IRunDispatcher;
  defer?: TDefer;
  report?: TReportError;
}

/**
 * Submitting, observing and cancelling runs on behalf of a project, whatever the entry point (HTTP, a
 * queue consumer, a scheduler). The idempotency rule lives here so every entry point shares it.
 */
export class RunService {
  constructor(private readonly deps: IRunServiceDeps) {}

  /** Discovery and admission must see the same project and only its current public settings. */
  async capabilityContext(project: IProject): Promise<ICapabilityContext> {
    return {
      projectId: project.id,
      ...(project.ownerId !== undefined ? { ownerId: project.ownerId } : {}),
      connections: (await this.deps.connections?.(project.id)) ?? [],
    };
  }

  private async normalized(project: IProject, body: ISubmitRunBody, forRetirement = false) {
    const capability = forRetirement
      ? this.deps.capabilities.requireKnown(body.capability)
      : this.deps.capabilities.requireAvailable(body.capability);
    if (body.previousRunId !== undefined && !RUN_ID_PATTERN.test(body.previousRunId))
      throw new DomainError('invalid_request', `previousRunId: ${RUN_ID_RULE}`);
    if (body.endUserId !== undefined) checkEndUserId(body.endUserId);
    const context = await this.capabilityContext(project);
    let request: unknown;
    try {
      request = await capability.normalize(body.request, context);
    } catch (error) {
      // Only a definitive capability refusal can stand in for a missing digest during retirement.
      // A permission failure while loading connections must still fail the lookup.
      if (error instanceof DomainError && isOptionRefusal(error.code, error.detail.reason))
        return { refusal: error };
      throw error;
    }
    const { previousRunId: previous, endUserId } = body;
    const requestDigest = await sha256Hex(
      stableStringify([
        capability.id,
        request,
        ...(previous ? [previous] : []),
        ...(endUserId ? [{ endUserId }] : []),
      ]),
    );
    return { capability, request, requestDigest, context, previous, endUserId };
  }

  async submit(
    project: IProject,
    runId: string,
    body: ISubmitRunBody,
  ): Promise<{ run: IRun; created: boolean }> {
    if (!RUN_ID_PATTERN.test(runId))
      throw new DomainError('invalid_request', `runId: ${RUN_ID_RULE}`);
    const normalized = await this.normalized(project, body);
    if (normalized.refusal) throw normalized.refusal;
    const { capability, request, requestDigest, context, previous, endUserId } = normalized;
    const submissionIdentity = await sha256Hex(stableStringify(['submission', body]));
    try {
      capability.check?.(request, context);
    } catch (error) {
      // Looked up only here, so a submission that passes costs no second command.
      const taken = await this.deps.intake.get(project.id, runId);
      if (taken?.requestDigest === requestDigest) return { run: taken, created: false };
      throw error;
    }
    const outcome = await this.deps.intake.admit({
      projectId: project.id,
      runId,
      capability: capability.id,
      request,
      requestDigest,
      submissionIdentity,
      ...(previous ? { previousRunId: previous } : {}),
      ...(endUserId ? { endUserId } : {}),
    });
    if (outcome.created) this.dispatch(outcome.run);
    return outcome;
  }

  /** Fence an id before cleanup, including when an earlier submission is still in flight. */
  async retire(project: IProject, runId: string, body: IRetireRunBody): Promise<IRetireRunView> {
    if (!RUN_ID_PATTERN.test(runId))
      throw new DomainError('invalid_request', `runId: ${RUN_ID_RULE}`);
    if ('legacy' in body) {
      const identity = await sha256Hex(stableStringify(['legacy', body.legacy]));
      return this.deps.intake.retire({
        projectId: project.id,
        runId,
        identity,
        legacy: body.legacy,
      });
    }
    const identity = await sha256Hex(stableStringify(['submission', body.submission]));
    let requestDigest: string | undefined;
    try {
      requestDigest = (await this.normalized(project, parseSubmitRun(body.submission), true))
        .requestDigest;
    } catch (error) {
      if (
        !(error instanceof DomainError) ||
        (error.code !== 'invalid_request' && error.code !== 'capability_unavailable')
      ) {
        const present = await this.deps.intake.get(project.id, runId);
        if (present?.submissionIdentity !== identity) throw error;
      }
      // A definitively refused request may still be fenced when the id is absent.
    }
    return this.deps.intake.retire({
      projectId: project.id,
      runId,
      identity,
      ...(requestDigest ? { requestDigest } : {}),
    });
  }

  /**
   * Answer the action a waiting run asked, and send its next segment to an executor. The run's own
   * capability validates the answer against what it asked.
   */
  async answer(projectId: string, runId: string, body: IAnswerRunBody): Promise<IRun> {
    const run = await this.deps.intake.get(projectId, runId);
    if (!run) throw new DomainError('not_found', 'Run not found');
    if (run.status !== 'requires_action' || !run.action)
      throw new DomainError('run_conflict', 'This run is not waiting for an answer');
    const capability = this.deps.capabilities.requireAvailable(run.capability);
    if (!capability.normalizeAnswer)
      throw new DomainError('invalid_request', 'This capability takes no answers');
    const value = capability.normalizeAnswer(body.answer, run.action.request);
    const next = await this.deps.intake.answer(projectId, runId, body.actionId, value);
    if (!next) throw new DomainError('not_found', 'Run not found');
    this.dispatch(next);
    return next;
  }

  private dispatch({ projectId, id: runId, reserved }: IRun): void {
    const delivery = this.deps.dispatcher
      .dispatch({ projectId, runId, ...(reserved ? { reserved } : {}) })
      .catch((error: unknown) => reportDispatchFailure(this.deps.report, error));
    this.deps.defer?.(delivery);
  }

  /** The run now, or as soon as it changes if that happens within `waitMs`. */
  async observe(projectId: string, runId: string, waitMs = 0): Promise<IRun> {
    const run = await this.deps.intake.watch(projectId, runId, waitMs);
    if (!run) throw new DomainError('not_found', 'Run not found');
    return run;
  }

  /** Cancel what the project has queued or running, which its concurrency limit keeps to a page. */
  async cancelWorking(projectId: string): Promise<void> {
    const { runs } = await this.deps.intake.list(projectId, { limit: 100 });
    for (const run of runs)
      if (run.status === 'queued' || run.status === 'running')
        await this.deps.intake.cancel(projectId, run.id);
  }

  async cancel(projectId: string, runId: string): Promise<IRun> {
    const run = await this.deps.intake.cancel(projectId, runId);
    if (!run) throw new DomainError('not_found', 'Run not found');
    return run;
  }

  discard(projectId: string, runId: string): Promise<IRunDeletionView> {
    return this.deps.intake.discard(projectId, runId);
  }

  async discardOfEndUser(projectId: string, endUserId: string): Promise<IRunDeletionView> {
    checkEndUserId(endUserId);
    return this.deps.intake.discardOfEndUser(projectId, endUserId);
  }
}

function checkEndUserId(endUserId: string): void {
  if (!END_USER_ID_PATTERN.test(endUserId))
    throw new DomainError('invalid_request', `endUserId: ${END_USER_ID_RULE}`);
}
