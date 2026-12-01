import type { ICliRuntimeContext } from '../product/runtime-context.js';
/**
 * The presentation a terminal UI renders with, resolved the same way for every entry that renders
 * one: the TUI that builds its own session, and the TUI attached to a daemon's (`the product --attach`).
 * Only presentation lives here — nothing that shapes a session — so an attached terminal looks and
 * reads the way the plain one does without resolving a runtime it does not run.
 *
 * The TUI implementation is referenced by type only: the headless entry reaches this module and
 * must never load it. The full CLI supplies the factories.
 */

import { createProductKeybindingsOptions } from '../product/keybindings.js';
import { modelStepProviderDefinitions } from '../product/provider-definitions.js';
import {
  createProductUserSettingsSources,
  productUserSettingsPath,
} from '../product/user-settings.js';
import { resolveFocusReportingOverride } from './focus-reporting-enablement.js';
import { resolvePromptHistoryRenderFields } from './prompt-history-enablement.js';
import { resolveProductScreenReaderPacing } from './screen-reader-pacing-projection.js';
import { resolveProductTerminalCapabilities } from './terminal-capabilities-projection.js';

import type { TProviderDefinition } from '@robota-sdk/agent-core';
import type {
  CommandRegistry,
  TSettingsData,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import type {
  IKeyCustodyPort,
  IKeybindingsSource,
  IScreenReaderPacingOverrides,
  ITerminalCapabilityOverrides,
  ITuiCliAdapter,
} from '@robota-sdk/agent-ui-terminal';
import type { IPromptHistorySurface } from './prompt-history-enablement.js';
import type { IScreenReaderRenderFields } from './screen-reader-enablement.js';
import type { IThemeSurface } from './theme-surface.js';

type TEnv = Readonly<Record<string, string | undefined>>;

/** The presentation factories the full CLI supplies. */
export interface ITuiPresentationFactories {
  createThemeSurface: typeof import('./theme-surface.js').createThemeSurface;
  createNodeKeybindingsSource: typeof import('@robota-sdk/agent-ui-terminal').createNodeKeybindingsSource;
  createDefaultTuiCliAdapter: typeof import('@robota-sdk/agent-ui-terminal').createDefaultTuiCliAdapter;
}

export interface ITuiPresentationSources {
  /** Absent when the run renders no terminal UI. */
  readonly keybindingsSource: IKeybindingsSource | undefined;
  readonly theme: IThemeSurface;
}

/** The keybindings file and the theme catalogue a run renders from. */
export function createTuiPresentationSources(
  presentation: Pick<
    ITuiPresentationFactories,
    'createThemeSurface' | 'createNodeKeybindingsSource'
  >,
  inputs: {
    /** Whether this run renders a terminal UI at all; print, goal and serve runs do not. */
    readonly productRuntime: ICliRuntimeContext;
    readonly enabled: boolean;
    readonly cwd: string;
    readonly projectAccess: TWorkspaceProjectAccess;
    readonly settings: TSettingsData;
    readonly reducedMotionFlag: boolean | undefined;
    readonly env: TEnv;
  },
): ITuiPresentationSources {
  const keybindingsSource = inputs.enabled
    ? presentation.createNodeKeybindingsSource({
        ...createProductKeybindingsOptions(inputs.productRuntime),
        onDiagnostic: (diagnostic) =>
          process.stderr.write(
            `Keybindings ${diagnostic.file} ${diagnostic.path}: ${diagnostic.message}\n`,
          ),
      })
    : undefined;
  // One registry, reaching both `/theme` (through its port) and the renderer.
  const theme = presentation.createThemeSurface({
    cwd: inputs.cwd,
    productRuntime: inputs.productRuntime,
    projectAccess: inputs.projectAccess,
    userHome: inputs.productRuntime.userHome ?? inputs.productRuntime.layout.userRoot,
    enabled: keybindingsSource !== undefined,
    settings: inputs.settings,
    reducedMotionFlag: inputs.reducedMotionFlag,
    env: inputs.env,
  });
  return { keybindingsSource, theme };
}

/** What the renderer takes from the settings and the environment, beside the theme, keybindings and prompt history. */
export type TTuiPresentationFields = IScreenReaderRenderFields & {
  readonly screenReaderPacing: IScreenReaderPacingOverrides;
  readonly terminalCapabilities: ITerminalCapabilityOverrides;
  readonly focusReporting: boolean | undefined;
};

export type TTuiRenderFields = TTuiPresentationFields & IPromptHistorySurface;

export function resolveTuiPresentationFields(inputs: {
  readonly screenReader: IScreenReaderRenderFields;
  readonly env: TEnv;
}): TTuiPresentationFields {
  return {
    // Off ⇒ today's byte stream is unchanged.
    ...inputs.screenReader,
    screenReaderPacing: resolveProductScreenReaderPacing(inputs.env),
    terminalCapabilities: resolveProductTerminalCapabilities(inputs.env),
    // The focus-reporting kill switch is the shell's; the TUI's TTY gate decides otherwise.
    focusReporting: resolveFocusReportingOverride(inputs.env),
  };
}

/** The presentation plus the prompt history, for the TUI that runs its own session. */
export function resolveTuiRenderFields(inputs: {
  readonly productRuntime: ICliRuntimeContext;
  readonly screenReader: IScreenReaderRenderFields;
  readonly settings: TSettingsData;
  readonly env: TEnv;
  readonly access: TWorkspaceProjectAccess;
  readonly cwd: string;
  /** False when the run persists no session (`--no-session-persistence`): no prompt history is written. */
  readonly persistPromptHistory?: boolean;
}): TTuiRenderFields {
  return {
    ...resolveTuiPresentationFields(inputs),
    // Prompt history is a TUI-only surface (print and serve receive no writer).
    ...resolvePromptHistoryRenderFields({
      productRuntime: inputs.productRuntime,
      settings: inputs.settings,
      env: inputs.env,
      access: inputs.access,
      cwd: inputs.cwd,
      ...(inputs.persistPromptHistory === undefined
        ? {}
        : { persist: inputs.persistPromptHistory }),
    }),
  };
}

/** The renderer's read-only seam to The product's settings, provider names and resume command. */
export function createProductTuiCliAdapter(
  createDefaultTuiCliAdapter: ITuiPresentationFactories['createDefaultTuiCliAdapter'],
  inputs: {
    readonly productRuntime: ICliRuntimeContext;
    readonly providerDefinitions: readonly TProviderDefinition[];
    readonly reloadPluginCommandSource: (registry: CommandRegistry) => void;
    /** The local unlock gate, present only in secure mode. */
    readonly keyCustody?: IKeyCustodyPort;
  },
): ITuiCliAdapter {
  return createDefaultTuiCliAdapter({
    // A provider the terminal builds from a definition (`/provider switch`) is adopted by the running
    // session, which cannot compose the journal and helper a managed provider needs; only the
    // startup provider is composed for that, so what a switch builds must be model-step.
    providerDefinitions: modelStepProviderDefinitions(inputs.providerDefinitions),
    reloadPluginCommandSource: inputs.reloadPluginCommandSource,
    userSettingsPath: productUserSettingsPath(inputs.productRuntime),
    settingsSources: createProductUserSettingsSources(inputs.productRuntime),
    formatResumeCommand: inputs.productRuntime.vocabulary.resumeCommand,
    ...(inputs.keyCustody === undefined ? {} : { keyCustody: inputs.keyCustody }),
  });
}
