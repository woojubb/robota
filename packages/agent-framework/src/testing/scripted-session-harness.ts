/**
 * Framework-level functional session harness.
 *
 * Builds a REAL {@link InteractiveSession} — real agent loop, builtin tools, persistence, events —
 * driven by the deterministic scripted provider (no CLI, no network, no live LLM), in an isolated
 * temp workspace. This is the agent's standard way to prove a framework capability actually works
 * end to end; the CLI is a thin wrapper and must not be the place feature behaviour is verified.
 *
 * The kit is organized for long-term growth: a builder ({@link scriptedSession}), composable
 * drivers ({@link ScriptedSessionHarness.submit}/{@link ScriptedSessionHarness.runGoal}/
 * {@link ScriptedSessionHarness.awaitEvent}), and inspectors (history, session record, files,
 * tool calls, events). New capability drivers/inspectors are added as methods without breaking
 * callers. Exported only via `@robota-sdk/agent-framework/testing`; never import from runtime code.
 */

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  createScriptedProvider,
  createReplayProvider,
  createRecordingProvider,
} from '@robota-sdk/agent-core/testing';
import { createDefaultBackgroundTaskRunners } from '@robota-sdk/agent-executor/node';
import { NodeSessionLogSink, NodeSessionStore } from '@robota-sdk/agent-session/node';
import type { IGoalStartOptions } from '../goal/index.js';
import type { IContributionSource } from '../contributions/contribution-source.js';
import type { ISkillRootDescriptor } from '../commands/skill-source.js';

import { createTestFrameworkHost } from './framework-host.js';
import { peerTurnOptions } from './harness-peer-driver.js';
import {
  logEntriesOf,
  logsDirOf,
  readWorkspaceFile,
  transcriptOf,
  transcriptPathOf,
  workspaceFileExists,
  workspaceFiles,
} from './harness-workspace-inspectors.js';
import { InteractiveSession } from '../interactive/index.js';
import { createNodeHostSettingsSource } from '../config/node-host-settings-source.js';

import type { IToolCallHandoffPolicy } from '../assembly/index.js';
import type { ICommandModule } from '../command-api/index.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type {
  IAIProvider,
  IChatOptions,
  IToolWithEventService,
  IUserInteraction,
  THooksConfig,
  TPermissionMode,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';
import type { IBackgroundTaskRunner } from '@robota-sdk/agent-executor';
import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type {
  IExecutionResult,
  IGoalState,
  IInteractiveSessionEvents,
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
  ITerminalHandoff,
  IToolSummary,
  TInteractiveEventName,
} from '@robota-sdk/agent-interface/session';

