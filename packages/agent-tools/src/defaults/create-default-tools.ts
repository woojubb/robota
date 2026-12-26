/**
 * The DEFAULT TOOL SET — a composition leaf.
 *
 * This lives outside `@robota-sdk/agent-framework`. It is a defaults aggregator, and
 * ARCHITECTURE.md's `ENTRY-POINT-ONLY` boundary places that family at an application entry point or
 * explicit composition root — not in a mid-layer assembly library that owns, publishes and
 * self-consumes it.
 *
 * The package boundary is what carries the guarantee. `agent-subagent-runner` may depend on
 * `agent-framework` (it needs `createSubagentSession` and friends) but has no manifest edge to
 * `@robota-sdk/agent-tools`, so `import { createDefaultTools } from '@robota-sdk/agent-tools/defaults'`
 * does not resolve there at all. A neutral runner composing the product's tool surface is a compile
 * error rather than a scan finding — the same shape as on the provider axis with
 * `@robota-sdk/agent-provider/builtin`.
 *
 * `DEFAULT_TOOL_DESCRIPTIONS` is deliberately not here: its only consumer builds the system
 * prompt synchronously, and placing it here would force either a static edge back into this leaf or
 * a second async hop through prompt building. It lives beside its consumer in `agent-framework`.
 */
import { createAskUserQuestionTool, routesFilesThroughSandbox } from '../index.js';
import {
  createShellTool,
  createBashTool,
  createReadTool,
  createWriteTool,
  createEditTool,
  createGlobTool,
  createGrepTool,
  createWebFetchTool,
} from '../node.js';

import { requireTimerLimit } from '@robota-sdk/agent-core';

import type { FunctionTool } from '@robota-sdk/agent-core';
import type { IEditorFileAccess, ISandboxClient } from '../index.js';

/**
 * Create the default set of CLI tools.
 * Returns the standard tools: only those that need no external service, credential or adapter. A
 * tool that does is built by the composition root that owns the adapter.
 */
export interface ICreateDefaultToolsOptions {
  sandboxClient?: ISandboxClient;
  /** Host-selected executable for Shell and Bash. */
  shellExecutable?: string;
  httpUserAgent?: string;
  /**
   * The execution root every file tool is contained by. REQUIRED.
   *
   * Requiring it means a construction site that forgets does not compile, which is the only way a
   * containment root stays a contract rather than a convention.
   */
  cwd: string;
  /**
   * An editor that has the workspace open, asked at each call. The host file tools read and write
   * through what it offers and the searches say they read the disk; commands never use it, and a
   * sandbox with its own filesystem keeps every file tool, since its files are not the editor's.
   */
  editorFiles?: () => IEditorFileAccess | undefined;
  /**
   * Milliseconds one `Grep` search may spend reading and matching files before it fails with a
   * timeout, from 1 to 2147483647. Listing the files comes before it and is not counted.
   * Default: 2000.
   */
  grepDeadlineMs?: number;
}

/**
 * Returns `FunctionTool[]`, which is what every factory below actually returns.
 *
 * Not `IToolWithEventService[]`, the interface session assembly consumes. `ICapabilityPack.tools`
 * is `readonly FunctionTool[]`, so a pack CONSUMING this set could then not assign it without a
 * cast. `FunctionTool` satisfies `IToolWithEventService`, so session assembly takes the set as it
 * is.
 */
export function createDefaultTools(options: ICreateDefaultToolsOptions): FunctionTool[] {
  // Checked under the name this caller gave it, and also when the sandbox withholds `Grep`: the same
  // options are refused or taken whatever the sandbox is.
  if (options.grepDeadlineMs !== undefined) {
    requireTimerLimit('grepDeadlineMs', options.grepDeadlineMs);
  }
  // The sandbox's filesystem relation decides where file tools read and write. On a
  // SEPARATE filesystem every file tool goes through the sandbox — and `Glob`/`Grep`, which have no
  // sandbox path, are withheld, so a search can never read the host while an edit writes the
  // sandbox. On a SHARED filesystem (commands confined over the host's) file tools stay on the host
  // under the path guard, and only commands run through the sandbox.
  const separate = routesFilesThroughSandbox(options.sandboxClient);
  // An editor holds the host's files, so it reaches only the tools that work on them; commands keep
  // the agent's own sandbox.
  const { editorFiles: _hostFilesOnly, ...commandOptions } = options;
  const { sandboxClient: _commandsOnly, ...hostFileOptions } = options;
  const fileOptions = separate ? commandOptions : hostFileOptions;
  return [
    createShellTool(commandOptions),
    createBashTool(commandOptions),
    createReadTool(fileOptions),
    createWriteTool(fileOptions),
    createEditTool(fileOptions),
    // Built per call, because each is bound to this session's `cwd`: a shared instance would search
    // under another session's root.
    ...(separate
      ? []
      : [
          createGlobTool(hostFileOptions),
          createGrepTool({ ...hostFileOptions, deadlineMs: options.grepDeadlineMs }),
        ]),
    // Also built per call. `webFetchTool` is a module-level singleton in `agent-tools`: two
    // concurrently open sessions built from this set (e.g. two `sessionParticipant`s) would share
    // it and trip `resource-reused`, though nothing about a WebFetch tool needs sharing.
    createWebFetchTool({ userAgent: options.httpUserAgent }),
    createAskUserQuestionTool(),
  ];
}
