import type { TStaticItem } from './app-static-items.js';
import type { IAppThemeViewModel } from './hooks/useAppThemeState.js';
import type { IInputAreaHistorySearch } from './hooks/useInputAreaHistorySearch.js';
import type { ITuiCommandQueryPort } from './tui-app-channel-port.js';
import type { TContextState } from './tui-state-manager.js';
import type { ITuiSessionEventNotice } from './tui-session-events.js';
import type { IPendingPermissionRequest, ISessionSwitchQuestion } from './types.js';
import type {
  IActionRequest,
  IHistoryEntry,
  TActionResponse,
  TModelEffortSelection,
  TPermissionMode,
} from '@robota-sdk/agent-core';
import type {
  ICommandPluginAdapter,
  IStatusLineCommandSettings,
} from '@robota-sdk/agent-interface/command';
import type {
  IExecutionDetailPage,
  IExecutionWorkspaceEntry,
  IExecutionWorkspaceSnapshot,
} from '@robota-sdk/agent-interface/execution';
import type { ISessionListingEntry, IToolState } from '@robota-sdk/agent-interface/session';
import type { ITransportRegistryView } from '@robota-sdk/agent-interface/transport';

export interface IAppViewModel {
  readonly staticItems: TStaticItem[];
  /** Printing starts over from the first item when this changes (see `transcriptGeneration`). */
  readonly transcriptKey: number;
  readonly handoffSuspended: boolean;
  readonly updateNotice: string | undefined;
  readonly coordinationError: string | undefined;
  readonly coordinationPending: boolean;
  /** Present while the person is asked whether to stop the running jobs a session switch would cancel. */
  readonly sessionSwitchQuestion?: ISessionSwitchQuestion | undefined;
  readonly sessionEventNotices: readonly ITuiSessionEventNotice[];
  readonly isShuttingDown: boolean;
  readonly stream: {
    readonly text: string;
    readonly activeTools: readonly IToolState[];
    readonly isThinking: boolean;
    readonly isStalled: boolean;
    readonly lastErrorMessage: string | null;
  };
  readonly background: IAppBackgroundViewModel;
  readonly permissionRequest: IPendingPermissionRequest | null;
  readonly pendingUserAction: IActionRequest | null;
  readonly resolveUserAction: (request: IActionRequest, response: TActionResponse) => void;
  readonly plugin: IAppPluginViewModel;
  readonly transport: IAppTransportViewModel;
  readonly sessionPicker: IAppSessionPickerViewModel;
  /** The live theme, the resolved motion setting, and the picker over them. */
  readonly theme: IAppThemeViewModel;
  readonly contextPercentage?: number;
  readonly input: IAppInputViewModel;
  readonly status: IAppStatusViewModel;
}

export type { IAppThemePickerViewModel, IAppThemeViewModel } from './hooks/useAppThemeState.js';

export interface IAppBackgroundViewModel {
  readonly entries: IExecutionWorkspaceEntry[];
  readonly focusedIndex: number | null;
  readonly selectedEntry: IExecutionWorkspaceEntry | undefined;
  readonly detail: {
    readonly page: IExecutionDetailPage | null;
    readonly loading: boolean;
    readonly error: string | undefined;
  };
  readonly switcherVisible: boolean;
  readonly snapshot: IExecutionWorkspaceSnapshot | null;
  readonly selectedEntryId: string | undefined;
  readonly select: (entryId: string) => void;
  readonly closeSwitcher: () => void;
  readonly attachToFork: (entry: IExecutionWorkspaceEntry) => void;
  readonly continueQuestion?:
    { readonly message: string; readonly answer: (yes: boolean) => void } | undefined;
}

export interface IAppPluginViewModel {
  readonly visible: boolean;
  readonly callbacks: ICommandPluginAdapter;
  readonly close: () => void;
  readonly addMessage: (content: string) => void;
}

export interface IAppTransportViewModel {
  readonly visible: boolean;
  readonly registry: ITransportRegistryView | undefined;
  readonly close: () => void;
}

export interface IAppSessionPickerViewModel {
  readonly pickerKey?: number;
  readonly visible: boolean;
  readonly sessions: readonly ISessionListingEntry[];
  readonly select: (sessionId: string) => void;
  readonly cancel: () => void;
  /**
   * A record nothing shows the person wrote, picked from their own store: it is resumed only if they
   * say it is theirs. Present while that question is open, in place of the list.
   */
  readonly pendingAcceptance: IAppSessionAcceptanceViewModel | undefined;
}

/** The question asked before an unverified record is resumed and marked as the person's. */
export interface IAppSessionAcceptanceViewModel {
  /** The fixed notice and the question. Nothing the record says is in it. */
  readonly message: string;
  /** `true`: the record is theirs, adopt and resume it. `false`: leave it as it is. */
  readonly answer: (accepted: boolean) => void;
}

export interface IAppInputViewModel {
  /** The deep link's prefill, present only until the composer takes it. */
  readonly initialValue?: string | undefined;
  /** Called by the composer the first time it seeds itself, so a remount does not re-seed. */
  readonly consumeInitialValue?: (() => void) | undefined;
  /** True while the composer's text is the one a deep link supplied. */
  readonly externalPromptOrigin?: boolean | undefined;
  readonly submit: (input: string) => Promise<void>;
  readonly cancelQueue: () => void;
  readonly disabled: boolean;
  readonly queueCancellationDisabled: boolean;
  readonly isAborting: boolean;
  readonly pendingPrompt: string | null;
  readonly pendingCount: number;
  readonly commandQueryPort: ITuiCommandQueryPort;
  readonly sessionName: string | undefined;
  readonly history: readonly IHistoryEntry[];
  readonly focusBackgroundList: () => void;
  /** The stored-prompt search surface; absent ⇒ the feature is off. */
  readonly historySearch: IInputAreaHistorySearch | undefined;
}

export interface IAppStatusViewModel {
  readonly cwd: string;
  readonly permissionMode: TPermissionMode;
  readonly modelId: string | undefined;
  readonly providerType: string | undefined;
  readonly sessionId: string;
  readonly isThinking: boolean;
  readonly activeToolCount: number;
  readonly activeBackgroundTaskCount: number;
  readonly hasPendingPrompt: boolean;
  readonly contextState: TContextState;
  readonly sessionName: string | undefined;
  readonly settings: IStatusLineCommandSettings;
  readonly activeAgentLabel: string | undefined;
  readonly activePresetId: string | undefined;
  readonly effort: TModelEffortSelection | undefined;
  readonly gitRefreshToken: number;
  /** This terminal only observes the session; the status bar says so. */
  readonly readOnly: boolean;
}