/** Options for {@link scriptedSession}. Provide exactly one of `turns`, `cassette`, or `record`. */
export interface IScriptedSessionOptions {
  /** Scripted assistant turns replayed deterministically through the real loop. */
  turns?: readonly TScriptedTurn[];
  /**
   * Answer model-issued questions (AskUserQuestion) programmatically. When set, the harness
   * subscribes to the session's `ask_request` event and answers via `resolveAsk`. Absent ⇒
   * nothing subscribes, so a model-issued question fails closed (each question `cancelled`) — the
   * headless no-human path.
   */
  askHandler?: IUserInteraction['ask'];
  /**
   * Path to a recorded cassette. Replays a real model's captured prompts + tool-use
   * deterministically through the real loop. The workspace path is rewritten/scrubbed automatically.
   */
  cassette?: string;
  /**
   * Record mode: drive the session with a REAL provider and capture every interaction to
   * `toCassette` for later deterministic replay. Used in a one-off keyed record run, not in CI.
   */
  record?: { provider: IAIProvider; toCassette: string };
  /** Awaited before every provider call, so a test can hold a turn open while it observes. */
  beforeProviderCall?: () => Promise<void>;
  /** Seed files written into the workspace before the session starts (workspace-relative paths). */
  files?: Record<string, string>;
  /** Persist sessions to a real store in the workspace (enables resume/record assertions). */
  persistence?: boolean;
  /**
   * Reuse an existing workspace directory instead of a fresh temp one. Required for multi-session
   * resume/fork (the resumed session must read the same store). The harness does not delete a
   * workspace it did not create.
   */
  cwd?: string;
  /** Explicit host-issued project authority for contribution-discovery fixtures. */
  projectAccess?: TWorkspaceProjectAccess;
  /** Explicit host contribution sources used by skill discovery fixtures. */
  contributionSources?: readonly IContributionSource[];
  /** Ordered host-owned skill roots used by skill discovery fixtures. */
  skillRoots?: readonly ISkillRootDescriptor[];
  resolveDefaultLoopPrompt?: () => string;
  /** Ordered host-owned agent-definition roots for discovery tests. */
  agentDefinitionRoots?: readonly string[];
  /** Resume a persisted session by id (multi-session). Requires `persistence` + the same `cwd`. */
  resumeSessionId?: string;
  /** Fork the resumed session into a new id while restoring its context (multi-session). */
  forkSession?: boolean;
  /** The session is the target of a `/cd` from this directory. */
  workspaceMovedFrom?: string;
  /** Command modules composed into the session (e.g. the `/goal` module). */
  commandModules?: readonly ICommandModule[];
  /** Enable the real background-task runners for schedule/monitor functional tests. */
  backgroundTasks?: boolean;
  /** Permission posture. Defaults to `bypassPermissions` so tools run unattended. */
  permissionMode?: TPermissionMode;
  /** Pre-approved tool names. */
  allowedTools?: string[];
  /** Denied tool names (deny wins over allow). */
  deniedTools?: string[];
  /**
   * Permission PATTERNS (`Bash(rm *)`), as a user's settings file would carry them — read through a
   * host settings source, the route the product uses. Tool-name lists are `allowedTools`/`deniedTools`.
   */
  permissions?: { allow?: string[]; deny?: string[]; ask?: string[] };
  /** Hook configuration, written into the same user settings file as `permissions`. */
  hooks?: THooksConfig;
  /** A sandbox client, as a product that confines commands supplies one. */
  sandboxClient?: ISandboxClient;
  /** Skip AGENTS.md/CLAUDE.md and plugin discovery for determinism. Defaults to `true`. */
  bare?: boolean;
  /** Cap on agentic rounds per submit. */
  maxTurns?: number;
  /** The model the session names; defaults to the scripted double's own name, which the double ignores. */
  model?: string;
  /** Inject a (fake) terminal-handoff capability to exercise the handoff orchestration. */
  terminalHandoff?: ITerminalHandoff;
  /** Additional tools registered alongside the default CLI tools (e.g. a fake slow MCP-like tool). */
  additionalTools?: IToolWithEventService[];
  /** Runtime-composed background task runners (e.g. the `tool-invocation` runner). */
  backgroundTaskRunners?: IBackgroundTaskRunner[];
  /** Hand a main-turn tool call exceeding its threshold to a background task. */
  toolCallHandoff?: IToolCallHandoffPolicy;
}

/** The context budget the harness states for the session, since its scripted provider declares none. */
const SCRIPTED_CONTEXT_WINDOW = 200_000;

/** The model name a harness session carries when the test names none; the scripted provider ignores it. */
const SCRIPTED_MODEL = 'scripted-model';

const COLLECTED_EVENTS: readonly TInteractiveEventName[] = [
  'text_delta',
  'tool_start',
  'tool_end',
  'thinking',
  'thinking_delta',
  'complete',
  'interrupted',
  'error',
  'context_update',
  'goal_event',
  'turn_source',
  'user_message',
  // The tracker's forwarded background-task lifecycle events.
  'background_task_event',
];

