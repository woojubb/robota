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
export type TRestartRefusal = { readonly reason: string };

const KEEP_WORKING = 'Start a new conversation to keep working.';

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
        (restart === undefined ? '. ' : `: ${restart.reason}. `) +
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
