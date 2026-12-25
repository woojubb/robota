export { renderApp, renderAttachedApp } from './render.js';
export { renderSupervisedSessionView } from './SupervisedSessionView.js';
export type {
  IAttachedSessionConnection,
  TAttachedSessionEnd,
} from './attached-session-connection.js';
export type {
  ISupervisedAttachRequest,
  ISupervisedViewRow,
  ISupervisedSessionViewProps,
  ISupervisedStartTrustQuestion,
  TSupervisedStartTrustChoice,
  TSupervisedViewExit,
} from './SupervisedSessionView.js';
export { TuiInteractionChannel } from './TuiInteractionChannel.js';
export type { ITuiInteractionChannelOptions } from './TuiInteractionChannel.js';
export type {
  ITuiClientCommand,
  ITuiClientCommands,
  TTuiClientCommandHost,
} from './wire-tui-client-commands.js';
export type { IRenderAttachedAppOptions, IRenderOptions } from './render.js';
export type { ITerminalCapabilityOverrides } from './terminal-capabilities-context.js';
export type { TScreenReaderChannel } from './screen-reader-announcement.js';
export type { IScreenReaderPacingOverrides } from './screen-reader-pacing.js';
export type { ITuiCliAdapter } from './tui-cli-adapter.js';
// The product implements the port and checks each request with the guard; the mint that
// makes the requests is not exported.
export { isUserReadRequest } from './key-custody/key-custody-port.js';
export type {
  IKeyCustodyPort,
  TReadability,
  TReadPurpose,
  TUserReadRequest,
} from './key-custody/key-custody-port.js';
export type { IDefaultTuiCliAdapterOptions } from './create-default-tui-cli-adapter.js';
export { createDefaultTuiCliAdapter } from './create-default-tui-cli-adapter.js';
export { createNodeKeybindingsSource } from './keybindings/node-keybindings-source.js';
// The product shell assembles one registry and hands it to both `/theme` and
// `renderApp`. The theme DATA stays unexported — a caller asks the registry, never a built-in.
export { createThemeCataloguePort, createThemeRegistry } from './theme/theme-registry.js';
// The product shell composes the registry, so it must be able to enumerate the built-ins, parse the
// files that join them, and build its OWN diagnostics through the same escaping policy. The
// accessor comes from the module that USES it rather than from the data module, which the
// anti-drift floor forbids naming outside `src/theme/`.
export { listBuiltInThemes } from './theme/theme-registry.js';
export {
  escapeThemeText,
  parseThemeDocument,
  quoteThemeText,
  sanitizeThemeProse,
} from './theme/theme-document.js';
export type {
  IThemeCataloguePortOptions,
  IThemeRegistry,
  IThemeResolution,
  IThemeSkip,
} from './theme/theme-registry.js';
export type { IThemeDocumentInput, TThemeDocumentResult } from './theme/theme-document.js';
// `createThemeRegistry` takes themes, so a caller must be able to name one.
export type { ITuiTheme, TThemeSource } from './theme/theme-contracts.js';
export type {
  IKeybindingsFilePort,
  IKeybindingsSource,
  INodeKeybindingsSource,
  INodeKeybindingsSourceOptions,
  TWatchDirectory,
} from './keybindings/node-keybindings-source.js';
export type {
  IKeybindingDiagnostic,
  IKeybindingSnapshot,
  IKeybindingWarning,
  TKeybindingAction,
  TKeybindingContext,
} from './keybindings/keybinding-registry.js';
export type {
  TOnMissingArgsAction,
  ITuiPickerItem,
  ITuiCommandInteraction,
  ITuiPickerInteraction,
  ITuiConfirmInteraction,
  TAnyTuiCommandInteraction,
} from './command-interaction.js';