/**
 * A live, scripted, isolated functional-test session. Construct via {@link scriptedSession};
 * always `await dispose()` in a test teardown.
 */
export class ScriptedSessionHarness {
  /** Absolute path of the isolated temp workspace. */
  readonly cwd: string;
  /** The real session under test. */
  readonly session: InteractiveSession;
  /** Message arrays of every provider chat() call, in order, for request assertions. */
  readonly requests: TUniversalMessage[][] = [];
  /** The tool schemas each provider chat() call carried, in order, as the provider was sent them. */
  readonly requestTools: Array<IChatOptions['tools']> = [];

  private readonly events = new Map<TInteractiveEventName, unknown[][]>();
  private readonly completions: IExecutionResult[] = [];
  private sessionStore?: IInteractiveSessionStore;
  private readonly ownsWorkspace: boolean;
  private disposed = false;

  constructor(options: IScriptedSessionOptions) {
    const modes = [options.turns, options.cassette, options.record].filter(
      (mode) => mode !== undefined,
    );
    if (modes.length !== 1) {
      throw new Error('scriptedSession requires exactly one of `turns`, `cassette`, or `record`.');
    }
    this.ownsWorkspace = options.cwd === undefined;
    this.cwd = options.cwd ?? realpathSync(mkdtempSync(join(tmpdir(), 'agent-fxn-')));
    try {
      this.session = this.startSession(options);
    } catch (error) {
      // Nobody can dispose of a harness that was never built.
      this.removeOwnWorkspace();
      throw error;
    }
  }

