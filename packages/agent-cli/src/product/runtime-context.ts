import { isAbsolute, join } from 'node:path';


import { requireTimerLimit } from '@robota-sdk/agent-core';
import { createIdentityContext } from '@robota-sdk/agent-remote-pairing';

import type { IPathProtectionPolicy } from '@robota-sdk/agent-core';
import type { IDoctorDisplayVocabulary } from '@robota-sdk/agent-product/command';
import type {
  ICommandProductVocabulary,
  IProjectSettingsPath,
  ISkillRootDescriptor,
  TWorkspaceProjectStateDirectories,
} from '@robota-sdk/agent-framework';
import type { IProductConfig, TConfigEnvironment } from '@robota-sdk/product-config';
import type { IIdentityContext } from '@robota-sdk/agent-remote-pairing';
import type { IProductCliRuntimeArtifact } from './artifact.js';
import type { TProductConversationMode } from '@robota-sdk/agent-local-host';

export interface ICliProductLayout {
  readonly userRoot: string;
  readonly projectDirectory: string;
  readonly userPaths: {
    readonly settings: string;
    readonly sessions: string;
    readonly onboarded: string;
    readonly history: string;
    readonly workspaceTrust: string;
    readonly orgPolicy: string;
    readonly mcpApprovals: string;
    /** Directory for secure-conversation key custody; owner-only. */
    readonly secure: string;
    /** The passphrase- and recovery-wrapped master key; readable only by the account that owns it. */
    readonly keyring: string;
    /**
     * Parents of the directories one process owns while it runs: spilled tool results, the editor
     * buffer, and the edit checkpoints of a run that persists no session. Owner-only, inside the
     * state root rather than the shared temporary directory, and swept of dead processes' leftovers
     * at startup.
     */
    readonly spill: string;
    readonly editor: string;
    readonly ephemeralCheckpoints: string;
    /**
     * One owner-only directory per running process that built a conversation store, and one per
     * running `secure migrate`, so each side sees the other; each is removed when its process ends.
     */
    readonly presence: string;
  };
  readonly projectStateDirectories: TWorkspaceProjectStateDirectories;
  readonly projectSettingsPaths: readonly IProjectSettingsPath[];
  readonly agentDefinitionRoots: readonly string[];
  readonly skillRoots: readonly ISkillRootDescriptor[];
  readonly pluginRelativeDirectory: string;
  readonly taskContext: { readonly enabled: true; readonly dir: string };
  readonly baselinePermissionAllow: readonly string[];
  readonly projectWorktreesDirectory: string;
  readonly subagentLogsRoot: string;
  readonly userQuarantineDirectory: string;
  readonly pathProtection: IPathProtectionPolicy;
  /**
   * User-state entries that hold credentials (a settings file may carry a literal key; the owner-only
   * stores and the host identity hold secrets). A confined command never reads them.
   */
  readonly credentialPaths: readonly string[];
}

export interface ICliProductVocabulary extends ICommandProductVocabulary {
  readonly editorTemporaryDirectoryPrefix: string;
  readonly doctor: IDoctorDisplayVocabulary;
  readonly doctorSlash: IDoctorDisplayVocabulary;
  readonly resumeCommand: (sessionId: string) => string;
}

/** How long this process waits for the ones it asks or starts or that link to it, where its host says so: see `IStartCliOptions`. */
export interface ICliHostLimits {
  readonly brokerTimeoutMs?: number;
  readonly subagentReadyTimeoutMs?: number;
  readonly linkHandshakeTimeoutMs?: number;
  readonly mcpStartupTimeoutMs?: number;
}

/**
 * The limits a host gave, without those it leaves to the product. One that no timer holds is refused
 * here by the host's own name for it: what takes it later knows it by another name, or takes it once
 * for each client.
 */
