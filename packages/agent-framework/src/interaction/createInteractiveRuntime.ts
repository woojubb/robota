import { parseInput } from './input-parser.js';
import { requireFrameworkHost } from '../host/require-framework-host.js';
import { buildRuntimeSession } from '../runtime/runtime-host.js';

import type { IInteractionChannel } from './IInteractionChannel.js';
import type { IInteractiveRuntime } from './InteractiveRuntime.js';
import type { ICommandInfo } from './types.js';
import type { ICommandModule } from '../command-api/command-module.js';
import type { IInteractiveSession } from '../interactive/i-interactive-session.js';
import type { SessionRecipe } from '../runtime/runtime-host.js';
import type { IInteractiveSessionStore } from '../interactive/session-store-types.js';
import type { IInteractiveSessionEvents } from '../interactive/types.js';
import type { IHostSettingsSource } from '../config/settings-source.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type { IAIProvider, TPermissionMode } from '@robota-sdk/agent-core';

export interface IInteractiveRuntimeOptions {
  channel: IInteractionChannel;
  commandModules: readonly ICommandModule[];
  /** The platform the runtime's session runs on; `{}` is a host with nothing to lend. */
  host: IFrameworkHost;
  /** Provider for session creation (production path). */
  provider: IAIProvider;
  /** Working directory for session creation. */
  cwd: string;
  /** Trusted-or-restricted project decision made by the host. Absence is Restricted. */
  projectAccess?: TWorkspaceProjectAccess;
  /** Explicit user settings layers for this runtime's session. */
  userSettingsSources?: readonly IHostSettingsSource[];
  environment?: Readonly<Record<string, string | undefined>>;
  /** Session store for persistence. */
  sessionStore?: IInteractiveSessionStore;
  /** Permission mode for tool execution (parity with the TUI/headless channels). */
  permissionMode?: TPermissionMode;
  /** The model the session names. Absent, the current provider profile of the settings must name one. */
  model?: string;
}

/** Shared channel behavior options used by the package's testing-only session injection seam. */
export type IInteractiveRuntimeTestOptions = Omit<
  IInteractiveRuntimeOptions,
  'provider' | 'cwd' | 'host'
>;

function commandsToCommandInfo(
  commands: ReturnType<IInteractiveSession['listCommands']>,
): ICommandInfo[] {
  return commands.map((c) => ({ name: c.name, description: c.description }));
}

function wireSessionEvents(session: IInteractiveSession, channel: IInteractionChannel): () => void {
  const onDelta: IInteractiveSessionEvents['text_delta'] = (delta) => {
    channel.write({ type: 'assistant-chunk', chunk: delta });
  };

  const onComplete: IInteractiveSessionEvents['complete'] = (result) => {
    // `result.response` is the authoritative final assistant text (non-optional in IExecutionResult),
    // correct for both streaming and non-streaming providers — no delta re-accumulation needed.
    channel.write({ type: 'assistant-done', fullText: result.response });
    channel.setBusy(false);
  };

  const onToolStart: IInteractiveSessionEvents['tool_start'] = (state) => {
    channel.write({
      type: 'tool-call',
      id: state.executionId ?? state.toolName,
      name: state.toolName,
      args: state.firstArg,
    });
  };

  const onToolEnd: IInteractiveSessionEvents['tool_end'] = (state) => {
    channel.write({
      type: 'tool-result',
      id: state.executionId ?? state.toolName,
      name: state.toolName,
      result: state.toolResultData ?? state.result,
    });
  };

  const onError: IInteractiveSessionEvents['error'] = (error) => {
    channel.setBusy(false);
    channel.write({ type: 'error', error });
  };

  const onInterrupted: IInteractiveSessionEvents['interrupted'] = () => {
    channel.setBusy(false);
  };

  // This runtime is a subscribed surface. It answers the transport-neutral `ask_request`
  // by rendering through the channel's unified `askUser` and replying via `resolveAsk` — replacing the
  // old injected `askHandler`. Subscribing makes `getUserInteraction()` present, so commands that ask
  // reach the channel exactly as before. (This runtime injects no permission surface, so
  // permission prompts fail closed just as they did without a permissionHandler.)
  const onAskRequest: IInteractiveSessionEvents['ask_request'] = ({ id, request }) => {
    void Promise.resolve(channel.askUser(request))
      .then((response) => session.resolveAsk(id, response))
      .catch(() => session.resolveAsk(id, { type: 'cancelled' }));
  };

  session.on('text_delta', onDelta);
  session.on('complete', onComplete);
  session.on('tool_start', onToolStart);
  session.on('tool_end', onToolEnd);
  session.on('error', onError);
  session.on('interrupted', onInterrupted);
  session.on('ask_request', onAskRequest);

  return () => {
    session.off('text_delta', onDelta);
    session.off('complete', onComplete);
    session.off('tool_start', onToolStart);
    session.off('tool_end', onToolEnd);
    session.off('error', onError);
    session.off('interrupted', onInterrupted);
    session.off('ask_request', onAskRequest);
  };
}