  private startSession(options: IScriptedSessionOptions): InteractiveSession {
    if (this.ownsWorkspace) {
      for (const [relPath, content] of Object.entries(options.files ?? {})) {
        const abs = join(this.cwd, relPath);
        mkdirSync(dirname(abs), { recursive: true });
        writeFileSync(abs, content, 'utf8');
      }
    }

    let base: IAIProvider;
    if (options.cassette) {
      base = createReplayProvider({
        cassettePath: options.cassette,
        scrub: [this.cwd],
        rewriteCwd: this.cwd,
      });
    } else if (options.record) {
      base = createRecordingProvider({
        provider: options.record.provider,
        cassettePath: options.record.toCassette,
        recordCwd: this.cwd,
      });
    } else {
      base = createScriptedProvider(this.substituteWorkspacePath(options.turns ?? [])).provider;
    }
    // Capture every scripted or cassette request uniformly.
    const provider: IAIProvider = {
      ...base,
      chat: async (messages, chatOptions) => {
        this.requests.push([...messages]);
        this.requestTools.push(chatOptions?.tools?.map((tool) => ({ ...tool })));
        await options.beforeProviderCall?.();
        return base.chat(messages, chatOptions);
      },
    };
    const persistenceDir = join(this.cwd, '.agent', 'sessions');
    this.sessionStore = options.persistence
      ? new NodeSessionStore(persistenceDir, { sealing: 'plain' })
      : undefined;
    let userSettingsPath: string | undefined;
    if (options.permissions !== undefined || options.hooks !== undefined) {
      userSettingsPath = join(this.cwd, '.agent-test-user-settings.json');
      const settings = {
        ...(options.permissions !== undefined ? { permissions: options.permissions } : {}),
        ...(options.hooks !== undefined ? { hooks: options.hooks } : {}),
      };
      writeFileSync(userSettingsPath, JSON.stringify(settings), 'utf8');
    }
    const session = new InteractiveSession({
      host: createTestFrameworkHost(),
      cwd: this.cwd,
      provider,
      // The scripted double declares no model's window, so the harness states the budget a host would.
      contextMaxTokens: SCRIPTED_CONTEXT_WINDOW,
      ...(userSettingsPath !== undefined
        ? { userSettingsSources: [createNodeHostSettingsSource('user', userSettingsPath)] }
        : {}),
      ...(options.projectAccess ? { projectAccess: options.projectAccess } : {}),
      ...(options.sandboxClient ? { sandboxClient: options.sandboxClient } : {}),
      ...(options.contributionSources !== undefined
        ? { contributionSources: options.contributionSources }
        : {}),
      ...(options.skillRoots !== undefined ? { skillRoots: options.skillRoots } : {}),
      ...(options.resolveDefaultLoopPrompt
        ? { resolveDefaultLoopPrompt: options.resolveDefaultLoopPrompt }
        : {}),
      ...(options.agentDefinitionRoots !== undefined
        ? { agentDefinitionRoots: options.agentDefinitionRoots }
        : {}),
      bare: options.bare ?? true,
      permissionMode: options.permissionMode ?? 'bypassPermissions',
      ...(options.allowedTools ? { allowedTools: options.allowedTools } : {}),
      ...(options.deniedTools ? { deniedTools: options.deniedTools } : {}),
      ...(this.sessionStore ? { sessionStore: this.sessionStore } : {}),
      sessionLogSink: new NodeSessionLogSink(join(this.cwd, '.agent', 'logs'), {
        sealing: 'plain',
      }),
      ...(options.resumeSessionId ? { resumeSessionId: options.resumeSessionId } : {}),
      ...(options.forkSession ? { forkSession: options.forkSession } : {}),
      ...(options.workspaceMovedFrom !== undefined
        ? { workspaceMovedFrom: options.workspaceMovedFrom }
        : {}),
      ...(options.commandModules ? { commandModules: options.commandModules } : {}),
      ...(options.backgroundTasks
        ? { backgroundTaskRunners: createDefaultBackgroundTaskRunners() }
        : {}),
      ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
      model: options.model ?? SCRIPTED_MODEL,
      ...(options.terminalHandoff ? { terminalHandoff: options.terminalHandoff } : {}),
      ...(options.additionalTools ? { additionalTools: options.additionalTools } : {}),
      ...(options.backgroundTaskRunners
        ? { backgroundTaskRunners: options.backgroundTaskRunners }
        : {}),
      ...(options.toolCallHandoff ? { toolCallHandoff: options.toolCallHandoff } : {}),
    });

    for (const name of COLLECTED_EVENTS) {
      session.on(name, ((...args: unknown[]) => {
        this.record(name, args);
        if (name === 'complete' || name === 'interrupted') {
          this.completions.push(args[0] as IExecutionResult);
        }
      }) as IInteractiveSessionEvents[typeof name]);
    }

    // The harness plays the interactive user by SUBSCRIBING to the transport-neutral
    // `ask_request` event (the same seam a TUI/remote surface uses) and answering via `resolveAsk`,
    // rather than injecting a one-surface `askHandler`. With no `askHandler`, nothing subscribes, so a
    // model-issued question fails closed (each question `cancelled`) — the headless no-human path.
    if (options.askHandler) {
      const askHandler = options.askHandler;
      session.on('ask_request', ({ id, request }) => {
        void Promise.resolve(askHandler(request))
          .then((response) => session.resolveAsk(id, response))
          .catch(() => session.resolveAsk(id, { type: 'cancelled' }));
      });
    }
    return session;
  }

  /**
   * Replace the `{{cwd}}` placeholder in scripted tool-call args with the isolated workspace path,
   * so a test can reference absolute workspace paths it cannot know until the harness is built
   * (e.g. `{ filePath: '{{cwd}}/out.txt' }` or a Bash `workingDirectory`). Keeps the harness free of
   * global `process.cwd()` mutation.
   */
  private substituteWorkspacePath(turns: readonly TScriptedTurn[]): TScriptedTurn[] {
    // The substitution runs on serialized JSON, so the path goes in JSON-escaped: a Windows path
    // carries backslashes that would otherwise make the text invalid JSON.
    const escapedCwd = JSON.stringify(this.cwd).slice(1, -1);
    return turns.map((turn) => {
      if (!('toolCalls' in turn)) return turn;
      return {
        ...turn,
        toolCalls: turn.toolCalls.map((call) => ({
          name: call.name,
          args: JSON.parse(JSON.stringify(call.args).split('{{cwd}}').join(escapedCwd)) as Record<
            string,
            unknown
          >,
        })),
      };
    });
  }