export function hostLimitsOf(host: ICliHostLimits): ICliHostLimits {
  const { brokerTimeoutMs, subagentReadyTimeoutMs, linkHandshakeTimeoutMs, mcpStartupTimeoutMs } = host;
  return {
    ...(brokerTimeoutMs === undefined ? {} : {
      brokerTimeoutMs: brokerTimeoutMs === 0 ? 0 : requireTimerLimit('brokerTimeoutMs', brokerTimeoutMs),
    }),
    ...(subagentReadyTimeoutMs === undefined ? {} : {
      subagentReadyTimeoutMs: requireTimerLimit('subagentReadyTimeoutMs', subagentReadyTimeoutMs),
    }),
    ...(mcpStartupTimeoutMs === undefined ? {} : {
      mcpStartupTimeoutMs: requireTimerLimit('mcpStartupTimeoutMs', mcpStartupTimeoutMs),
    }),
    ...(linkHandshakeTimeoutMs === undefined ? {} : {
      linkHandshakeTimeoutMs: requireTimerLimit('linkHandshakeTimeoutMs', linkHandshakeTimeoutMs),
    }),
  };
}

/** One host invocation owns its config, path layout and cryptographic domain. */
export interface ICliRuntimeContext extends ICliHostLimits {
  readonly config: IProductConfig;
  readonly environment: TConfigEnvironment;
  readonly conversationMode: TProductConversationMode;
  readonly userHome?: string;
  readonly layout: ICliProductLayout;
  readonly vocabulary: ICliProductVocabulary;
  readonly cryptoContext: IIdentityContext;
  readonly artifact?: IProductCliRuntimeArtifact;
  /** Variables the entry declared besides the product's own; every child and restart environment carries them. */
  readonly forwardedEnvironment?: readonly string[];
}

function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach((child) => freeze(child));
    Object.freeze(value);
  }
  return value;
}

