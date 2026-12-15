import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { advanceManagedBinding, isUniversalValueEqual } from '@robota-sdk/agent-core';
import {
  ensureOwnerOnlyDirectory,
  removeDirectoryOnProcessExit,
} from '@robota-sdk/agent-core/node';

import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedTurnHost,
  IManagedTurnInput,
  IToolSchema,
  TManagedTurnOutcome,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

import { createHostToolServer, type IHostToolCall } from './host-tool-server.js';
import { nativeEnvironment, type INativeLaunch, type TNativeNetwork } from './native-process.js';
import type { INativeRuntime } from './native-root.js';
import {
  encodeRestartPosition,
  nativeTranscriptDigest,
  type INativeRestartPosition,
  type INativeTranscript,
} from './native-restart.js';
import { NativeTurn, type INativeTurnConnection } from './native-turn.js';
import { refusal } from './refusal.js';
import { HOST_TOOL_SERVER_NAME, type IToolNameMapping } from './tool-name-mapping.js';

import {
  matchesTerminalNativeCommand,
  type INativeQuery,
  type INativeSpawnOptions,
  type INativeSpawnedProcess,
  type INativeUserMessage,
  type IToolServerResult,
  type TNativeCanUseTool,
  type TNativeHookCallback,
} from './native-sdk.js';

/** Everything one native process is started with; later turns must match it. */
export interface INativeConnectionSetup {
  readonly provider: string;
  readonly id: string;
  readonly sessionId: string;
  readonly model: string;
  /** The system text the process starts with. */
  readonly system: string;
  readonly tools: readonly IToolSchema[];
  readonly mapping: IToolNameMapping;
  readonly version: string;
  readonly runtime: INativeRuntime;
  readonly createLauncher: (
    launch: INativeLaunch,
  ) => (options: INativeSpawnOptions) => INativeSpawnedProcess;
  readonly credential: string;
  readonly network: TNativeNetwork;
  readonly destination: URL | undefined;
  readonly scratchRoot: string | undefined;
  readonly transcript?: INativeTranscript;
  readonly interruptGraceMs: number;
  readonly lateInterruptGraceMs: number;
  readonly onStderr: ((text: string) => void) | undefined;
  /** Called once when the connection has closed, whatever the reason. */
  readonly onClose: () => void;
}

const ENDED = 'the native connection for this conversation has ended; start a new conversation';

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && new Set([...left, ...right]).size === left.length;

/** The leading system messages of a history, joined; and where the conversation starts. */
export function leadingSystem(messages: readonly TUniversalMessage[]): {
  system: string;
  count: number;
} {
  let count = 0;
  while (messages[count]?.role === 'system') count += 1;
  return {
    system: messages
      .slice(0, count)
      .map((message) => message.content)
      .join('\n\n'),
    count,
  };
}

/**
 * Whether what a turn sends is text. The native runtime is sent the leading system text and the
 * prompt, which is text by its type; every message between them is the host's record of what the
 * native conversation already holds, so parts there are not sent again: a tool result reached the
 * native runtime, parts and all, in the turn that ran the tool.
 */
export function sendsTextOnly(history: readonly TUniversalMessage[]): boolean {
  return history
    .slice(0, leadingSystem(history).count)
    .every((message) => (message.parts?.length ?? 0) === 0);
}

/**
 * What a cancelled turn left on the process. The host's own binding is the authority for what the
 * host recorded, so the next turn is accepted against these bounds instead of an exact prefix.
 */
interface IInterruptedFrontier {
  /** The frames committed before the cancelled turn; the host holds at least these. */
  readonly baseFrameCount: number;
  /** Every frame the cancelled turn submitted, after the committed ones. */
  readonly frameIds: readonly string[];
  /** The actions already delivered to the native runtime; the host record must contain them. */
  readonly delivered: readonly string[];
}

/** The restart position of the last turn, and whether that turn ended on an API rejection. */
interface IRestartBoundary {
  readonly position: INativeRestartPosition;
  readonly apiError?: true;
}

/**
 * What the connection has committed: the state a later turn is accepted against and a restart
 * position is captured from. A turn is committed once, after it ended in a verified way, and the
 * host's record of it is then the fact the connection holds; nothing outside `NativeConnection.#commit`
 * writes it. `frameIds` and `actionFrontier` are the exact committed prefix; while `interrupted` is
 * set they are stale and the bounds in `interrupted` stand in for them.
 */
interface ICommitted {
  readonly revision: number;
  readonly frameIds: readonly string[];
  readonly actionFrontier: readonly string[];
  readonly promptIndex: number;
  readonly promptContent: string;
  readonly interrupted: IInterruptedFrontier | undefined;
  readonly restartBoundary: IRestartBoundary | undefined;
}