  private record(name: TInteractiveEventName, args: unknown[]): void {
    const bucket = this.events.get(name) ?? [];
    bucket.push(args);
    this.events.set(name, bucket);
  }

  // ── Drivers ────────────────────────────────────────────────

  /** Submit a user prompt and resolve with that turn's result; rejects when that turn fails. */
  async submit(prompt: string): Promise<IExecutionResult> {
    return (await this.session.submit(prompt)).completed;
  }

  /**
   * Assign an autonomous goal and resolve with the FINAL stopped goal state once the loop ends
   * (satisfied or a bound). Rejects if the session emits `error` first.
   */
  async runGoal(objective: string, options: IGoalStartOptions = {}): Promise<IGoalState> {
    const stopped = new Promise<IGoalState>((resolve, reject) => {
      const onGoal = (event: { type: string; goal: IGoalState }): void => {
        if (event.type !== 'goal_stopped') return;
        cleanup();
        resolve(event.goal);
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const cleanup = (): void => {
        this.session.off('goal_event', onGoal as IInteractiveSessionEvents['goal_event']);
        this.session.off('error', onError);
      };
      this.session.on('goal_event', onGoal as IInteractiveSessionEvents['goal_event']);
      this.session.on('error', onError);
    });
    await this.session.setGoal(objective, options);
    return stopped;
  }

  /** Run a slash command through the real session command pipeline. */
  command(name: string, args = ''): Promise<ICommandResult | null> {
    return this.session.executeCommand(name, args);
  }

  /**
   * Inject a background/scheduled wake (a non-user `agent-wakeup` turn) and resolve once
   * that turn settles. Mirrors a background task completion or a scheduled fire re-entering the
   * agent loop. Coalesces by `sourceTaskId` exactly as the real wake path does.
   *
   * Returns `null` when the wake was a no-op (coalesced because `sourceTaskId` is already in flight,
   * or the session is shutting down) — no turn runs, so callers must not await one. This prevents the
   * driver from hanging until the test timeout when the wake is dropped.
   */
  async wake(instruction: string, sourceTaskId: string): Promise<IExecutionResult | null> {
    const queued = this.session.requestWakeup(instruction, sourceTaskId);
    if (!queued) return null;
    return this.nextSettledTurn();
  }

  /** Deliver a message from ANOTHER SESSION; see `peerTurnOptions`. */
  async submitPeer(text: string, peerSessionId: string): Promise<IExecutionResult> {
    const options = peerTurnOptions(peerSessionId);
    return (await this.session.submit(text, undefined, undefined, options)).completed;
  }

  /** Resolve with the args of the next `event` (optionally matching `predicate`). */
  awaitEvent<E extends TInteractiveEventName>(
    event: E,
    predicate?: (...args: Parameters<IInteractiveSessionEvents[E]>) => boolean,
  ): Promise<Parameters<IInteractiveSessionEvents[E]>> {
    return new Promise((resolve) => {
      const handler = ((...args: unknown[]) => {
        const typed = args as Parameters<IInteractiveSessionEvents[E]>;
        if (predicate && !predicate(...typed)) return;
        this.session.off(event, handler);
        resolve(typed);
      }) as IInteractiveSessionEvents[E];
      this.session.on(event, handler);
    });
  }

  /** The next turn that ends, whichever it is: a wake says only whether it was queued. */
  private nextSettledTurn(): Promise<IExecutionResult> {
    return new Promise((resolve, reject) => {
      const onComplete = (result: IExecutionResult): void => {
        cleanup();
        resolve(result);
      };
      const onError = (error: Error): void => {
        cleanup();
        reject(error);
      };
      const cleanup = (): void => {
        this.session.off('complete', onComplete);
        this.session.off('interrupted', onComplete);
        this.session.off('error', onError);
      };
      this.session.on('complete', onComplete);
      this.session.on('interrupted', onComplete);
      this.session.on('error', onError);
    });
  }

  // ── Inspectors ─────────────────────────────────────────────

  /** The current conversation messages. */
  history(): TUniversalMessage[] {
    return this.session.getMessages();
  }

  /** The persisted session record (requires `persistence: true`), or undefined. */
  sessionRecord(): IInteractiveSessionRecord | undefined {
    if (!this.sessionStore) return undefined;
    const o = this.sessionStore.load(this.session.getSession().getSessionId());
    return o.status === 'valid' ? o.record : undefined;
  }

  /**
   * Neutral session-log accessor: the id + full history in the shape analysis
   * tooling consumes. Usage assertions compose it with `summarizeUsageBySource` from
   * `@robota-sdk/agent-session-analytics` in the TEST — the harness itself carries no
   * analytics dependency.
   */
  sessionLog(): { id: string; history: ReturnType<InteractiveSession['getFullHistory']> } {
    return {
      id: this.session.getSession().getSessionId(),
      history: this.session.getFullHistory(),
    };
  }

  /** The real session-log directory the framework writes to (`logs` in the project-state dir). */
  logsDir(): string {
    return logsDirOf(this.cwd);
  }

  /** Path of the real JSONL transcript the framework writes for this session. */
  transcriptPath(): string {
    return transcriptPathOf(this.cwd, this.session.getSession().getSessionId());
  }

  /** Raw contents of the real session transcript (`''` if none was written). */
  transcript(): string {
    return transcriptOf(this.cwd, this.session.getSession().getSessionId());
  }

  /**
   * The real session transcript parsed into structured log entries — the durable record the
   * framework itself writes. Leverages the system's own logging as a verification surface.
   */
  logEntries(): Array<Record<string, unknown>> {
    return logEntriesOf(this.cwd, this.session.getSession().getSessionId());
  }

  /** Every tool call the agent made across all completed turns, in order. */
  toolCalls(): IToolSummary[] {
    return this.completions.flatMap((result) => result.toolSummaries);
  }

  /** Raw collected args of each emission of `event`. */
  emittedEvents<E extends TInteractiveEventName>(
    event: E,
  ): Array<Parameters<IInteractiveSessionEvents[E]>> {
    return (this.events.get(event) ?? []) as Array<Parameters<IInteractiveSessionEvents[E]>>;
  }

  /** Read a workspace file (UTF-8). */
  readFile(relPath: string): string {
    return readWorkspaceFile(this.cwd, relPath);
  }

  /** Whether a workspace file exists. */
  exists(relPath: string): boolean {
    return workspaceFileExists(this.cwd, relPath);
  }

  /** List workspace files (relative paths), excluding the `.agent` session/log dir. */
  files(): string[] {
    return workspaceFiles(this.cwd);
  }

  // ── Lifecycle ──────────────────────────────────────────────

  /** Shut the session down and remove the temp workspace. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.session.shutdown({ reason: 'other', message: 'functional test complete' });
    // Nothing the session started writes there after its shutdown, so a removal that fails is a defect
    // to see, not to retry.
    this.removeOwnWorkspace();
  }

  /** Removes a workspace this harness made; a `cwd` it was given (resume, fork) is its caller's. */
  private removeOwnWorkspace(): void {
    if (this.ownsWorkspace) rmSync(this.cwd, { recursive: true, force: true });
  }
}

/** Build a live, isolated, scripted functional-test session. */
export function scriptedSession(options: IScriptedSessionOptions): ScriptedSessionHarness {
  return new ScriptedSessionHarness(options);
}
