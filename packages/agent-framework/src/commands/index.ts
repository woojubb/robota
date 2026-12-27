export type {
  IAgentJobHostContext,
  ICommand,
  ICommandHostAdapters,
  ICommandHandoffAdapter,
  ICommandWorkspaceAdapter,
  IWorkspaceMoveRequest,
  ICommandHostContext,
  ICommandListEntry,
  ICommandModule,
  ICommandPermissionModeAdapter,
  ICommandPermissionRulesAdapter,
  ICommandSandboxAdapter,
  ICommandExternalEventGrant,
  ICommandExternalEventsAdapter,
  ICommandSandboxStatus,
  TSandboxCommandMode,
  IPermissionRuleLayer,
  IPermissionRuleRemoval,
  ICommandPickerAdapter,
  ICommandPluginAdapter,
  ICommandProcessAdapter,
  ICommandLocalPeersAdapter,
  ICommandMCPActivationAdapter,
  ICommandMCPActivationSummary,
  ICommandMCPSourceProblem,
  ICommandMCPOAuthStatus,
  ICommandMCPOAuthLogoutResult,
  ICommandMCPOAuthLoginRequest,
  ICommandMCPOAuthLoginResult,
  ICommandMCPOAuthRedirectPrompt,
  ICommandPresetRegistryAdapter,
  ICommandOutputStyleRegistryAdapter,
  ICommandOutputStyleSummary,
  ICommandRemoteControlAdapter,
  ICommandResult,
  ICommandSessionReplayValidationReport,
  ICommandSessionRuntime,
  IModelReapplyOptions,
  IUnknownCommandModuleName,
  ICommandSkillActivationRequest,
  ICommandSettingsAdapter,
  ICommandSettingsDocument,
  ICommandSkillListEntry,
  ICommandSource,
  ISystemCommand,
  ISystemCommandSemanticRoles,
  TAutoCompactThresholdSource,
  TCommandInvocationSource,
  TCommandSurfaceLocality,
  TCommandHostAction,
  TCommandUiIntent,
  TCommandModuleSessionRequirement,
  TCommandResultDataValue,
  IHandoffProgress,
  IHandoffStaysBehind,
  ILinkedDeviceSummary,
  ILocalPeerSummary,
  TRemoteControlStatus,
  TSystemCommandLifecycle,
  TSystemCommandSemanticRole,
} from '../command-api/index.js';
export { DuplicateSystemCommandSemanticRoleError } from '../command-api/index.js';
export { CommandRegistry } from './command-registry.js';
export { BuiltinCommandSource, createBuiltinCommandModule } from './builtin-source.js';
export {
  probeProviderProfile,
  testProviderProfileCommand,
} from '../command-api/provider/provider-command-probe.js';
export { checkSettingsDocument } from '../command-api/provider/settings-check.js';
export type { TSettingsCheck } from '../command-api/provider/settings-check.js';
export {
  applyProviderConfiguration,
  applyProviderSwitch,
  applyActiveModelChange,
  resolveProviderSettingsWriteTarget,
} from '../command-api/provider/provider-configuration.js';
export type {
  IProviderSwitchOptions,
  IActiveModelChangeOptions,
  IActiveModelChangeResult,
} from '../command-api/provider/provider-configuration.js';
export {
  mergeProviders,
  mergeSettings,
  readMergedProviderSettingsFromSources,
  resolveActiveProvider,
} from '../command-api/provider/provider-merge.js';
export type { IReadProviderSettingsOptions } from '../command-api/provider/provider-factory.js';
export { resolveProviderEnvironment } from '../command-api/provider/provider-environment.js';
export type { TProviderEnvironment } from '../command-api/provider/provider-environment.js';
export {
  createProviderFromSettings,
  ProviderConfigError,
  readMergedProviderSettings,
  readProviderSettings,
  resolveEnvDefaultProvider,
} from '../command-api/provider/provider-factory.js';
export type { IModelListSelection } from '../command-api/provider/provider-model-catalog.js';
export {
  buildModelListSnapshot,
  resolveModelListSelection,
} from '../command-api/provider/provider-model-catalog.js';
export { buildProviderProfilesSnapshot } from '../command-api/provider/provider-profile-summary.js';
export { commandToCapabilityDescriptor } from './capability-descriptors.js';
export { SkillCommandSource, inspectSkillSources, createSkillCommand } from './skill-source.js';
export type {
  ISkillRootDescriptor,
  ISkillRootInspection,
  ISkillSourceInspection,
  ISkillSourceSkip,
  TSkillSkipReason,
} from './skill-source.js';
export { PluginCommandSource } from './plugin-source.js';
export { createSystemCommands } from './system-command.js';
export { SystemCommandExecutor } from './system-command-executor.js';
export { selectCommandModules, findUnknownModuleNames } from './command-module-selection.js';
export type {
  IProviderCommandModuleOptions,
  IProviderConnectionHost,
  IProviderConnectionRequest,
  TProviderConnectionStage,
  IProviderCommandSettingsAdapter,
} from '../command-api/provider/provider-command-types.js';
export type {
  ICompactContextResult,
  IContextReferenceAddResult,
  IContextReferenceClearResult,
  IContextReferenceItem,
  IContextReferenceRemoveResult,
  TAutoCompactThreshold,
} from '../command-api/context/context-command-api.js';
export {
  AUTO_COMPACT_THRESHOLD_SETTINGS_KEY,
  addCommandContextReference,
  clearCommandContextReferences,
  compactCommandContext,
  DEFAULT_AUTO_COMPACT_THRESHOLD,
  listCommandContextReferences,
  readAutoCompactThreshold,
  readAutoCompactThresholdSource,
  readCommandContextState,
  removeCommandContextReference,
  resetAutoCompactThresholdSetting,
  setCommandAutoCompactThreshold,
  writeAutoCompactThresholdSetting,
} from '../command-api/context/context-command-api.js';
export type {
  ILegacyProviderSettings,
  IProviderProfileSettings,
  IProviderSettingsBuildOptions,
  IProviderSetupInput,
  IProviderSetupPatch,
  TProviderSettingsDocument,
} from '../command-api/provider/provider-settings.js';
export {
  buildProviderProfile,
  buildProviderSetupPatch,
  getProviderProfileCredentialMismatch,
  deleteProviderProfile,
  mergeProviderPatch,
  setCurrentProvider,
  upsertProviderProfile,
  validateProviderProfile,
} from '../command-api/provider/provider-settings.js';
export {
  sanitizeProviderProfileName,
  suggestProviderProfileName,
} from '../command-api/provider/provider-profile-names.js';
export type {
  IProviderProfileNameSuggestionInput,
  IProviderProfileNameSuggestionOptions,
} from '../command-api/provider/provider-profile-names.js';
export {
  formatCommandHelpMessage,
  HELP_COMMAND_DESCRIPTION,
} from '../command-api/help/help-command-api.js';
export {
  BACKGROUND_COMMAND_DESCRIPTION,
  BACKGROUND_COMMAND_USAGE,
  buildBackgroundCommandSubcommands,
  cancelCommandBackgroundTask,
  closeCommandBackgroundTask,
  formatCommandBackgroundTask,
  formatCommandBackgroundTaskList,
  listCommandBackgroundTasks,
  parseCommandBackgroundLogCursor,
  readCommandBackgroundTaskLog,
} from '../command-api/background/background-command-api.js';
export type {} from '../background-tasks/index.js';
export type { TRecommendedResponseLanguage } from '../command-api/language/language-command-api.js';
export type {
  IPermissionRuleGroup,
  IPermissionsCommandState,
  TPermissionRuleKind,
} from '../command-api/permissions/permission-mode-command-api.js';
export type {
  IStatusLineCommandSettings,
  TStatusLineCommandSettingsPatch,
} from '../command-api/statusline/statusline-command-api.js';
export {
  buildLanguageCommandSubcommands,
  formatLanguageUsageMessage,
  LANGUAGE_COMMAND_ARGUMENT_HINT,
  LANGUAGE_COMMAND_DESCRIPTION,
  parseLanguageArgument,
  RECOMMENDED_RESPONSE_LANGUAGES,
} from '../command-api/language/language-command-api.js';
export { PERMISSION_MODE_LABELS } from '../command-api/permissions/permission-mode-command-api.js';
export {
  buildPermissionModeSubcommands,
  formatCommandPermissionsMessage,
  groupPermissionRulesBySource,
  RUNTIME_RULE_SOURCE,
  formatInvalidPermissionModeMessage,
  isPermissionMode,
  listCommandSessionAllowedTools,
  parsePermissionModeArgument,
  PERMISSIONS_COMMAND_DESCRIPTION,
  PERMISSION_MODE_ARGUMENT_HINT,
  PERMISSION_MODE_COMMAND_DESCRIPTION,
  readCommandPermissionsState,
  readCommandPermissionMode,
  resolvePermissionModeAdapter,
  VALID_PERMISSION_MODES,
  writeCommandPermissionMode,
  retryCommandPermissionDenial,
} from '../command-api/permissions/permission-mode-command-api.js';
export { applyPresetToSession } from '../command-api/preset/preset-application.js';
export type {
  IPresetApplicationOptions,
  IPresetApplicationResult,
} from '../command-api/preset/preset-application.js';
export {
  buildStatusLineCommandSubcommands,
  DEFAULT_STATUS_LINE_COMMAND_SETTINGS,
  isStatusLineCommandSettingsPatch,
  STATUSLINE_COMMAND_ARGUMENT_HINT,
  STATUSLINE_COMMAND_DESCRIPTION,
  readStatusLineSettings,
  applyStatusLineSettings,
} from '../command-api/statusline/statusline-command-api.js';
export {
  APPEARANCE_SETTINGS_KEYS,
  applyAppearanceSettings,
  DEFAULT_APPEARANCE_SETTINGS,
  isAppearanceSettingsPatch,
  readAppearanceSettings,
} from '../command-api/appearance/appearance-command-api.js';
export type {
  IAppearanceSettings,
  TAppearanceSettingsPatch,
} from '../command-api/appearance/appearance-command-api.js';
export type {
  ICommandAvailablePlugin,
  ICommandInstalledPlugin,
  ICommandMarketplaceSource,
  ICommandPluginReloadResult,
  TPluginInstallScope,
} from '../command-api/plugin/plugin-command-api.js';
export {
  buildPluginCommandSubcommands,
  createShowPluginManagerIntent,
  PLUGIN_COMMAND_ARGUMENT_HINT,
  PLUGIN_COMMAND_DESCRIPTION,
  RELOAD_PLUGINS_COMMAND_DESCRIPTION,
  resolvePluginCommandAdapter,
} from '../command-api/plugin/plugin-command-api.js';
export {
  abandonUnresolvedCommandExecutions,
  ABANDON_EXECUTION_COMMAND_DESCRIPTION,
  clearConversationHistory,
  createShowSessionPickerIntent,
  createSessionRenameHostAction,
  CLEAR_COMMAND_DESCRIPTION,
  COST_COMMAND_DESCRIPTION,
  createSessionExitHostAction,
  EXIT_COMMAND_DESCRIPTION,
  formatCommandSessionReplayValidationReport,
  parseSessionNameArgument,
  readCommandSessionInfo,
  validateCommandSessionReplayLog,
  RENAME_COMMAND_DESCRIPTION,
  RENAME_COMMAND_USAGE,
  RESUME_COMMAND_DESCRIPTION,
  VALIDATE_SESSION_COMMAND_DESCRIPTION,
} from '../command-api/session/session-command-api.js';
export type { ICommandSessionInfo } from '../command-api/session/session-command-api.js';
export {
  buildRewindCommandSubcommands,
  inspectCommandEditCheckpoint,
  listCommandEditCheckpoints,
  readCommandEditCheckpointListing,
  restoreCommandEditCheckpoint,
  rollbackCommandEditCheckpoint,
  forkCommandEditCheckpoint,
  switchCommandEditCheckpointBranch,
  listCommandEditCheckpointBranches,
  REWIND_COMMAND_ARGUMENT_HINT,
  REWIND_COMMAND_DESCRIPTION,
} from '../command-api/checkpoint/rewind-command-api.js';
export type {
  IAppendMemoryInput,
  IAppendMemoryResult,
  IDurableMemoryReader,
  IMemoryWriter,
  IMemoryCurationQueue,
  IMemoryStore,
  IMemoryCandidate,
  IMemoryEvent,
  IMemoryPendingRecord,
  IMemoryReference,
  IProjectMemorySummary,
  IStartupMemory,
  TMemoryCandidateStatus,
  TMemoryType,
} from '../command-api/memory/memory-command-api.js';
export {
  buildMemoryCommandSubcommands,
  createCommandMemoryStores,
  hasSensitiveCommandMemoryContent,
  isCommandMemoryType,
  listCommandUsedMemoryReferences,
  MEMORY_COMMAND_ARGUMENT_HINT,
  MEMORY_COMMAND_DESCRIPTION,
  MEMORY_COMMAND_USAGE,
  recordCommandMemoryEvent,
} from '../command-api/memory/memory-command-api.js';
export { executeSkill } from './skill-executor.js';
export { createSkillExecutionPort } from './skill-execution-port.js';
export type {
  IForkExecutionOptions,
  ISkillExecutionCallbacks,
  ISkillExecutionResult,
} from './skill-executor.js';
export type {
  ISkillActivationEvent,
  ISkillActivationHistoryData,
  TSkillActivationInvocation,
  TSkillActivationMode,
  TSkillActivationSource,
  TSkillActivationStatus,
} from './skill-activation-events.js';
export { createDefaultRemoteCommandPolicy } from './remote-command-policy.js';
export type { IRemoteCommandPolicy } from './remote-command-policy.js';
