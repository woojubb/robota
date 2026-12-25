import type { IToolAppView, TUniversalMessagePart } from '@robota-sdk/agent-core';
import type { IPathProtectionPolicy } from '@robota-sdk/agent-core';
import { sumHistoryUsage } from '@robota-sdk/agent-core';
import { BackgroundTaskError, subagentExecutionRoot } from '@robota-sdk/agent-executor';

import { advisorToolLineLabel } from '../advisor/advisor-tool.js';
import { getBuiltInAgent } from '../agents/built-in-agents.js';
import { createSubagentSession } from '../assembly/create-subagent-session.js';
import { sandboxApprovalFor } from '../assembly/sandbox-approval.js';
import { requireFrameworkHost } from '../host/require-framework-host.js';
import { restoreSessionRecordIntoSession } from '../interactive/interactive-session-restore.js';
import { assertClaimedOutcomeAccepted } from '../interactive/session-authorship-gate.js';
import { decorateSessionStore } from '../interactive/session-store-view.js';
import { createChildSpendCollector } from './child-spend.js';
import { InProcessJobLog } from './in-process-job-log.js';
import { runJobTurns } from './in-process-job-turns.js';

import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { ISubagentOptions } from '../assembly/create-subagent-session.js';
import type { ISystemCommandSemanticRoles } from '../command-api/index.js';
import type { TModelAliases } from '../assembly/model-aliases.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { ILoadedContext } from '../context/context-loader.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type {
  IInteractiveSessionStore,
  TSessionLoadOutcome,
} from '../interactive/session-store-types.js';
import type { ITerminalOutput } from '@robota-sdk/agent-core';
import type {
  IAIProvider,
  IHookTypeExecutor,
  IToolWithEventService,
  TPermissionMode,
  TToolArgs,
  TTrackBackgroundHook,
} from '@robota-sdk/agent-core';
import type {
  ISubagentJobHandle,
  ISubagentJobStart,
  ISubagentRunner,
} from '@robota-sdk/agent-executor';
import type { TPermissionHandler } from '@robota-sdk/agent-session';
import type { ISandboxClient } from '@robota-sdk/agent-tools';

type TSubagentToolExecutionEvent = Parameters<
  NonNullable<IInProcessSubagentRunnerDeps['onToolExecution']>
>[0];