/** Pure product layout derivation; callers perform no discovery by a former product's name. */
export function createCliRuntimeContext(
  config: IProductConfig,
  environment: TConfigEnvironment = {},
  artifact?: IProductCliRuntimeArtifact,
  conversationMode: TProductConversationMode = 'plain',
  forwardedEnvironment?: readonly string[],
  hostLimits: ICliHostLimits = {},
): ICliRuntimeContext {
  for (const root of [config.storage.userRoot, config.storage.cacheRoot, config.storage.logRoot]) {
    if (!isAbsolute(root)) throw new Error('CLI product state, cache and log roots must be resolved absolute paths.');
  }
  const directory = config.storage.projectDirectory;
  const userRoot = config.storage.userRoot;
  const secureArtifacts = conversationMode === 'secure';
  const conversationRoot = secureArtifacts ? join(userRoot, 'secure-v1') : userRoot;
  const projectConversations = secureArtifacts ? join(directory, 'secure-v1') : directory;
  const doctor: IDoctorDisplayVocabulary = {
    title: `${config.identity.cliName} doctor`,
    productName: config.identity.displayName,
    formatRepairCommand: (checkId) => `${config.identity.cliName} doctor --repair ${checkId}`,
    repairOffer: 'run with --repair <check-id> (asks before writing; --yes skips the prompt)',
  };
  const projectWorktreesDirectory = join(directory, 'worktrees');
  const layout: ICliProductLayout = {
    userRoot,
    projectDirectory: directory,
    userPaths: {
      settings: join(userRoot, 'settings.json'),
      sessions: join(conversationRoot, 'sessions'),
      onboarded: join(userRoot, 'onboarded'),
      history: join(conversationRoot, 'history.jsonl'),
      workspaceTrust: join(userRoot, 'workspace-trust.json'),
      orgPolicy: join(userRoot, 'org-policy.json'),
      mcpApprovals: join(userRoot, 'mcp-approvals.json'),
      secure: join(userRoot, 'secure'),
      keyring: join(userRoot, 'secure', 'keyring.json'),
      spill: join(conversationRoot, 'spill'),
      editor: join(conversationRoot, 'editor'),
      ephemeralCheckpoints: join(conversationRoot, 'ephemeral-checkpoints'),
      presence: join(userRoot, 'presence'),
    },
    projectStateDirectories: {
      sessions: join(projectConversations, 'sessions'),
      'session-logs': join(projectConversations, 'logs'),
      memory: join(directory, 'memory'),
      checkpoints: join(projectConversations, 'checkpoints'),
    },
    projectSettingsPaths: [
      { scope: 'project', relativePath: join(directory, 'settings.json') },
      { scope: 'project-local', relativePath: join(directory, 'settings.local.json') },
      // Configured with `/`; spelled here as the platform spells the product's own two.
      ...(config.settings.sharedProjectFiles ?? []).map(({ scope, relativePath }) => ({
        scope,
        relativePath: join(relativePath),
      })),
    ],
    agentDefinitionRoots: [
      join(directory, 'agents'),
      join('.agents', 'agents'),
      join('.claude', 'agents'),
    ],
    skillRoots: [
      { root: join(directory, 'skills'), kind: 'skills' },
      { root: join('.claude', 'skills'), kind: 'skills' },
      { root: join('.claude', 'commands'), kind: 'commands' },
      { root: join('.agents', 'skills'), kind: 'skills' },
    ],
    pluginRelativeDirectory: join(directory, 'plugins'),
    taskContext: { enabled: true, dir: join(directory, 'tasks') },
    baselinePermissionAllow: [directory, '.agents', '.claude'].flatMap((root) => [
      `Read(${root}/**)`,
      `Glob(${root}/**)`,
    ]),
    projectWorktreesDirectory,
    subagentLogsRoot: secureArtifacts ? join(config.storage.logRoot, 'secure-v1') : config.storage.logRoot,
    userQuarantineDirectory: join(userRoot, 'sandbox-quarantine'),
    pathProtection: {
      protectedDirectoryNames: [directory],
      protectedPaths: [userRoot],
      writableWorktreeContainers: [projectWorktreesDirectory, '.claude/worktrees'],
    },
    credentialPaths: [
      'settings.json',
      'credentials',
      'mcp-credentials',
      'remote-host-identity.json',
      'desk-companion',
      'secure',
      'secure-v1',
    ].map((entry) => join(userRoot, entry)),
  };
  return freeze({
    config,
    environment,
    conversationMode,
    ...((environment.HOME ?? environment.USERPROFILE) !== undefined
      ? { userHome: environment.HOME ?? environment.USERPROFILE }
      : {}),
    layout,
    cryptoContext: createIdentityContext(config.crypto.namespace),
    ...(artifact === undefined ? {} : { artifact }),
    ...(forwardedEnvironment === undefined ? {} : { forwardedEnvironment }),
    ...hostLimitsOf(hostLimits),
    vocabulary: {
      displayName: config.identity.displayName,
      cliName: config.identity.cliName,
      // Absolute, so `/editor` keeps its buffer inside the owner-only state root, not shared tmp.
      editorTemporaryDirectoryPrefix: join(
        layout.userPaths.editor,
        config.identity.editorTemporaryDirectoryPrefix,
      ),
      doctor,
      doctorSlash: {
        ...doctor,
        formatRepairCommand: (checkId: string) => `/doctor repair ${checkId}`,
        repairOffer: 'use /doctor repair <check-id> (asks before writing)',
      },
      resumeCommand: (sessionId: string) => `${config.identity.cliName} --resume ${sessionId}`,
    },
  });
}

/** The context of the same host with these parts replaced; everything else its host gave it stays. */
export function deriveCliRuntimeContext(
  runtime: ICliRuntimeContext,
  replaced: Partial<Pick<ICliRuntimeContext, 'environment' | 'artifact' | 'conversationMode'>>,
): ICliRuntimeContext {
  const { config, environment, artifact, conversationMode, forwardedEnvironment } = {
    ...runtime,
    ...replaced,
  };
  return createCliRuntimeContext(
    config, environment, artifact, conversationMode, forwardedEnvironment, runtime,
  );
}
