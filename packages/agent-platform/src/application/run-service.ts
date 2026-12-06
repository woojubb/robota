import { RUN_ID_PATTERN, TERMINAL_RUN_STATUSES, type ISubmitRunBody } from '../contracts/index.js';
import type { IProject, IRun } from '../domain/records.js';
import { DomainError } from '../kernel/errors.js';
import { sha256Hex, stableStringify } from '../kernel/ids.js';
import type { CapabilityRegistry } from './capabilities/registry.js';
import type { IRunDispatcher, TDefer, TReportError } from './ports.js';
import type { IRunIntake } from './services.js';

export interface IRunServiceDeps {
  intake: IRunIntake;
  capabilities: CapabilityRegistry;
  dispatcher: IRunDispatcher;
  defer?: TDefer;
  report?: TReportError;
}

const POLL_MS = 500;

/**
 * Submitting, observing and cancelling runs on behalf of a project, whatever the entry point (HTTP, a
 * queue consumer, a scheduler). The idempotency rule lives here so every entry point shares it.
 */
export class RunService {
  constructor(private readonly deps: IRunServiceDeps) {}

  async submit(
    project: IProject,
    runId: string,
    body: ISubmitRunBody,
  ): Promise<{ run: IRun; created: boolean }> {
    if (!RUN_ID_PATTERN.test(runId)) throw new DomainError('invalid_request', 'Invalid run id');
    const capability = this.deps.capabilities.requireAvailable(body.capability);
    const request = await capability.normalize(body.request, { projectId: project.id });
    const outcome = await this.deps.intake.admit({
      projectId: project.id,
      runId,
      capability: capability.id,
      request,
      requestDigest: await sha256Hex(stableStringify([capability.id, request])),
    });
    if (outcome.created) {
      const delivery = this.deps.dispatcher
        .dispatch({ projectId: project.id, runId })
        .catch((error: unknown) => this.deps.report?.(error, 'dispatch'));
      this.deps.defer?.(delivery);
    }
    return outcome;
  }

  /** The run now, or once it settles if that happens within `waitMs`. */
  async observe(projectId: string, runId: string, waitMs = 0): Promise<IRun> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const run = await this.deps.intake.get(projectId, runId);
      if (!run) throw new DomainError('not_found', 'Run not found');
      if (TERMINAL_RUN_STATUSES.includes(run.status) || Date.now() >= deadline) return run;
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  }

  async cancel(projectId: string, runId: string): Promise<IRun> {
    const run = await this.deps.intake.cancel(projectId, runId);
    if (!run) throw new DomainError('not_found', 'Run not found');
    return run;
  }
}