export interface IInProcessSubagentRunnerDeps {
  /** The platform the parent session runs on; every subagent it spawns runs on the same one. */
  host: IFrameworkHost;
  readonly pathProtection?: IPathProtectionPolicy;
  config: IResolvedConfig;
  /** The model the parent session runs on: what a subagent inherits and a child process is started with. */
  model: string;
  /** Short model names the host injects, by provider name; see `TModelAliases`. */
  modelAliases?: TModelAliases;
  /**
   * The parent's EFFECTIVE rules, read live at spawn: settings plus preset lists plus
   * command auto-allows. A subagent's `inherit-allowlist` ceiling is this allow list; the raw
   * `config.permissions` left out everything the parent's composition added. Absent → `config`.
   */
  getParentPermissionRules?: () => IResolvedConfig['permissions'];
  context: ILoadedContext;
  tools: IToolWithEventService[];
  terminal: ITerminalOutput;
  provider: IAIProvider;
  permissionMode?: TPermissionMode;
  /**
   * The parent's permission mode, read live at spawn, so a subagent started after a switch to
   * `plan` runs in `plan`. Absent → `permissionMode`, the mode the runtime was built with.
   */
  getParentPermissionMode?: () => TPermissionMode;
  permissionHandler?: TPermissionHandler;
  hooks?: ISubagentOptions['hooks'];
  hookTypeExecutors?: IHookTypeExecutor[];
  /**
   * The owner of the hooks the parent session fires without awaiting them. A runner hands it the ones
   * it fires for the parent, so the parent's shutdown follows them. Absent, nothing does.
   */
  trackBackgroundHook?: TTrackBackgroundHook;
  onTextDelta?: (delta: string) => void;
  onToolExecution?: (event: {
    type: 'start' | 'end';
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    executionId?: string;
    /** The source's view of the result, for a surface that can host one; never model context. */
    view?: IToolAppView;
  }) => void;
  customAgentRegistry?: (name: string) => IAgentDefinition | undefined;
  /**
   * Injectable built-in agent set, consulted after `customAgentRegistry` and before
   * `agentDefinitions`. A type it does not name is looked up in `agentDefinitions` next, so it
   * removes no built-in that roster holds. After that the child-process runner fails, and the
   * in-process runner falls back to `BUILT_IN_AGENTS`.
   */
  builtInAgents?: readonly IAgentDefinition[];
  /**
   * The PARENT's resolved agent roster — discovered definitions merged over the built-in tier.
   *
   * The agent axis. A runner in another process does not resolve an unknown type by importing
   * `getBuiltInAgent` from this package's barrel: that is the "compose from imported defaults
   * instead of from the product" shape the provider and tool axes avoid too.
   * The parent already knows the answer — `buildAgentRuntime` computes this list —
   * so carrying it is what lets the child stop asking the framework.
   *
   * Consulted AFTER `customAgentRegistry` and `builtInAgents`, by both runners. Absent ⇒ the
   * composition root offered no roster; `agent-subagent-runner` then fails closed rather than
   * silently resolving against a set the product never chose, while the in-process runner — which
   * lives in the package that OWNS the built-ins — falls back to them.
   */
  agentDefinitions?: readonly IAgentDefinition[];
  commandSemanticRoles?: ISystemCommandSemanticRoles;
  modelCommandToolPrefix?: string;
  /**
   * Which session-assembly tiers the PARENT's tool surface carried.
   *
   * The in-process runner does not read it — it receives the parent's already-assembled `tools`. A
   * runner that rebuilds the surface in another process does, and this is the only place the parent's
   * choice is still in scope. Without it the child assembles a DIFFERENT surface from the sibling
   * that shares this contract, which is an asymmetry between the two runners.
   */
  sessionTiers?: { readonly includeGoalTool?: boolean };
  /**
   * The parent's sandbox and the NAME a child uses to rebuild one like it.
   *
   * A live client cannot cross a process boundary; `(type, snapshotId)` can. Both halves are carried
   * because either alone is worse than neither — a snapshot with no registered type is a reference
   * nothing opens, and a type with no snapshot rebuilds an EMPTY sandbox, which is a child that looks
   * sandboxed while sharing none of the parent's state.
   */
  sandboxClient?: ISandboxClient;
  sandboxType?: string;
  /**
   * The interactive-session record store a job's `resumeSessionId` names a record in — the
   * store `/fork` wrote the copy to. The runner uses it to restore the copied conversation and assembled
   * system message into the child session before the first turn and to persist the child's new turns;
   * the conversation itself never travels on the request. A fork job on a runner with no
   * store fails, stated as such, rather than starting empty.
   */
  resumeSessionStore?: IInteractiveSessionStore;
}

export type TSubagentRunnerFactory = (deps: IInProcessSubagentRunnerDeps) => ISubagentRunner;

/**
 * Both runners consult the same sources in the same ORDER: custom registry, injected set, then the
 * parent's roster. They differ only in the last resort, and only because of where each one lives.
 *
 * `agentDefinitions` is documented on the shared deps type, so both runners must honour it: wiring
 * it in the child-process runner alone would leave a caller that supplied it silently ignored here.
 * A field one implementer honours and the other drops is an asymmetry between the runners.
 *
 * This runner keeps `getBuiltInAgent` as the last resort, and that is not the axis violation: it is
 * the framework's own runner reading the framework's own built-ins, in the package that owns them.
 * The violation would be a NEUTRAL package importing them across a process boundary to compose a
 * surface the product has already decided — which is why `agent-subagent-runner` fails closed
 * instead.
 */
function resolveAgentDefinition(
  agentType: string,
  deps: Pick<
    IInProcessSubagentRunnerDeps,
    'customAgentRegistry' | 'builtInAgents' | 'agentDefinitions'
  >,
): IAgentDefinition {
  const definition =
    deps.customAgentRegistry?.(agentType) ??
    deps.builtInAgents?.find((agent) => agent.name === agentType) ??
    deps.agentDefinitions?.find((agent) => agent.name === agentType) ??
    getBuiltInAgent(agentType);
  if (!definition) {
    throw new Error(`Unknown agent type: ${agentType}`);
  }
  return definition;
}

