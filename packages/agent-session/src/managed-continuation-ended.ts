import { AgentRuntimeError } from '@robota-sdk/agent-core';

/** Why a managed conversation can no longer continue on its native connection. */
export type TContinuationEnded =
  | 'turn-unattested'
  | 'provider-state-gone'
  | 'history-changed'
  | 'tools-changed'
  | 'workspace-rewound'
  | 'restart-unavailable';

/** Why a saved native position could not carry the conversation on. */
export type TRestartRefusal =
  | 'no-position'
  | 'unreadable'
  | 'outcome'
  | 'provider'
  | 'provider-version'
  | 'model'
  | 'workspace'
  | 'tools'
  | 'conversation'
  | 'journal'
  | 'claims';

const KEEP_WORKING = 'Start a new conversation to keep working.';

const REFUSAL_TEXT: Record<TRestartRefusal, string> = {
  'no-position': 'no restart position was saved for its last turn',
  unreadable: 'the saved restart position is not valid',
  outcome: 'the saved restart position does not match how its last turn ended',
  provider: 'the native provider changed since the position was saved',
  'provider-version': 'the native provider version changed since the position was saved',
  model: 'the model changed since the position was saved',
  workspace: 'the working directory changed since the position was saved',
  tools: 'the tools changed since the position was saved',
  conversation: 'the conversation changed since the position was saved',
  journal: 'the execution journal does not match the saved restart position',
  claims: 'the saved restart position does not match the saved reply',
};

function endedMessage(ended: TContinuationEnded, restart: TRestartRefusal | undefined): string {
  switch (ended) {
    case 'turn-unattested':
      return (
        'This conversation cannot continue: its last turn did not end in a state this session could ' +
        'record on its native process (for example, the turn failed, or a cancel could not stop it ' +
        `cleanly). ${KEEP_WORKING}`
      );
    case 'provider-state-gone':
      return (
        'This conversation cannot continue: its native process is no longer running, and a new process ' +
        `cannot rebuild it from the saved history. ${KEEP_WORKING}`
      );
    case 'history-changed':
      return (
        'This conversation cannot continue: its history changed outside a turn, so it no longer matches ' +
        `what its native process holds. ${KEEP_WORKING}`
      );
    case 'tools-changed':
      return (
        'This conversation cannot continue: its tools changed since its native process started (for ' +
        `example, a tool server was added). ${KEEP_WORKING}`
      );
    case 'workspace-rewound':
      return (
        'This conversation cannot continue: its workspace was rewound, so it no longer matches what ' +
        `its native process holds. ${KEEP_WORKING}`
      );
    case 'restart-unavailable':
      return (
        'No verified native restart position is available for this saved conversation' +
        (restart === undefined ? '. ' : `: ${REFUSAL_TEXT[restart]}. `) +
        KEEP_WORKING
      );
  }
}

/** A managed turn was refused because its conversation's continuation ended, and says why. */
export class ManagedContinuationEndedError extends AgentRuntimeError {
  readonly code = 'MANAGED_CONTINUATION_ENDED';
  readonly category = 'user' as const;
  readonly recoverable = false;

  constructor(
    readonly ended: TContinuationEnded,
    readonly restart?: TRestartRefusal,
  ) {
    super(endedMessage(ended, restart));
  }
}
