import { RUN_ID_PATTERN, type ISubmitRunBody } from '../contracts/index.js';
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
    const run = await this.deps.intake.watch(projectId, runId, waitMs);
    if (!run) throw new DomainError('not_found', 'Run not found');
    return run;
  }

  async cancel(projectId: string, runId: string): Promise<IRun> {
    const run = await this.deps.intake.cancel(projectId, runId);
    if (!run) throw new DomainError('not_found', 'Run not found');
    return run;
  }
}