export function createInteractiveRuntime(options: IInteractiveRuntimeOptions): IInteractiveRuntime {
  requireFrameworkHost(options.host, 'createInteractiveRuntime');
  const {
    provider,
    cwd,
    host,
    channel,
    commandModules,
    projectAccess,
    userSettingsSources,
    environment,
    sessionStore,
    permissionMode,
    model,
  } = options;
  const recipe: SessionRecipe = {
    provider,
    cwd,
    host,
    projectAccess,
    ...(userSettingsSources !== undefined ? { userSettingsSources } : {}),
    ...(environment !== undefined ? { environment } : {}),
    sessionStore,
    commandModules,
    permissionMode,
    ...(model !== undefined ? { model } : {}),
  };

  return createInteractiveRuntimeWithSessionFactory(
    { channel, commandModules, projectAccess, userSettingsSources, sessionStore, permissionMode },
    () => buildRuntimeSession(recipe),
  );
}

/** @internal Kept out of the package root; the `/testing` entry uses this to inject a test double. */
export function createInteractiveRuntimeWithSessionFactory(
  options: IInteractiveRuntimeTestOptions,
  createSession: () => IInteractiveSession,
): IInteractiveRuntime {
  const { channel } = options;

  let session: IInteractiveSession | null = null;
  let unwireEvents: (() => void) | null = null;

  async function handleSubmit(text: string): Promise<void> {
    if (!session) return;
    const parsed = parseInput(text);

    if (parsed.type === 'user-message') {
      channel.write({ type: 'user-message', text });
      channel.setBusy(true);
      await session.submit(text);
      return;
    }

    // Commands solicit any needed input themselves via the injected ask seam
    // (getUserInteraction → channel.askUser); the runtime just dispatches with the typed args.
    const { name, args } = parsed;
    const result = await session.executeCommand(name, args.join(' '));
    if (result) {
      channel.write({ type: 'command-result', name, output: result.message });
    } else {
      channel.write({
        type: 'error',
        error: new Error(`Unknown command "/${name}". Type /help for help.`),
      });
    }
  }

  return {
    async start(): Promise<void> {
      session = createSession();

      unwireEvents = wireSessionEvents(session, channel);

      const commands = session.listCommands();
      channel.setAvailableCommands(commandsToCommandInfo(commands));
      channel.onSubmit(handleSubmit);
      await channel.start();
    },

    async stop(): Promise<void> {
      // Best-effort disposal: a channel stop failure must not skip the
      // session shutdown, and stop() itself never rejects for cleanup errors.
      try {
        unwireEvents?.();
        await channel.stop();
      } catch {
        // allow-fallback: best-effort disposal IS the contract — session shutdown below must still run
        /* collected nowhere to log here; session shutdown still runs */
      }
      await session?.shutdown();
      session = null;
    },
  };
}
