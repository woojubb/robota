import type { TExecutionEventCallback } from './run-options';
import type { IExecutionJournal } from './execution-journal';
import type { TUniversalMessage } from './messages';
import type { IChatOptions } from './provider';
import type { TExecutionProvider } from './managed-provider';

/** A provider request made beside a run's own rounds. */
export interface ISideCallRequest {
  /**
   * The provider that answers. A side call uses the provider it is given: a title or advice
   * request may name one the agent does not run on. Absent, the agent's own current provider.
   */
  readonly provider?: TExecutionProvider;
  readonly messages: TUniversalMessage[];
  readonly options: IChatOptions;
  /** Records the call before it is dispatched and after its reply, as a round's call is. */
  readonly journal?: IExecutionJournal;
  /** Receives the call's `provider_call_completed` event, the way a run's observer does. */
  readonly onExecutionEvent?: TExecutionEventCallback;
}

/**
 * Make a provider request for a stated purpose and get its reply. The call is observed like every
 * other: one `provider_call_completed` observation, sourced `{ kind: 'side', purpose }`.
 */
export type TSideCall = (purpose: string, request: ISideCallRequest) => Promise<TUniversalMessage>;