function applyRequestOverrides(
  definition: IAgentDefinition,
  job: ISubagentJobStart,
): IAgentDefinition {
  return {
    ...definition,
    ...(job.request.model ? { model: job.request.model } : {}),
    ...(job.request.effort !== undefined ? { effort: job.request.effort } : {}),
    ...(job.request.allowedTools ? { tools: job.request.allowedTools } : {}),
    ...(job.request.disallowedTools ? { disallowedTools: job.request.disallowedTools } : {}),
  };
}

function extractFirstArg(toolArgs?: TToolArgs): string | undefined {
  if (!toolArgs) return undefined;
  const firstValue = Object.values(toolArgs)[0];
  if (firstValue === undefined) return undefined;
  return typeof firstValue === 'object' ? JSON.stringify(firstValue) : String(firstValue);
}

function assertSupportedIsolation(job: ISubagentJobStart): void {
  if (job.request.isolation === 'worktree') {
    // The message names the recovery because this is where the operator meets it: the manager marks
    // the task failed and shows this text, after the command that spawned it has already returned.
    throw new Error(
      'Worktree isolation requires a runtime shell subagent runner, and this session runs subagents ' +
        'in-process. Ask for the job without isolation — `/fork --same-dir`, or `isolation: "none"` ' +
        'on a spawn — or run under a composition whose providers the child process can rebuild.',
    );
  }
}

/**
 * A job that names a session record restores it — messages and assembled system message —
 * into the freshly built child before its first turn. Only the id reached this runner; the record is
 * read here and reused by the child Session for turn persistence. No store means the fork cannot be
 * honoured, and that is a failed job, not an empty one.
 */
function resumeRequestedRecord(
  job: ISubagentJobStart,
  session: ReturnType<typeof createSubagentSession>,
  resumed: IResumedRecord,
): void {
  const resumeSessionId = job.request.resumeSessionId;
  if (resumeSessionId === undefined) return;
  if (resumed.store === undefined || resumed.outcome === undefined) {
    throw new Error(
      `Subagent job ${job.taskId} asks to resume session ${resumeSessionId}, but this runner was ` +
        'composed without a session record store (resumeSessionStore).',
    );
  }
  restoreSessionRecordIntoSession(resumed.store, resumeSessionId, session, resumed.outcome);
}

/** The store a job's session saves through, the read its claim made, and how the claim ends. */
interface IResumedRecord {
  readonly store: IInteractiveSessionStore | undefined;
  readonly outcome?: TSessionLoadOutcome;
  release(): void;
}

/**
 * A job that resumes a record claims it for as long as it runs, as every session this process runs
 * does: the claim's read is what the job restores from (it takes over the record `/fork` left for the
 * job), and a record a store that seals calls unverified is refused, never run — a job has no one to
 * accept it. Every save of the job's id then carries the claim.
 */
function claimRequestedRecord(
  job: ISubagentJobStart,
  store: IInteractiveSessionStore | undefined,
): IResumedRecord {
  const resumeSessionId = job.request.resumeSessionId;
  if (resumeSessionId === undefined || store === undefined) {
    return { store, release: () => undefined };
  }
  // Fail closed: a store that cannot claim cannot gate what the job restores from.
  if (typeof store.claim !== 'function') {
    throw new TypeError('A session store must offer claim: every session claims its record.');
  }
  const claim = store.claim(resumeSessionId);
  try {
    assertClaimedOutcomeAccepted(resumeSessionId, claim.outcome, undefined);
  } catch (error) {
    claim.release();
    throw error;
  }
  return {
    store: decorateSessionStore(store, {
      save: (record, options) => {
        if (record.id === resumeSessionId) {
          // The job restored only what the gate let in, so what it saves under its claim is the owner's.
          store.save(record, { ...options, claim, provenance: 'owner' });
        } else if (options === undefined) store.save(record);
        else store.save(record, options);
      },
    }),
    outcome: claim.outcome,
    release: () => claim.release(),
  };
}