/**
 * One native process serving one conversation across committed turns. It owns the process's
 * scratch directory, its input and its message stream; the callbacks the process makes go to
 * the turn that is active, and with no active turn anything the process does is a violation that
 * closes the connection. A cancelled turn stops alone and leaves the process for the next message;
 * any failure kills the process at once and removes the scratch directory.
 */
export class NativeConnection implements INativeTurnConnection {
  readonly abortController = new AbortController();
  readonly messageIds = new Set<string>();
  inventoryVerified = false;
  verifiedNativeSessionId?: string;
  readonly interruptGraceMs: number;
  readonly lateInterruptGraceMs: number;
  readonly id: string;
  readonly sessionId: string;
  readonly expectedNativeSessionId?: string;
  #committed: ICommitted = {
    revision: 0,
    frameIds: [],
    actionFrontier: [],
    promptIndex: -1,
    promptContent: '',
    interrupted: undefined,
    restartBoundary: undefined,
  };
  readonly #setup: INativeConnectionSetup;
  readonly #scratch: string;
  readonly #inbox: INativeUserMessage[] = [];
  readonly #native: INativeQuery;
  #wake: (() => void) | undefined;
  #turn: NativeTurn | undefined;
  #decided = false;
  #reading = false;
  #closed = false;
  #capturedRevision: number | undefined;
  #nextResultIndex: number | undefined = 0;
  #terminalCommand: NativeTurn['terminalCommand'];
  #keepTranscript = false;
  /** Removes the scratch directory when the host process ends, while the connection owns it. */
  #exitRemoval: (() => void) | undefined;

  private constructor(setup: INativeConnectionSetup, scratch: string) {
    this.#setup = setup;
    this.interruptGraceMs = setup.interruptGraceMs;
    this.lateInterruptGraceMs = setup.lateInterruptGraceMs;
    this.id = setup.id;
    this.sessionId = setup.sessionId;
    this.#scratch = scratch;
    this.expectedNativeSessionId = setup.transcript?.nativeSessionId;
    this.#keepTranscript = setup.transcript?.resumed === true;
    const launcher = setup.createLauncher({
      provider: setup.provider,
      executable: setup.runtime.executable,
      scratch,
      privateStateRoot: setup.transcript?.stateRoot,
      network: setup.network,
      credential: setup.credential,
      terminate: this.abortController.signal,
      ...(setup.onStderr ? { onStderr: setup.onStderr } : {}),
    });
    const server = createHostToolServer(
      setup.runtime.toolServer,
      setup.mapping,
      setup.version,
      this.#handleToolCall,
    );
    this.#native = setup.runtime.query({
      prompt: this.#prompt(),
      options: {
        abortController: this.abortController,
        cwd: scratch,
        model: setup.model,
        systemPrompt: setup.system,
        tools: [],
        agents: {},
        skills: [],
        plugins: [],
        settingSources: [],
        // The executable's own built-in plugins, off so they add no hooks, skills or commands.
        settings: {
          enabledPlugins: {
            'cc-plugin-agents-md@builtin': false,
            'cc-plugin-privacy@builtin': false,
            'cc-plugin-plugin-authoring@builtin': false,
          },
        },
        strictMcpConfig: true,
        mcpServers: {
          [HOST_TOOL_SERVER_NAME]: {
            type: 'sdk',
            name: HOST_TOOL_SERVER_NAME,
            instance: server,
            tools: setup.mapping.entries.map((entry) => ({
              name: entry.server,
              permission_policy: 'always_ask',
            })),
          },
        },
        mcpServersDelivery: 'initialize',
        permissionMode: 'default',
        canUseTool: this.#canUseTool,
        hooks: { PreToolUse: [{ hooks: [this.#preToolUse], onFailure: 'block' }] },
        ...(setup.transcript === undefined
          ? { persistSession: false as const }
          : setup.transcript.resumed
            ? { persistSession: true as const, resume: setup.transcript.nativeSessionId }
            : { persistSession: true as const, sessionId: setup.transcript.nativeSessionId }),
        enableFileCheckpointing: false,
        includePartialMessages: true,
        pathToClaudeCodeExecutable: setup.runtime.executable.path,
        spawnClaudeCodeProcess: launcher,
        env: nativeEnvironment({ scratch, destination: setup.destination }),
      },
    });
    if (!this.#keepTranscript) this.#exitRemoval = removeDirectoryOnProcessExit(scratch);
  }

  /** Create the scratch directory and the query; the process itself starts with the first turn. */
  static start(setup: INativeConnectionSetup): NativeConnection {
    const scratch =
      setup.transcript?.scratch ??
      mkdtempSync(join(realpathSync(setup.scratchRoot ?? tmpdir()), 'native-runtime-'));
    try {
      for (const directory of ['home', 'config', 'tmp']) {
        const path = join(scratch, directory);
        if (setup.transcript === undefined) mkdirSync(path, { mode: 0o700 });
        else
          ensureOwnerOnlyDirectory(path, {
            withinRoot: scratch,
            rejectSymlinks: true,
            durable: true,
          });
      }
      return new NativeConnection(setup, scratch);
    } catch (error) {
      if (setup.transcript?.resumed !== true) rmSync(scratch, { recursive: true, force: true });
      throw error;
    }
  }

  /** The position matching `binding`, once the process is idle at exactly that committed prefix. */
  capturePosition(binding: IManagedConnectionBinding): IManagedRestartPosition | undefined {
    const { restartBoundary: boundary } = this.#committed;
    if (
      this.#closed ||
      this.active ||
      binding.sessionId !== this.sessionId ||
      binding.connectionId !== this.id ||
      binding.revision !== this.#committed.revision ||
      !sameSet(binding.frameIds, this.#committed.frameIds) ||
      !sameSet(binding.actionFrontier, this.#committed.actionFrontier) ||
      boundary === undefined
    )
      return undefined;
    const { position, apiError } = boundary;
    const digest = nativeTranscriptDigest(this.#scratch, position, true, apiError);
    if (digest === undefined) return undefined;
    this.#capturedRevision = binding.revision;
    return encodeRestartPosition({ ...structuredClone(position), nativeTranscriptDigest: digest });
  }

  /** The host sealed the position captured for `binding`: its transcript now outlives the connection. */
  sealed(binding: IManagedConnectionBinding): void {
    if (
      this.#closed ||
      binding.connectionId !== this.id ||
      binding.revision !== this.#capturedRevision ||
      binding.revision !== this.#committed.revision
    )
      return;
    this.#retainTranscript(true);
  }

  /** Whether the transcript outlives the connection; while it does not, the host process's end removes it. */
  #retainTranscript(keep: boolean): void {
    this.#keepTranscript = keep;
    if (keep) {
      this.#exitRemoval?.();
      this.#exitRemoval = undefined;
    } else if (this.#exitRemoval === undefined && !this.#closed)
      this.#exitRemoval = removeDirectoryOnProcessExit(this.#scratch);
  }

  /**
   * The one place committed state changes. "Committed" is what the connection holds as the host's
   * record: the revision and prompt a later turn must continue, the exact frame and action prefix
   * (or, after a cancel, the bounds the host's record must lie within), and the transcript position
   * a restart may start from. A turn ending, a cancel or a rejection each pass the state they leave
   * as data; the one start-of-turn call retires the previous restart position and adopts the host's
   * record after a cancel.
   */
  #commit(next: ICommitted): void {
    this.#committed = next;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Whether a turn is running on it. */
  get active(): boolean {
    return this.#turn !== undefined;
  }

  /**
   * Decide whether `input` continues this connection, changing nothing, and return where its prompt
   * sits in the conversation. The host's own fence has checked the same facts; this is the
   * provider's check of what it recorded, made before the process receives any input.
   */
  checkContinuation(input: IManagedTurnInput): number {
    const provider = this.#setup.provider;
    const { binding, history } = input;
    const refuse = (reason: string): never => {
      throw refusal(provider, reason);
    };
    if (this.#closed) refuse(ENDED);
    if (binding.sessionId !== this.sessionId)
      refuse('the native connection belongs to a different session');
    if (binding.revision !== this.#committed.revision)
      refuse('the native connection is not at the committed revision');
    const { interrupted } = this.#committed;
    if (interrupted !== undefined) {
      const frames = binding.frameIds;
      if (
        frames.length < interrupted.baseFrameCount ||
        frames.length > interrupted.frameIds.length ||
        frames.some((id, index) => id !== interrupted.frameIds[index]) ||
        !interrupted.delivered.every((action) => binding.actionFrontier.includes(action))
      )
        refuse('the host record of the cancelled turn differs from what the native connection saw');
    } else if (
      !isUniversalValueEqual([...binding.frameIds], [...this.#committed.frameIds]) ||
      !sameSet(binding.actionFrontier, this.#committed.actionFrontier)
    )
      refuse('the committed frames or actions differ from what the native connection recorded');
    if (input.model !== this.#setup.model)
      refuse('the native connection was started with a different model');
    if (!sendsTextOnly(history)) refuse('the native runtime receives text messages only');
    if (leadingSystem(history).system !== this.#setup.system)
      refuse('the system text differs from the one the native connection started with');
    const previous = history[this.#committed.promptIndex];
    if (
      previous === undefined ||
      previous.role !== 'user' ||
      previous.content !== this.#committed.promptContent
    )
      refuse('the history does not continue the previous prompt of the native connection');
    if (
      history
        .slice(this.#committed.promptIndex + 1)
        .some((message) => message.role !== 'assistant' && message.role !== 'tool')
    )
      refuse('the history after the previous prompt holds more than assistant and tool messages');
    if (!isUniversalValueEqual([...input.tools], [...this.#setup.tools]))
      refuse('the offered tools differ from the ones the native connection started with');
    return history.length;
  }

  /**
   * Run one turn on the process: send `prompt`, wait for the native result and verify it, and answer
   * how the turn ended. On success the connection records the committed prefix. Confirmed
   * interruptions and verified API rejections keep the process; an unverified failure closes the
   * connection, kills the process and propagates.
   */
  async runTurn(
    host: IManagedTurnHost,
    prompt: { index: number; content: string },
    base: IManagedConnectionBinding,
  ): Promise<TManagedTurnOutcome> {
    const provider = this.#setup.provider;
    if (this.#turn !== undefined)
      throw refusal(provider, 'a turn is already running on this native connection');
    if (this.#closed) throw refusal(provider, ENDED);
    // The host retired the position it saved at this turn's start, so nothing keeps the transcript.
    this.#retainTranscript(false);
    // The host's record of a cancelled turn is the frontier this turn continues from.
    this.#commit({
      ...this.#committed,
      restartBoundary: undefined,
      ...(this.#committed.interrupted === undefined
        ? {}
        : {
            frameIds: [...base.frameIds],
            actionFrontier: [...base.actionFrontier],
            interrupted: undefined,
          }),
    });
    const uuid = randomUUID();
    const turn = new NativeTurn(provider, this.#setup.mapping, host, this, {
      uuid,
      expectedResultIndex: this.#nextResultIndex,
    });
    this.#turn = turn;
    this.#decided = false;
    try {
      this.#inbox.push({
        type: 'user',
        message: { role: 'user', content: prompt.content },
        parent_tool_use_id: null,
        uuid,
      });
      this.#wake?.();
      // The process may speak before the first input is read, so the turn is active first.
      if (!this.#reading) {
        this.#reading = true;
        void this.#read();
      }
      await turn.ended;
      const outcome = await turn.outcome();
      const reached = advanceManagedBinding(base, {
        frameIds: turn.frameIds,
        actionIds: turn.actionIds,
      });
      if (reached === undefined)
        throw refusal(provider, 'the turn repeated a frame or action identity the host holds');
      if (outcome.kind === 'interrupted') {
        const position =
          this.#setup.transcript !== undefined && !this.#closed
            ? turn.interruptionRestartPosition(prompt.content, outcome.partial)
            : undefined;
        const acknowledged =
          position !== undefined && (await turn.waitForTerminalAcknowledgement());
        if (this.#closed || turn.failed)
          throw refusal(provider, 'the native connection ended while stopping the cancelled turn');
        // Permission and tool callbacks can arrive while the terminal acknowledgement is pending, so
        // the boundary is read after it.
        const boundary = acknowledged
          ? turn.interruptionRestartPosition(prompt.content, outcome.partial)
          : undefined;
        // The host's record may lack a frame the cancel overtook, so the next turn is accepted
        // against these bounds instead of an exact prefix; the committed prefix stays as it was.
        this.#commit({
          ...this.#committed,
          revision: reached.revision,
          promptIndex: prompt.index,
          promptContent: prompt.content,
          interrupted: {
            baseFrameCount: base.frameIds.length,
            frameIds: reached.frameIds,
            delivered: reached.actionFrontier,
          },
          restartBoundary: boundary === undefined ? undefined : { position: boundary },
        });
        return {
          kind: 'interrupted',
          ...(outcome.partial === undefined ? {} : { partial: outcome.partial }),
        };
      }
      if (outcome.kind === 'api-rejected') host.signal.throwIfAborted();
      const position = outcome.kind === 'api-rejected' ? outcome.position : turn.restartPosition;
      this.#commit({
        revision: reached.revision,
        frameIds: [...reached.frameIds],
        actionFrontier: [...reached.actionFrontier],
        promptIndex: prompt.index,
        promptContent: prompt.content,
        interrupted: undefined,
        restartBoundary:
          position === undefined
            ? undefined
            : { position, ...(outcome.kind === 'api-rejected' ? { apiError: true as const } : {}) },
      });
      if (outcome.kind === 'api-rejected') {
        return {
          kind: 'rejected',
          messageId: outcome.position.hostMessageId,
          failure: { status: outcome.status },
        };
      }
      return { kind: 'completed', reply: outcome.reply };
    } catch (error) {
      // A failure without a verified boundary ends the live session.
      turn.latch(error);
      this.#shutdown();
      throw error;
    } finally {
      this.#nextResultIndex =
        turn.resultIndexMatches && this.#nextResultIndex !== undefined
          ? this.#nextResultIndex + 1
          : undefined;
      turn.release();
      this.#turn = undefined;
    }
  }

  /** Stop the turn the native runtime is running, keeping the process for the next message. */
  interruptNative(): Promise<unknown> {
    return this.#native.interrupt();
  }

  /** Latch the running turn, kill the process and remove its scratch directory. */
  close(reason = 'the native connection was closed'): void {
    this.#turn?.latch(refusal(this.#setup.provider, reason));
    this.#shutdown();
  }

  #shutdown(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.abortController.abort();
    this.#wake?.();
    try {
      this.#native.close();
    } catch {
      // The process is already being killed.
    }
    try {
      if (!this.#keepTranscript) {
        rmSync(this.#scratch, { recursive: true, force: true });
        this.#exitRemoval?.();
        this.#exitRemoval = undefined;
      }
    } catch {
      // allow-fallback: the connection is over whether or not its directory could be removed; the
      // directory stays registered, so the host process's end tries again.
    } finally {
      this.#setup.onClose();
    }
  }

  /** The process did something no turn accounts for: the turn, if any, fails and nothing continues. */
  #violation(reason: string): void {
    this.#turn?.latch(refusal(this.#setup.provider, reason));
    this.#shutdown();
  }

  async *#prompt(): AsyncGenerator<INativeUserMessage> {
    for (;;) {
      for (let next = this.#inbox.shift(); next !== undefined; next = this.#inbox.shift())
        yield next;
      if (this.#closed) return;
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
      });
    }
  }

  /** Consume the native message stream for the whole process lifetime. */
  async #read(): Promise<void> {
    try {
      for await (const message of this.#native) {
        const turn = this.#turn;
        // The pinned runtime acknowledges a UUID-stamped command after its terminal result.
        if (this.#terminalCommand && matchesTerminalNativeCommand(message, this.#terminalCommand)) {
          if (turn?.terminalCommand === this.#terminalCommand) turn.acknowledgeTerminalCommand();
          this.#terminalCommand = undefined;
          continue;
        }
        if (turn === undefined || this.#decided) {
          return this.#violation('the native runtime sent a message outside a turn');
        }
        if (turn.observe(message) || turn.failed) {
          this.#terminalCommand = turn.terminalCommand;
          this.#decided = true;
        }
      }
      this.#ended(refusal(this.#setup.provider, 'the native process ended'));
    } catch (error) {
      this.#ended(error);
    }
  }

  /** The stream is over: a turn still waiting fails; a decided one keeps its result. */
  #ended(error: unknown): void {
    if (this.#turn !== undefined && !this.#decided) this.#turn.latch(error);
    this.#shutdown();
  }

  /** Outside a turn, the process is closed already (the answer is only an ending) or in violation. */
  #outsideTurn(reason: string): void {
    if (!this.#closed) this.#violation(reason);
  }

  readonly #canUseTool: TNativeCanUseTool = async (toolName, input, options) => {
    if (this.#turn === undefined) {
      this.#outsideTurn('the native runtime asked for permission outside a turn');
      return { behavior: 'deny', message: 'The turn has ended.', interrupt: true };
    }
    return this.#turn.canUseTool(toolName, input, options);
  };

  readonly #preToolUse: TNativeHookCallback = async (input, toolUseID, options) => {
    if (this.#turn === undefined) {
      this.#outsideTurn('the native runtime started a tool outside a turn');
      return {
        continue: false,
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'The turn has ended.',
        },
      };
    }
    return this.#turn.preToolUse(input, toolUseID, options);
  };

  readonly #handleToolCall = async (request: IHostToolCall): Promise<IToolServerResult> => {
    if (this.#turn === undefined) {
      this.#outsideTurn('the native runtime called a host tool outside a turn');
      return { isError: true, content: [{ type: 'text', text: 'The turn has ended.' }] };
    }
    return this.#turn.handleToolCall(request);
  };
}