/** What reading the log of a job that ended says: the session is gone, and where the conversation is. */
function endedJobLogError(job: ISubagentJobStart, resumeSessionId: string | undefined): Error {
  return new BackgroundTaskError(
    'runner',
    resumeSessionId === undefined
      ? `The job ${job.taskId} has ended and keeps no log in this process.`
      : `The job ${job.taskId} has ended; its conversation is saved with the forked session ${resumeSessionId}.`,
  );
}

function emitToolExecutionEvent(
  job: ISubagentJobStart,
  event: TSubagentToolExecutionEvent,
  tools: readonly IToolWithEventService[],
): void {
  if (event.type === 'start') {
    const label = advisorToolLineLabel(
      event.toolName,
      tools.map((tool) => tool.schema),
    );
    job.emit?.({
      type: 'background_task_tool_start',
      toolName: event.toolName,
      firstArg: label ?? extractFirstArg(event.toolArgs),
    });
    return;
  }

  job.emit?.({
    type: 'background_task_tool_end',
    toolName: event.toolName,
    success: event.success ?? true,
  });
}

/** Best-effort total token usage of a finished subagent session; never throws. */
function readSubagentUsage(
  session: ReturnType<typeof createSubagentSession>,
): ReturnType<typeof sumHistoryUsage> {
  try {
    return sumHistoryUsage(session.getFullHistory());
  } catch {
    // allow-fallback: usage capture is auxiliary — a failure to read history must not fail the subagent run
    return undefined;
  }
}

/**
 * The parent config members a subagent assembly reads, with the rules its gate actually enforces in
 * place of the settings file's and the model the parent session runs on.
 */
export function parentConfigWithEffectiveRules(
  deps: Pick<IInProcessSubagentRunnerDeps, 'config' | 'model' | 'getParentPermissionRules'>,
): ISubagentOptions['parentConfig'] {
  const { config } = deps;
  return {
    provider: { model: deps.model },
    permissions: deps.getParentPermissionRules?.() ?? config.permissions,
    defaultTrustLevel: config.defaultTrustLevel,
    ...(config.hooks === undefined ? {} : { hooks: config.hooks }),
  };
}

/**
 * The approval a subagent's session takes from the sandbox its inherited tools run under. Those tools
 * are the parent's, wrapped by this same instance, so the approval knows what the tools' sandbox knows.
 * A background policy's ceiling is still checked first: this decides only calls inside it.
 */
export function subagentCommandSandbox(
  sandboxClient: ISandboxClient | undefined,
): Pick<ISubagentOptions, 'commandSandbox'> {
  return sandboxClient?.autoApproves !== undefined
    ? { commandSandbox: sandboxApprovalFor(sandboxClient) }
    : {};
}

export function createInProcessSubagentRunner(deps: IInProcessSubagentRunnerDeps): ISubagentRunner {
  requireFrameworkHost(deps.host, 'createInProcessSubagentRunner');
  return {
    start(job: ISubagentJobStart): ISubagentJobHandle {
      assertSupportedIsolation(job);
      const definition = resolveAgentDefinition(job.request.agentType, deps);
      const resumed = claimRequestedRecord(job, deps.resumeSessionStore);
      try {
        return startClaimed(job, definition, resumed);
      } catch (error) {
        resumed.release();
        throw error;
      }
    },
  };

  function startClaimed(
    job: ISubagentJobStart,
    definition: IAgentDefinition,
    resumed: IResumedRecord,
  ): ISubagentJobHandle {
    const resumeSessionId = job.request.resumeSessionId;
    const log = new InProcessJobLog();
    const spend = createChildSpendCollector();
    const session = createSubagentSession({
      host: deps.host,
      pathProtection: deps.pathProtection,
      agentDefinition: applyRequestOverrides(definition, job),
      parentConfig: parentConfigWithEffectiveRules(deps),
      ...(deps.modelAliases !== undefined ? { modelAliases: deps.modelAliases } : {}),
      parentContext: deps.context,
      parentTools: deps.tools,
      provider: deps.provider,
      terminal: deps.terminal,
      // The root the job runs in. `process.cwd()` is the PARENT's directory.
      cwd: subagentExecutionRoot(job),
      ...(resumeSessionId !== undefined ? { sessionId: resumeSessionId } : {}),
      ...(resumeSessionId !== undefined && resumed.store !== undefined
        ? { sessionStore: resumed.store }
        : {}),
      permissionMode: deps.getParentPermissionMode?.() ?? deps.permissionMode,
      ...(deps.commandSemanticRoles ? { commandSemanticRoles: deps.commandSemanticRoles } : {}),
      ...(deps.modelCommandToolPrefix
        ? { modelCommandToolPrefix: deps.modelCommandToolPrefix }
        : {}),
      // Carry the task's permission policy + its own tool lists so the child session gates tool
      // calls by policy BEFORE the inherited session mode (deny/preapproved bind even under bypass).
      ...(job.request.permissionPolicy !== undefined
        ? { permissionPolicy: job.request.permissionPolicy }
        : {}),
      ...(job.request.allowedTools !== undefined
        ? { taskAllowedTools: job.request.allowedTools }
        : {}),
      ...(job.request.disallowedTools !== undefined
        ? { taskDisallowedTools: job.request.disallowedTools }
        : {}),
      permissionHandler: bindRequester(deps.permissionHandler, job),
      ...subagentCommandSandbox(deps.sandboxClient),
      hooks: deps.hooks,
      hookTypeExecutors: deps.hookTypeExecutors,
      trackBackgroundHook: deps.trackBackgroundHook,
      onTextDelta: (delta) => {
        job.emit?.({ type: 'background_task_text_delta', delta });
        deps.onTextDelta?.(delta);
      },
      onProviderCall: spend.observe,
      onCompact: () => log.ignore(session.getHistory()),
      onToolExecution: (event) => {
        emitToolExecutionEvent(job, event, deps.tools);
        deps.onToolExecution?.(event);
      },
    });
    resumeRequestedRecord(job, session, resumed);

    // The inherited history and future compaction summaries are not part of the job's own log.
    log.ignore(session.getHistory());
    const turns = runJobTurns(
      {
        run: async (prompt) => {
          log.startTurn(prompt);
          try {
            return await session.run(prompt);
          } finally {
            log.capture(session.getHistory());
          }
        },
      },
      job.request.prompt,
      job.taskId,
    );
    return {
      taskId: job.taskId,
      result: turns.result
        .then((output) => {
          // Capture the subagent's total token usage so the parent log can
          // attribute it to this agent as a source. Best-effort — never let usage capture fail the run.
          const usage = readSubagentUsage(session);
          const spendByModel = spend.spendByModel();
          return {
            taskId: job.taskId,
            output,
            ...(usage ? { usage } : {}),
            ...(spendByModel ? { spendByModel } : {}),
          };
        })
        // The job's run is the whole of what it saves; its claim ends with it, however it ends.
        .finally(() => {
          log.clear();
          resumed.release();
        }),
      cancel: () => {
        turns.end();
        log.clear();
        session.abort();
        // The run is still ending, and fires its last hooks as it does: the parent's owner of hooks
        // follows it to its end, or a shutdown would find none and be over before they run.
        deps.trackBackgroundHook?.(turns.result);
        return Promise.resolve();
      },
      send: (prompt) => turns.send(prompt),
      readLog: (cursor) => {
        if (turns.ended) return Promise.reject(endedJobLogError(job, resumeSessionId));
        log.capture(session.getHistory());
        return Promise.resolve(log.page(job.taskId, cursor));
      },
    };
  }
}

/**
 * Bind this job's requester identity onto the parent's own approver — the SAME way
 * `child-process-subagent-runner.ts`'s `permissionApprover` does — so an in-process background
 * agent's permission prompt is attributed too ("Background agent <type> wants to …"), not just a
 * child-process one. Built from the parent's own job record (`job.request.agentType`, `job.taskId`),
 * never from anything the agent itself supplies. `undefined` stays `undefined` (no approver at all,
 * the same fail-closed default the enforcer applies with none).
 */
function bindRequester(
  handler: TPermissionHandler | undefined,
  job: ISubagentJobStart,
): TPermissionHandler | undefined {
  if (handler === undefined) return undefined;
  const requester = {
    kind: 'background-agent' as const,
    label: job.request.agentType,
    taskId: job.taskId,
  };
  return (toolName, toolArgs, context) => handler(toolName, toolArgs, { ...context, requester });
}
